// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { addAbortSignal } from "node:stream";
import { buffer } from "node:stream/consumers";
import { createDebug } from "obug";
import { type WebSocket, WebSocketServer } from "ws";
import { throwClientDiscoveryFailures } from "../client-discovery-errors.ts";
import { ClientId, type ClientTarget } from "../client-id.ts";
import type { CommandObject } from "../command/contract.ts";
import { ActionCore } from "../command/core.ts";
import { decodeCommandQuery } from "../command/query.ts";
import { type CommandResult, fail, ok } from "../command/result.ts";
import { Connector } from "../index.ts";
import { AndroidTransport } from "../transport/android.ts";
import { DaemonTransport } from "../transport/daemon.ts";
import { HDTTransport } from "../transport/hdt.ts";
import { LynxSimulatorTransport } from "../transport/simulator.ts";
import { isClientTransport, isTargetTransport, type Transport, withTransports } from "../transport/transport.ts";
import { withAbortSignal } from "../with-abort-signal.ts";
import { AnnotationWorker } from "./annotation-queue.ts";
import { DeviceConnection, type DeviceConnectionSubscriber } from "./device-connection.ts";
import {
  type ClientListEntry,
  type ControlRequest,
  type CustomizedMessage,
  DAEMON_COMMAND_PATH_PREFIX,
  DAEMON_COMMAND_PROTOCOL_VERSION,
  DAEMON_LIFECYCLE_PROTOCOL_VERSION,
  DAEMON_PRODUCT,
  DAEMON_SHUTDOWN_PATH,
  DAEMON_VERSION_PATH,
  DAEMON_WS_PATH,
  type DaemonIdentity,
  type DaemonShutdownRequest,
  isControlRequest,
  isCustomizedMessage,
  isListClientsRequest,
  isPingEvent,
  isRegisterEvent,
} from "./protocol.ts";
import { StaticServer } from "./static-server.ts";
import { CONNECTOR_VERSION } from "./version.ts";

const debug = createDebug("devtool-mcp-server:daemon:server");

const IDLE_TIMEOUT_MS = 300_000;
/** Grace period before disposing an unsubscribed device connection. */
const DEVICE_CONN_GRACE_MS = 30_000;
const DEVICE_DISCOVERY_TIMEOUT_MS = 2_500;
const DEVICE_CONN_SETUP_TIMEOUT_MS = 5_000;

interface WsClientSession extends DeviceConnectionSubscriber {
  readonly id: number;
  readonly isClosing: boolean;
  /** The active device connection this client is subscribed to. */
  subscription: DeviceConnection | null;
  onClose(listener: () => void): () => void;
  send(message: unknown): void;
  close(cause?: unknown): void;
}

/**
 * The daemon process. Holds real transports, manages persistent device
 * connections, and exposes a WebSocket server for DaemonTransport clients.
 */
function isSpecScopedTransport(transport: Transport): boolean {
  return typeof transport.id === "string" && ClientId.parseTransportId(transport.id).spec !== undefined;
}

export class DevtoolDaemon {
  #httpServer: http.Server;
  #wss: WebSocketServer | null = null;
  #transports: Transport[];
  #hdtTransports: HDTTransport[];
  #deviceConnections = new Map<string, DeviceConnection>();
  #pendingDeviceConnections = new Map<string, Promise<DeviceConnection>>();
  #pendingClientDiscovery: Promise<ClientListEntry[] & { transports: string[] }> | null = null;
  #deviceConnectionCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #wsClients = new Map<number, WsClientSession>();
  readonly #annotations = new AnnotationWorker();
  #commandControllers = new Set<AbortController>();
  #nextClientId = 0;
  #activeCommandRequests = 0;
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #idleTimeoutMs: number;
  #closed = false;
  #closePromise: Promise<void> | null = null;
  #shutdownAccepted = false;
  #onIdle: (() => void) | undefined;
  #onShutdown: (() => void) | undefined;
  protected readonly staticServer: StaticServer = new StaticServer();
  protected readonly actionCore: ActionCore = new ActionCore();
  protected readonly identity: Readonly<DaemonIdentity> = {
    product: DAEMON_PRODUCT,
    version: CONNECTOR_VERSION,
    lifecycleProtocol: DAEMON_LIFECYCLE_PROTOCOL_VERSION,
    commandProtocol: DAEMON_COMMAND_PROTOCOL_VERSION,
  };
  #commandConnector: Connector | null = null;
  readonly #instanceId = randomUUID();
  readonly #startedAt = Date.now();

  constructor(
    transports: Transport[],
    options?: { onIdle?: () => void; onShutdown?: () => void; idleTimeoutMs?: number },
  ) {
    this.#transports = transports;
    this.#hdtTransports = transports.filter((t): t is HDTTransport => t instanceof HDTTransport);
    this.#onIdle = options?.onIdle;
    this.#onShutdown = options?.onShutdown;
    this.#idleTimeoutMs = options?.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    this.#httpServer = http.createServer((req, res) => {
      const isCommandRequest = this.#isCommandRequest(req.url);
      const isShutdownRequest = this.#isShutdownRequest(req.url);
      if ((isCommandRequest || isShutdownRequest) && !this.#isTrustedLocalRequest(req)) {
        this.#sendJson(res, 403, {
          ok: false,
          error: "Daemon control requests require a same-origin loopback Host and Origin.",
        });
        return;
      }
      if (isCommandRequest && req.method === "POST" && !this.#hasJsonContentType(req)) {
        this.#sendJson(res, 415, {
          ok: false,
          error: "POST /command requests require Content-Type: application/json.",
        });
        return;
      }

      if (req.method === "GET" && this.#isVersionRequest(req.url)) {
        this.#setVersionCorsHeaders(res);
        this.#sendJson(res, 200, {
          ...this.identity,
          instanceId: this.#instanceId,
          startedAt: this.#startedAt,
        });
        return;
      }

      if (req.method === "OPTIONS" && this.#isVersionRequest(req.url)) {
        this.#setVersionCorsHeaders(res);
        res.writeHead(204, {
          "access-control-allow-methods": "GET",
          "cache-control": "no-store",
        });
        res.end();
        return;
      }

      if (this.staticServer.tryHandle(req, res)) {
        return;
      }

      if (req.method === "POST" && isCommandRequest && this.#acceptsEventStream(req)) {
        this.#trackCommandRequest(() => this.#handleCommandStream(req, res));
        return;
      }

      if (req.method === "POST" && isCommandRequest) {
        this.#trackCommandRequest(() => this.#handleCommandRequest(req, res));
        return;
      }

      if (req.method === "GET" && isCommandRequest) {
        this.#trackCommandRequest(() => this.#handleCommandStream(req, res));
        return;
      }

      if (req.method === "POST" && isShutdownRequest) {
        void this.#handleShutdownRequest(req, res);
        return;
      }

      res.writeHead(404);
      res.end();
    });
  }

  async start(port: number): Promise<number> {
    const wss = new WebSocketServer({ noServer: true });
    this.#wss = wss;

    this.#httpServer.on("upgrade", (request, socket, head) => {
      if (
        this.#closed
        || !request.url?.startsWith(DAEMON_WS_PATH)
        || !this.#isTrustedLocalRequest(request)
      ) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        if (this.#closed) {
          ws.terminate();
          return;
        }
        try {
          this.#addRequestTransports(new URL(request.url ?? "/", "http://127.0.0.1"));
        } catch (error) {
          ws.close(1008, error instanceof Error ? error.message : "Invalid transport");
          return;
        }
        this.#handleConnection(ws);
      });
    });

    return new Promise<number>((resolve, reject) => {
      this.#httpServer.once("error", reject);
      this.#httpServer.listen(port, "127.0.0.1", () => {
        this.#httpServer.removeListener("error", reject);
        this.#resetIdleTimer();
        const address = this.#httpServer.address() as AddressInfo;
        // ActionCore must use the daemon transport too. Routing back through
        // the loopback WebSocket adds a short-lived local subscriber while the
        // server reuses its pooled DeviceConnection, instead of opening a
        // second raw Android/iOS connection to the same debug-router target.
        this.#commandConnector = new Connector([
          new DaemonTransport(`ws://127.0.0.1:${address.port}${DAEMON_WS_PATH}`),
        ]);
        debug("daemon listening on ws://127.0.0.1:%d%s", address.port, DAEMON_WS_PATH);
        resolve(address.port);
      });
    });
  }

  close(): Promise<void> {
    this.#closePromise ??= this.#close();
    return this.#closePromise;
  }

  async #close(): Promise<void> {
    this.#closed = true;
    this.#clearIdleTimer();

    for (const controller of this.#commandControllers) {
      controller.abort(new Error("Connector daemon is shutting down."));
    }
    this.#commandControllers.clear();

    for (const [, client] of this.#wsClients) {
      client.close();
    }
    this.#wsClients.clear();
    for (const ws of this.#wss?.clients ?? []) {
      ws.terminate();
    }

    for (const [, timer] of this.#deviceConnectionCleanupTimers) {
      clearTimeout(timer);
    }
    this.#deviceConnectionCleanupTimers.clear();

    const shutdownResults = await Promise.allSettled([
      this.#annotations.close(),
      ...this.#deviceConnections.values().map(conn => conn.dispose()),
      ...this.#pendingDeviceConnections.values(),
      ...this.#transports.map(transport => Promise.resolve().then(() => transport.close())),
    ]);
    for (const result of shutdownResults) {
      if (result.status === "rejected") {
        debug("device connection did not settle cleanly during daemon shutdown: %O", result.reason);
      }
    }
    const lateDisposalResults = await Promise.allSettled(
      this.#deviceConnections.values().map(conn => conn.dispose()),
    );
    for (const result of lateDisposalResults) {
      if (result.status === "rejected") {
        debug("failed to dispose late device connection during daemon shutdown: %O", result.reason);
      }
    }
    this.#deviceConnections.clear();

    this.#wss?.close();
    return new Promise<void>((resolve) => {
      this.#httpServer.close(() => resolve());
    });
  }

  // ---------------------------------------------------------------------------
  // WebSocket client lifecycle
  // ---------------------------------------------------------------------------

  #isVersionRequest(url: string | undefined): boolean {
    return new URL(url ?? "/", "http://127.0.0.1").pathname === DAEMON_VERSION_PATH;
  }

  #isShutdownRequest(url: string | undefined): boolean {
    return new URL(url ?? "/", "http://127.0.0.1").pathname === DAEMON_SHUTDOWN_PATH;
  }

  #isCommandRequest(url: string | undefined): boolean {
    return new URL(url ?? "/", "http://127.0.0.1").pathname.startsWith(DAEMON_COMMAND_PATH_PREFIX);
  }

  #setVersionCorsHeaders(res: http.ServerResponse): void {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-private-network", "true");
  }

  #isTrustedLocalRequest(req: http.IncomingMessage): boolean {
    const host = req.headers.host;
    if (!host) return false;

    let requestOrigin: URL;
    try {
      requestOrigin = new URL(`http://${host}`);
    } catch {
      return false;
    }
    if (requestOrigin.hostname !== "127.0.0.1" && requestOrigin.hostname !== "localhost") {
      return false;
    }

    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const originUrl = new URL(origin);
      return originUrl.protocol === "http:"
        && originUrl.host.toLowerCase() === requestOrigin.host.toLowerCase();
    } catch {
      return false;
    }
  }

  #hasJsonContentType(req: http.IncomingMessage): boolean {
    return req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
  }

  #acceptsEventStream(req: http.IncomingMessage): boolean {
    const accept = req.headers.accept;
    const values: readonly string[] = Array.isArray(accept) ? accept : [accept ?? ""];
    return values.some(value =>
      value.split(",").some((mediaType: string) => mediaType.trim().toLowerCase().startsWith("text/event-stream"))
    );
  }

  async #handleShutdownRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let parsed: unknown;
    try {
      const body = await this.#readBody(req);
      parsed = body.trim() === "" ? {} : JSON.parse(body);
    } catch (error) {
      this.#sendJson(res, 400, {
        ok: false,
        error: `Invalid shutdown request: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.#sendJson(res, 400, {
        ok: false,
        error: "Shutdown request body must be a JSON object.",
      });
      return;
    }

    const { expectedInstanceId } = parsed as Partial<DaemonShutdownRequest>;
    if (typeof expectedInstanceId !== "string" || expectedInstanceId === "") {
      this.#sendJson(res, 428, {
        ok: false,
        error: "Shutdown requires the expected daemon instance ID.",
      });
      return;
    }
    if (expectedInstanceId !== this.#instanceId) {
      this.#sendJson(res, 409, {
        ok: false,
        error: "Daemon instance changed before shutdown.",
        instanceId: this.#instanceId,
      });
      return;
    }

    if (this.#shutdownAccepted) {
      this.#sendJson(res, 202, { ok: true, alreadyStopping: true });
      return;
    }
    this.#shutdownAccepted = true;

    this.#sendJson(res, 202, { ok: true }, () => {
      void this.close()
        .catch((err: unknown) => {
          debug("failed to close daemon after shutdown request: %O", err);
        })
        .finally(() => {
          this.#onShutdown?.();
        });
    });
  }

  async #handleCommandRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let action: string;
    try {
      action = decodeURIComponent(url.pathname.slice(DAEMON_COMMAND_PATH_PREFIX.length));
    } catch {
      this.#sendJson(res, 400, {
        ok: false,
        action: "",
        error: {
          message: "Command action path contains invalid percent encoding.",
          reason: "bad-path",
          recoverable: false,
          nextActions: [],
        },
      });
      return;
    }

    const controller = new AbortController();
    this.#commandControllers.add(controller);
    const onDisconnect = () => controller.abort(new Error("HTTP command client disconnected."));
    req.once("aborted", onDisconnect);
    res.once("close", onDisconnect);

    try {
      let params: Record<string, unknown> = {};
      try {
        const body = await this.#readBody(req, controller.signal);
        if (body.trim() !== "") {
          const parsed: unknown = JSON.parse(body);
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            this.#sendJson(res, 200, {
              ok: false,
              action,
              error: {
                message: "Request body must be a JSON object.",
                reason: "bad-params",
                recoverable: false,
                nextActions: [],
              },
            });
            return;
          }
          params = parsed as Record<string, unknown>;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        this.#sendJson(res, 200, {
          ok: false,
          action,
          error: {
            message: `Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`,
            reason: "bad-params",
            recoverable: false,
            nextActions: [],
          },
        });
        return;
      }

      try {
        this.#addRequestTransports(url);
      } catch (error) {
        this.#sendJson(res, 200, {
          ok: false,
          action,
          error: {
            message: error instanceof Error ? error.message : String(error),
            reason: "bad-params",
            recoverable: false,
            nextActions: [],
          },
        });
        return;
      }
      const result = await this.#executeCommand(action, params, controller.signal);
      if (!controller.signal.aborted && !res.destroyed) this.#sendJson(res, 200, result);
    } finally {
      req.off("aborted", onDisconnect);
      res.off("close", onDisconnect);
      this.#commandControllers.delete(controller);
      if (controller.signal.aborted && !res.destroyed && !res.writableEnded) res.destroy();
    }
  }

  async #executeCommand(action: string, params: CommandObject, signal: AbortSignal): Promise<CommandResult> {
    const context = { connector: this.#requireCommandConnector(), annotateScreenshot: this.#annotations.annotate };
    if (!action.startsWith("simulator-")) return this.actionCore.execute(action, params, context, signal);
    try {
      const simulator = this.#transports.find(transport => transport instanceof LynxSimulatorTransport);
      if (!simulator) throw new Error("Lynx Simulator transport is unavailable.");
      const clientId = typeof params["clientId"] === "string" ? params["clientId"] : "";
      switch (action) {
        case "simulator-run":
          return ok(
            action,
            await simulator.run(context.connector, signal, params["ttlMs"] as number | undefined, {
              jsb: params["jsb"],
              nativeExtensions: params["nativeExtensions"],
              lynxtronVersion: params["lynxtronVersion"],
            }),
          );
        case "simulator-list":
          return ok(action, simulator.list());
        case "simulator-get": {
          const info = simulator.get(clientId);
          let sessionsError: string | undefined;
          const sessions = info.status === "running"
            ? await context.connector.sendListSessionMessage(clientId).catch((error: unknown) => {
              sessionsError = error instanceof Error ? error.message : String(error);
              return [];
            })
            : [];
          return ok(action, { ...simulator.get(clientId), sessions, ...(sessionsError ? { sessionsError } : {}) });
        }
        case "simulator-logs":
          return ok(action, await simulator.logs(clientId, params["offset"] as number | undefined));
        case "simulator-wait":
          return ok(action, await simulator.wait(clientId, params["timeoutMs"] as number, signal));
        case "simulator-stop":
          return ok(action, await simulator.stop(clientId));
        default:
          throw new Error(`Unknown Lynx Simulator action: ${action}`);
      }
    } catch (error) {
      return fail(action, error instanceof Error ? error.message : String(error));
    }
  }

  /** Stream command progress and final results as Server-Sent Events. */
  async #handleCommandStream(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let action: string;
    try {
      action = decodeURIComponent(url.pathname.slice(DAEMON_COMMAND_PATH_PREFIX.length));
    } catch {
      this.#sendJson(res, 400, {
        ok: false,
        action: "",
        error: {
          message: "Command action path contains invalid percent encoding.",
          reason: "bad-path",
          recoverable: false,
          nextActions: [],
        },
      });
      return;
    }

    if (!this.actionCore.hasStream(action)) {
      this.#sendJson(res, 404, {
        ok: false,
        action,
        error: {
          message: `Unknown stream action: ${action}`,
          reason: "unknown-action",
          recoverable: false,
          nextActions: this.actionCore.streamActions().map(name => `GET /command/${name}`),
        },
      });
      return;
    }

    const controller = new AbortController();
    this.#commandControllers.add(controller);
    const onDisconnect = () => controller.abort(new Error("SSE command client disconnected."));
    req.once("aborted", onDisconnect);
    res.once("close", onDisconnect);

    try {
      let params: Record<string, unknown>;
      try {
        this.#addRequestTransports(url);
        params = req.method === "POST"
          ? await this.#readCommandStreamBody(req, controller.signal)
          : decodeCommandQuery(url.searchParams);
      } catch (error) {
        if (controller.signal.aborted) return;
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "connection": "keep-alive",
        });
        res.end(`data: ${
          JSON.stringify({
            ok: false,
            action,
            error: {
              message: `Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`,
              reason: "bad-params",
              recoverable: false,
              nextActions: [],
            },
          })
        }\n\n`);
        return;
      }

      controller.signal.throwIfAborted();
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "connection": "keep-alive",
        "x-accel-buffering": "no",
      });
      for await (
        const event of this.actionCore.stream(
          action,
          params,
          { connector: this.#requireCommandConnector() },
          controller.signal,
        )
      ) {
        if (controller.signal.aborted) break;
        if (!res.write(`data: ${JSON.stringify(event)}\n\n`)) {
          const drained = await this.#waitForDrain(res, controller.signal);
          if (!drained) break;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) debug("command stream %s failed: %O", action, error);
    } finally {
      req.off("aborted", onDisconnect);
      res.off("close", onDisconnect);
      this.#commandControllers.delete(controller);
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  }

  #waitForDrain(res: http.ServerResponse, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || res.destroyed) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (drained: boolean) => {
        if (settled) return;
        settled = true;
        res.off("drain", onDrain);
        res.off("close", onClose);
        res.off("error", onClose);
        signal.removeEventListener("abort", onAbort);
        resolve(drained);
      };
      const onDrain = () => finish(true);
      const onAbort = () => finish(false);
      const onClose = () => finish(false);
      res.once("drain", onDrain);
      res.once("close", onClose);
      res.once("error", onClose);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted || res.destroyed) finish(false);
    });
  }

  #requireCommandConnector(): Connector {
    if (!this.#commandConnector) {
      throw new Error("Connector daemon has not started its command transport.");
    }
    return this.#commandConnector;
  }

  async #readBody(req: http.IncomingMessage, signal?: AbortSignal): Promise<string> {
    try {
      const body = await buffer(signal ? addAbortSignal(signal, req) : req);
      return body.toString("utf8");
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  }

  async #readCommandStreamBody(
    req: http.IncomingMessage,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const body = await this.#readBody(req, signal);
    if (body.trim() === "") return {};

    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Request body must be a JSON object.");
    }
    return parsed as Record<string, unknown>;
  }

  #sendJson(res: http.ServerResponse, statusCode: number, data: unknown, callback?: () => void): void {
    const body = JSON.stringify(data);
    res.writeHead(statusCode, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    res.end(body, callback);
  }

  #trackCommandRequest(handler: () => Promise<void>): void {
    this.#activeCommandRequests += 1;
    this.#clearIdleTimer();
    void handler()
      .catch((error: unknown) => {
        debug("command request failed: %O", error);
      })
      .finally(() => {
        this.#activeCommandRequests -= 1;
        this.#resetIdleTimer();
      });
  }

  #handleConnection(ws: WebSocket): void {
    if (this.#closed) {
      ws.terminate();
      return;
    }
    const clientId = ++this.#nextClientId;
    debug("new ws client %d", clientId);
    this.#clearIdleTimer();

    let closing = false;
    const closeListeners = new Set<() => void>();
    const notifyCloseListeners = () => {
      for (const listener of closeListeners) {
        closeListeners.delete(listener);
        listener();
      }
    };
    const session: WsClientSession = {
      id: clientId,
      get isClosing() {
        return closing;
      },
      subscription: null,
      onClose(listener: () => void) {
        if (closing) {
          listener();
          return () => {};
        }
        closeListeners.add(listener);
        return () => {
          closeListeners.delete(listener);
        };
      },
      send(message: unknown) {
        // ws.OPEN === 1
        if (!closing && ws.readyState === 1) {
          ws.send(JSON.stringify(message));
        }
      },
      close: (cause?: unknown) => {
        if (closing) return;
        closing = true;
        this.#wsClients.delete(clientId);
        notifyCloseListeners();
        if (cause === undefined) {
          ws.close(1001, "device disconnected");
        } else {
          ws.close(1011, websocketCloseReason(cause));
        }
      },
    };

    // Standard debug-router handshake: send Initialize
    session.send({ event: "Initialize", data: clientId });

    ws.on("message", (raw: Buffer | string) => {
      try {
        const msg: unknown = JSON.parse(String(raw));
        this.#handleMessage(session, msg);
      } catch (err) {
        debug("failed to parse message from client %d: %O", clientId, err);
      }
    });

    ws.on("close", () => {
      debug("ws client %d disconnected", clientId);
      closing = true;
      this.#wsClients.delete(clientId);
      notifyCloseListeners();

      const deviceConn = session.subscription;
      session.subscription = null;
      if (deviceConn) {
        deviceConn.removeSubscriber(clientId);
        if (!this.#closed && deviceConn.subscriberCount === 0) {
          this.#scheduleDeviceConnectionCleanup(deviceConn);
        }
      }
      this.#resetIdleTimer();
    });

    ws.on("error", (err: Error) => {
      debug("ws client %d error: %O", clientId, err);
    });
  }

  // ---------------------------------------------------------------------------
  // Message dispatch
  // ---------------------------------------------------------------------------

  #handleMessage(session: WsClientSession, msg: unknown): void {
    if (session.isClosing) {
      debug("ignoring message from closing client %d", session.id);
      return;
    }
    if (this.#closed) {
      session.close();
      return;
    }
    if (isRegisterEvent(msg)) {
      this.#wsClients.set(session.id, session);
      debug("client %d registered", session.id);
      return;
    }
    if (isListClientsRequest(msg)) {
      void this.#sendClientList(session);
      return;
    }
    if (isPingEvent(msg)) {
      session.send({ event: "Pong" });
      return;
    }
    if (isControlRequest(msg)) {
      void this.#handleControlRequest(session, msg);
      return;
    }
    if (isCustomizedMessage(msg)) {
      void this.#handleCustomizedMessage(session, msg);
      return;
    }
    debug("unknown message from client %d: %O", session.id, msg);
  }

  // ---------------------------------------------------------------------------
  // Customized message forwarding (Client → Device)
  // ---------------------------------------------------------------------------

  async #handleCustomizedMessage(session: WsClientSession, msg: CustomizedMessage): Promise<void> {
    const deviceConn = session.subscription;
    if (!deviceConn) {
      debug("no active subscription for client %d", session.id);
      return;
    }

    const targetPort = msg.to ?? msg.data?.data?.client_id;
    if (targetPort !== undefined && targetPort !== deviceConn.port) {
      debug(
        "ignoring message for target %o on client %d subscribed to %s",
        targetPort,
        session.id,
        deviceConn.key,
      );
      return;
    }

    try {
      // Multiple daemon WS clients share one app-side debug-router port.
      // Keep the app's client id stable even when the upstream WS sender differs.
      await deviceConn.send({
        ...msg,
        data: {
          ...msg.data,
          sender: deviceConn.port,
        },
      });
    } catch (err) {
      debug("failed to forward message to %s: %O", deviceConn.key, err);
      session.close(err);
    }
  }

  // ---------------------------------------------------------------------------
  // Control RPC
  // ---------------------------------------------------------------------------

  async #handleControlRequest(session: WsClientSession, req: ControlRequest): Promise<void> {
    const { id, method, params } = req.data;

    try {
      let result: unknown;
      let transports: string[] | undefined;

      switch (method) {
        case "listClients": {
          const clients = await this.#discoverClients();
          result = clients;
          transports = clients.transports;
          break;
        }

        case "subscribe": {
          const s = (params ?? {}) as { clientId?: unknown };
          if (typeof s.clientId !== "string" || !s.clientId) {
            throw new Error("clientId is required");
          }
          const parsed = ClientId.deserialize(s.clientId);
          if (!parsed) {
            throw new Error(`Invalid clientId: ${s.clientId}`);
          }
          const canonicalClientId = ClientId.serialize(parsed.transportId, parsed.deviceId, parsed.port);
          let conn = this.#findActiveDeviceConnection(canonicalClientId);
          if (!conn) {
            const transport = this.#resolveTransport(parsed.transportId);
            conn = await this.#getOrCreateDeviceConnection(transport, parsed.deviceId, parsed.port);
          } else {
            this.#clearDeviceConnectionCleanup(conn.key);
          }
          if (session.isClosing || this.#wsClients.get(session.id) !== session) {
            if (conn.subscriberCount === 0) this.#scheduleDeviceConnectionCleanup(conn);
            throw new Error(`Daemon client ${session.id} disconnected before subscription`);
          }
          const prevConn = session.subscription;
          if (prevConn && prevConn !== conn) {
            prevConn.removeSubscriber(session.id);
            if (!this.#closed && prevConn.subscriberCount === 0) {
              this.#scheduleDeviceConnectionCleanup(prevConn);
            }
          }
          conn.addSubscriber(session);
          session.subscription = conn;
          result = null;
          break;
        }

        default:
          throw new Error(`Unknown control method: ${method}`);
      }

      session.send({ event: "ControlResponse", data: { id, result, ...(transports ? { transports } : {}) } });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      session.send({ event: "ControlResponse", data: { id, error: message } });
    }
  }

  // ---------------------------------------------------------------------------
  // Client list discovery
  // ---------------------------------------------------------------------------

  async #sendClientList(session: WsClientSession): Promise<void> {
    try {
      const clients = await this.#discoverClients();
      session.send({ event: "ClientList", data: clients });
    } catch (err) {
      debug("failed to send client list: %O", err);
      session.send({ event: "ClientList", data: [] });
    }
  }

  async #discoverClients(): Promise<ClientListEntry[] & { transports: string[] }> {
    // Share one in-flight discovery so concurrent callers cannot each run a
    // full device scan plus port probe.
    this.#pendingClientDiscovery ??= this.#runClientDiscovery().finally(() => {
      this.#pendingClientDiscovery = null;
    });
    return await this.#pendingClientDiscovery;
  }

  async #runClientDiscovery(): Promise<ClientListEntry[] & { transports: string[] }> {
    const entries: ClientListEntry[] = [];
    const transports: string[] = [];
    const discoveryFailures: unknown[] = [];
    let lowerAuthorityFulfilled = false;

    // Stay inside the daemon control request's 10s deadline. Only bound the
    // scan and its wait for probes, never the lifetime of a pooled connection.
    const signal = AbortSignal.timeout(DEVICE_CONN_SETUP_TIMEOUT_MS + DEVICE_DISCOVERY_TIMEOUT_MS);

    // 0. Query HDT multiplexing transports first.
    const hdtClientResults = await Promise.allSettled(
      this.#hdtTransports.map(async transport => ({ clients: await transport.listClients(), id: transport.id })),
    );
    const fulfilledHDTClientResults = hdtClientResults
      .filter((r) => r.status === "fulfilled");
    const hdtFulfilled = fulfilledHDTClientResults.length > 0;
    if (!hdtFulfilled) {
      discoveryFailures.push(
        ...hdtClientResults.filter((r) => r.status === "rejected").map((r) => r.reason),
      );
    } else {
      lowerAuthorityFulfilled = true;
      const hdtClients = fulfilledHDTClientResults.flatMap((r) => r.value.clients);
      debug("Using clients from HDT transport: %o", hdtClients);
      for (const r of fulfilledHDTClientResults) {
        transports.push(r.value.id);
      }
      for (const { id, info } of hdtClients) {
        if (!entries.some((e) => e.id === id)) {
          entries.push({ id, info, type: "runtime" });
        }
      }
    }

    // A failed HDT discovery does not release its physical device connection.
    // Fail closed so callers see the HDT failure and unscoped probes do not run.
    if (
      !hdtFulfilled
      && this.#deviceConnections.values().some(conn => conn.transport instanceof HDTTransport && !conn.isDisposed)
    ) {
      throwClientDiscoveryFailures(discoveryFailures);
    }

    // Start probing each non-contending transport as soon as it enumerates its
    // targets. One unresponsive endpoint must not stall registration on others.
    const connections = new Set(this.#deviceConnections.values());
    const candidateTransports = this.#transports.filter(
      transport =>
        !(transport instanceof HDTTransport)
        && (isClientTransport(transport) || !hdtFulfilled || isSpecScopedTransport(transport)),
    );
    const results = await Promise.allSettled(
      candidateTransports.map(async transport => {
        if (isClientTransport(transport)) {
          return { id: transport.id, clients: await withAbortSignal(transport.listClients(), signal) };
        }

        const targets = await withAbortSignal(transport.listAvailableTargets({ signal }), signal);
        const probes = await Promise.allSettled(
          targets.map(async ({ deviceId, port }) => {
            const existing = this.#deviceConnections.get(this.#deviceConnectionKey(transport, deviceId, port));
            // Failed pre-Register probes are evicted after disposal. Don't wait
            // for a stuck dial to release its port or open a second connection.
            if (existing && (!existing.isDisposed || !existing.appInfo)) return existing;
            return await withAbortSignal(this.#getOrCreateDeviceConnection(transport, deviceId, port), signal);
          }),
        );
        return { id: transport.id, probes };
      }),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        discoveryFailures.push(result.reason);
        continue;
      }
      lowerAuthorityFulfilled = true;
      if (!transports.includes(result.value.id)) transports.push(result.value.id);
      for (const { id, info } of result.value.clients ?? []) {
        if (!entries.some(e => e.id === id)) {
          entries.push({ id, info, type: "runtime" });
        }
      }
      for (const probe of result.value.probes ?? []) {
        if (probe.status === "fulfilled") connections.add(probe.value);
      }
    }

    // A previously registered client may have disconnected during the scan.
    for (const conn of connections) {
      if (conn.transport instanceof HDTTransport) continue;
      if (hdtFulfilled && isTargetTransport(conn.transport) && !isSpecScopedTransport(conn.transport)) continue;
      if (!conn.appInfo || conn.isDisposed) continue;
      const id = conn.key;
      if (entries.some(e => e.id === id)) continue;
      if (!transports.includes(conn.transport.id)) transports.push(conn.transport.id);
      entries.push({ id, info: conn.appInfo, type: "runtime" });
    }

    if (entries.length === 0 && !lowerAuthorityFulfilled && discoveryFailures.length > 0) {
      throwClientDiscoveryFailures(discoveryFailures);
    }

    return withTransports(entries, transports) as ClientListEntry[] & { transports: string[] };
  }

  // ---------------------------------------------------------------------------
  // Device connection pool
  // ---------------------------------------------------------------------------

  #deviceConnectionKey(transport: Transport, deviceId: string, port: ClientTarget): string {
    return ClientId.serialize(transport.id, deviceId, port);
  }

  #findActiveDeviceConnection(clientId: string): DeviceConnection | undefined {
    const conn = this.#deviceConnections.get(clientId);
    return conn && !conn.isDisposed ? conn : undefined;
  }

  async #getOrCreateDeviceConnection(
    transport: Transport,
    deviceId: string,
    port: ClientTarget,
  ): Promise<DeviceConnection> {
    const key = this.#deviceConnectionKey(transport, deviceId, port);
    if (this.#closed) {
      throw new Error(`DevTool daemon closed while acquiring device connection ${key}`);
    }
    this.#clearDeviceConnectionCleanup(key);
    const existing = this.#deviceConnections.get(key);
    if (existing && !existing.isDisposed) {
      return existing;
    }

    const pending = this.#pendingDeviceConnections.get(key);
    if (pending) {
      return await pending;
    }

    const connectionPromise = (async () => {
      if (existing) {
        await existing.dispose();
        if (this.#deviceConnections.get(key) === existing) {
          this.#deviceConnections.delete(key);
        }
      }
      if (this.#closed) {
        throw new Error(`DevTool daemon closed while acquiring device connection ${key}`);
      }

      const setupAbortController = new AbortController();
      // Keep the setup deadline clearable so the signal passed to transport.connect()
      // does not fire after setup has already succeeded.
      const setupTimeout = setTimeout(() => {
        setupAbortController.abort(createDeviceConnectionSetupTimeoutError(key));
      }, DEVICE_CONN_SETUP_TIMEOUT_MS);
      setupTimeout.unref?.();
      const conn = new DeviceConnection(transport, {
        deviceId,
        port,
        signal: setupAbortController.signal,
      });
      const connectPromise = conn.connect();

      try {
        try {
          await withAbortSignal(connectPromise, setupAbortController.signal);
          if (this.#closed) {
            throw new Error(`DevTool daemon closed while acquiring device connection ${key}`);
          }
          // Trigger the Initialize handshake so the device sends back Register
          await withAbortSignal(
            conn.send({ event: "Initialize", data: port }),
            setupAbortController.signal,
          );
        } catch (err) {
          if (setupAbortController.signal.aborted) {
            throw createDeviceConnectionSetupTimeoutError(key);
          }
          throw err;
        } finally {
          clearTimeout(setupTimeout);
        }
        if (!(transport instanceof HDTTransport)) {
          const registerSignal = AbortSignal.timeout(DEVICE_DISCOVERY_TIMEOUT_MS);
          try {
            await withAbortSignal(conn.waitUntilRegistered(), registerSignal);
          } catch (err) {
            if (registerSignal.aborted) {
              throw createDeviceRegisterTimeoutError(key);
            }
            throw err;
          }
          if (conn.isDisposed) {
            throw new Error(`Device connection ${key} closed immediately after Register`);
          }
        }
        if (this.#closed) {
          throw new Error(`DevTool daemon closed while acquiring device connection ${key}`);
        }
        this.#deviceConnections.set(key, conn);
        if (conn.subscriberCount === 0) {
          this.#scheduleDeviceConnectionCleanup(conn);
        }
        return conn;
      } catch (err) {
        debug("failed to connect to %s: %O", key, err);
        this.#deviceConnections.set(key, conn);
        void conn.dispose().then(
          () => {
            if (this.#deviceConnections.get(key) === conn) {
              this.#deviceConnections.delete(key);
            }
          },
          (disposeError: unknown) => {
            debug("failed to dispose device connection %s after setup failure: %O", key, disposeError);
          },
        );
        throw err;
      }
    })().finally(() => {
      this.#pendingDeviceConnections.delete(key);
    });

    this.#pendingDeviceConnections.set(key, connectionPromise);
    return await connectionPromise;
  }

  #scheduleDeviceConnectionCleanup(conn: DeviceConnection): void {
    const { key } = conn;
    if (this.#deviceConnections.get(key) !== conn) {
      debug("skipping cleanup for stale connection %s", key);
      return;
    }
    if (conn.isPersistent) {
      // Drop any cleanup timer left over from a previous (non-persistent)
      // connection on this key, otherwise it could later dispose this
      // persistent connection — contradicting "persistent is never cleaned up".
      this.#clearDeviceConnectionCleanup(key);
      debug("skipping cleanup for persistent connection %s", key);
      return;
    }
    debug("scheduling cleanup for %s in %dms", key, DEVICE_CONN_GRACE_MS);
    this.#clearDeviceConnectionCleanup(key);

    const timer = setTimeout(() => {
      this.#deviceConnectionCleanupTimers.delete(key);
      if (this.#deviceConnections.get(key) === conn && conn.subscriberCount === 0) {
        debug("disposing idle device connection %s", key);
        void conn.dispose().then(
          () => {
            if (this.#deviceConnections.get(key) === conn) {
              this.#deviceConnections.delete(key);
            }
          },
          (err: unknown) => {
            debug("failed to retire idle device connection %s: %O", key, err);
          },
        );
      }
    }, DEVICE_CONN_GRACE_MS);

    this.#deviceConnectionCleanupTimers.set(key, timer);
  }

  #clearDeviceConnectionCleanup(key: string): void {
    const timer = this.#deviceConnectionCleanupTimers.get(key);
    if (!timer) return;

    clearTimeout(timer);
    this.#deviceConnectionCleanupTimers.delete(key);
  }

  getTransport(transportId: string): Transport | undefined {
    return this.#transports.find(t => t.id === transportId);
  }

  protected deriveTransport(base: Transport, spec: string): Transport | undefined {
    if (base instanceof AndroidTransport) {
      const parsed = AndroidTransport.parseSocketSpec(spec);
      return this.getTransport(AndroidTransport.formatId(parsed))
        ?? new (base.constructor as typeof AndroidTransport)(parsed);
    }
    return undefined;
  }

  addTransport(transportId: string): Transport | undefined {
    const existing = this.getTransport(transportId);
    if (existing) return existing;

    const { baseId, spec } = ClientId.parseTransportId(transportId);
    if (!spec) return undefined;

    const base = this.getTransport(baseId);
    if (!base) return undefined;

    const derived = this.deriveTransport(base, spec);
    if (!derived) return undefined;

    if (!this.#transports.includes(derived)) {
      this.#transports.unshift(derived);
      this.#pendingClientDiscovery = null;
    }
    return derived;
  }

  #addRequestTransports(url: URL): void {
    const ids = new Set<string>();
    for (const id of url.searchParams.getAll("transport")) {
      if (id) ids.add(id);
    }
    url.searchParams.delete("transport");
    for (const id of ids) {
      if (!this.addTransport(id)) {
        throw new Error(`Transport with id: ${id} not found`);
      }
    }
  }

  #resolveTransport(transportId: string): Transport {
    const matched = this.addTransport(transportId);
    if (matched) return matched;
    throw new Error(`Transport with id: ${transportId} not found`);
  }

  // ---------------------------------------------------------------------------
  // Idle auto-shutdown
  // ---------------------------------------------------------------------------

  #resetIdleTimer(): void {
    this.#clearIdleTimer();
    if (this.#wsClients.size === 0 && this.#activeCommandRequests === 0 && !this.#closed) {
      debug("no clients connected, starting idle timer (%dms)", this.#idleTimeoutMs);
      this.#idleTimer = setTimeout(() => {
        if (this.#wsClients.size === 0 && this.#activeCommandRequests === 0) {
          if (this.#transports.some(transport => transport.active)) {
            this.#resetIdleTimer();
            return;
          }
          debug("idle timeout reached, shutting down daemon");
          this.#onIdle?.();
        }
      }, this.#idleTimeoutMs);
    }
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }
}

function websocketCloseReason(cause: unknown): string {
  let summary: string;
  if (cause instanceof Error) {
    const code = (cause as Error & { code?: unknown }).code;
    const codeText = typeof code === "string" || typeof code === "number" ? ` (${code})` : "";
    summary = `${cause.name}${codeText}: ${cause.message}`;
  } else {
    summary = String(cause);
  }

  const truncated = Buffer.byteLength(summary) > 123;
  const suffix = truncated ? "…" : "";
  const maxBytes = 123 - Buffer.byteLength(suffix);
  let reason = "";
  let byteLength = 0;
  for (const character of summary) {
    const characterBytes = Buffer.byteLength(character);
    if (byteLength + characterBytes > maxBytes) break;
    reason += character;
    byteLength += characterBytes;
  }
  return reason + suffix;
}

function createDeviceConnectionSetupTimeoutError(key: string): Error {
  return new Error(
    `Timed out setting up device connection ${key} after ${DEVICE_CONN_SETUP_TIMEOUT_MS}ms`,
  );
}

function createDeviceRegisterTimeoutError(key: string): Error {
  return new Error(
    `Timed out waiting for Register from device connection ${key} after ${DEVICE_DISCOVERY_TIMEOUT_MS}ms`,
  );
}
