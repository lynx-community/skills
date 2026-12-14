// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, type TransformStream } from "node:stream/web";
import { createDebug } from "obug";
import {
  type CDPEventMessage,
  type CDPSendOptions,
  type CDPSession,
  type CDPSessionMessage,
  type CDPSessionOptions,
  type CDPSessionStreamOptions,
  type CDPWaitForEventOptions,
  type ClientCustomizedStreamOptions,
  type ClientSession,
  type ClientSessionOptions,
  type ClientWaitForCustomizedOptions,
  type ClientWaitForMessageOptions,
  createCDPSession,
  createClientSession,
  type CustomizedEventEnvelope,
  type InternalClientSession,
  MAIN_THREAD_SUPPORTED_DOMAINS,
  type ManagedEventStream,
} from "./session.ts";
import {
  CDPOutputTransformStream,
  CDPRequestTransformStream,
  CDPResponseTransformStream,
  decompressCDPResult,
} from "./streams/cdp.ts";
import { CustomizedClientIdTransformStream } from "./streams/customized.ts";
import { InspectStream, SessionGuardTransformStream } from "./streams/utils.ts";

export { CDPOutputTransformStream, CDPRequestTransformStream, CDPResponseTransformStream, decompressCDPResult };

import { throwClientDiscoveryFailures } from "./client-discovery-errors.ts";
import { ClientId, type ClientTarget } from "./client-id.ts";
import { nextRequestId } from "./request-id.ts";
import { DaemonTransport } from "./transport/daemon.ts";
import { HDTTransport } from "./transport/hdt.ts";
import {
  type BaseTransport,
  type Client,
  type ClientList,
  type ClientTransport,
  type Connection,
  DEFAULT_AVAILABLE_PORTS,
  isClientTransport,
  isTargetTransport,
  type ListAvailableTargetsOptions,
  Platform,
  requireNumericPort,
  type TargetTransport,
  type Transport,
  type TransportConnectOptions,
  type TransportTarget,
  withTransports,
} from "./transport/transport.ts";
import {
  type AppInfo,
  type AppResponseMessage,
  type CDPRequestMessage,
  createCorrelatedFilter,
  type GlobalKeys,
  type InitializeRequest,
  isGetGlobalSwitchResponse,
  isInitializeResponse,
  isListSessionResponse,
  isSetGlobalSwitchResponse,
  type ListSessionResponse,
  type Response,
  type Session,
} from "./types.ts";

const debug = createDebug("devtool-mcp-server:connector");
const clientSetupSwitches = [
  { key: "enable_devtool", value: true, required: true },
  // `enable_quickjs_debug` is required for `Runtime.*` and `HeapProfiler.*` to work,
  // so we enable it by default. It won't have effect if the devtool doesn't support quickjs debug.
  // And it will not turn off `enable_v8` if it's already on, so it won't break v8 debug.
  { key: "enable_quickjs_debug", value: true, required: true },
] as const satisfies readonly {
  key: GlobalKeys;
  value: boolean;
  required: boolean;
}[];

interface OutputStream<O> extends AsyncDisposable, ReadableStream<O> {
  inputClosed: Promise<void>;
}

export { ClientId, DEFAULT_AVAILABLE_PORTS, isClientTransport, isTargetTransport, Platform };
export type {
  BaseTransport,
  Client,
  ClientList,
  ClientTransport,
  ListAvailableTargetsOptions,
  TargetTransport,
  Transport,
  TransportTarget,
};

export type {
  CDPEventMessage,
  CDPSendOptions,
  CDPSession,
  CDPSessionMessage,
  CDPSessionOptions,
  CDPSessionStreamOptions,
  CDPWaitForEventOptions,
  ClientCustomizedStreamOptions,
  ClientSession,
  ClientSessionOptions,
  ClientWaitForCustomizedOptions,
  ClientWaitForMessageOptions,
  CustomizedEventEnvelope,
  ManagedEventStream,
};

type Pipeline = {
  input: TransformStream[];
  output: TransformStream[];
};

function describeRequest(input: unknown): string {
  if (typeof input !== "object" || input === null) return "request";
  const message = input as Record<string, unknown>;
  if (typeof message["method"] === "string") return `method ${message["method"]}`;
  if (typeof message["event"] !== "string") return "request";

  const data = typeof message["data"] === "object" && message["data"] !== null
    ? message["data"] as Record<string, unknown>
    : undefined;
  if (typeof data?.["type"] === "string") return `${message["event"]} ${data["type"]}`;
  return `${message["event"]} event`;
}

function isNonEmptyListSessionResponse(response: Response): response is ListSessionResponse {
  return isListSessionResponse(response) && response.data.data.length > 0;
}

function attachAbortSignalToStream<T>(
  stream: ReadableStream<T>,
  signal: AbortSignal,
  onAborted?: () => void,
): ReadableStream<T> {
  let reader: ReadableStreamDefaultReader<T> | undefined;
  let cleanup = () => {};
  let finished = false;
  return new ReadableStream<T>(
    {
      start(controller) {
        reader = stream.getReader();
        const onAbort = () => {
          if (finished) return;
          finished = true;
          cleanup();
          onAborted?.();
          const reason = signal.reason ?? new DOMException("The operation was aborted", "AbortError");
          void reader?.cancel(reason).catch(() => {});
          controller.error(reason);
        };
        cleanup = () => signal.removeEventListener("abort", onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      },
      async pull(controller) {
        if (finished || !reader) return;
        try {
          const { value, done } = await reader.read();
          if (finished) return;
          if (done) {
            finished = true;
            cleanup();
            reader.releaseLock();
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          if (finished) return;
          finished = true;
          cleanup();
          reader.releaseLock();
          controller.error(error);
        }
      },
      async cancel(reason) {
        finished = true;
        cleanup();
        const activeReader = reader;
        reader = undefined;
        if (!activeReader) return;
        try {
          await activeReader.cancel(reason);
        } finally {
          activeReader.releaseLock();
        }
      },
    },
    { highWaterMark: 0 },
  );
}

export class Connector {
  #transports: Transport[];
  #hdtTransports: HDTTransport[];
  #daemonTransport: DaemonTransport | undefined;

  constructor(transports: Transport[]) {
    const daemonTransports = transports.filter((t): t is DaemonTransport => t instanceof DaemonTransport);
    if (daemonTransports.length > 0 && transports.length > 1) {
      throw new Error("DaemonTransport cannot be combined with other transports in the same Connector.");
    }
    this.#transports = transports;
    this.#hdtTransports = transports.filter((t): t is HDTTransport => t instanceof HDTTransport);
    this.#daemonTransport = daemonTransports[0];
  }

  async listClients(): Promise<ClientList> {
    if (this.#daemonTransport) {
      const daemonTransport = this.#daemonTransport;
      const clients = await daemonTransport.listClients();
      await Promise.allSettled(
        clients.flatMap(({ id }) => this.#setupClient(daemonTransport, id)),
      );
      debug("Using clients from daemon transport: %o", clients);
      return withTransports(clients, clients.transports ?? ["daemon"]);
    }

    const discoveryFailures: unknown[] = [];

    // 1. Try HDT transport first in direct mode, which supports multiplexing.
    const hdtClientResults = await Promise.allSettled(
      this.#hdtTransports.map(async (transport) => {
        const clients = await transport.listClients();
        await Promise.allSettled(
          clients.flatMap(({ id }) => this.#setupClient(transport, id)),
        );
        return { clients, id: transport.id };
      }),
    );
    const fulfilledHDTClientResults = hdtClientResults
      .filter((r) => r.status === "fulfilled");
    discoveryFailures.push(
      ...hdtClientResults.filter((r) => r.status === "rejected").map((r) => r.reason),
    );
    const hdtClients = fulfilledHDTClientResults.flatMap((r) => r.value.clients);
    if (fulfilledHDTClientResults.length > 0) {
      debug("Using clients from HDT transport: %o", hdtClients);
      return withTransports(hdtClients, fulfilledHDTClientResults.map(r => r.value.id));
    }

    // 2. Try direct connection for other transports.
    const clientListTransports = this.#transports
      .filter(t => !(t instanceof HDTTransport))
      .filter(isClientTransport);
    const targetProbeTransports = this.#transports.filter(isTargetTransport);

    const [clientListResults, transportTargets] = await Promise.all([
      Promise.allSettled(
        clientListTransports.map(async (transport) => {
          const clients = await transport.listClients();
          await Promise.allSettled(
            clients.flatMap(({ id }) => this.#setupClient(transport, id)),
          );
          return { clients, id: transport.id };
        }),
      ),
      Promise.allSettled(
        targetProbeTransports.map(async (transport) => ({
          transport,
          targets: await transport.listAvailableTargets(),
        })),
      ),
    ]);

    for (const result of clientListResults) {
      if (result.status === "rejected") {
        discoveryFailures.push(result.reason);
        debug("listClients: listClients failed on one transport: %O", result.reason);
      }
    }

    for (const result of transportTargets) {
      if (result.status === "rejected") {
        discoveryFailures.push(result.reason);
        debug("listClients: listAvailableTargets failed on one transport: %O", result.reason);
      }
    }

    const fulfilledClientListResults = clientListResults
      .filter(result => result.status === "fulfilled");
    const fulfilledTransportTargets = transportTargets
      .filter(result => result.status === "fulfilled");
    if (
      fulfilledClientListResults.length === 0
      && fulfilledTransportTargets.length === 0
      && discoveryFailures.length > 0
    ) {
      throwClientDiscoveryFailures(discoveryFailures);
    }

    const results = await Promise.allSettled(
      fulfilledTransportTargets
        .map(r => r.value)
        .filter(({ targets }) => targets.length > 0)
        .map(({ transport, targets }) => this.#listClientsForTargets(transport, targets)),
    );

    const fulfilledClientResults = results
      .filter((r) => r.status === "fulfilled");
    if (
      fulfilledClientListResults.length === 0
      && fulfilledClientResults.length === 0
      && results.length > 0
    ) {
      throwClientDiscoveryFailures(
        [
          ...discoveryFailures,
          ...results.filter(result => result.status === "rejected").map(result => result.reason),
        ],
      );
    }

    const fulfilledTransports = [
      ...fulfilledClientListResults.map(r => r.value.id),
      ...fulfilledTransportTargets.map(r => r.value.transport.id),
    ];
    return withTransports(
      [
        ...fulfilledClientListResults.flatMap((r) => r.value.clients),
        ...fulfilledClientResults.flatMap((r) => r.value),
      ],
      fulfilledTransports.length > 0 ? fulfilledTransports : undefined,
    );
  }

  async sendMessage<T, R>(
    clientId: string,
    message: T,
    pipeline: Pipeline = { input: [], output: [] },
  ): Promise<R> {
    if (pipeline.input.length === 0 && pipeline.output.length === 0) {
      const signal = AbortSignal.timeout(10_000);
      await using session = await this.#openClientSession(clientId, { signal });
      const responsePromise = session.waitForMessage<R>(
        undefined,
        { description: describeRequest(message), signal },
      );
      session.send(message);
      const [response] = await Promise.all([responsePromise, session.writesSettled]);
      return response as unknown as R;
    }
    return this.#sendMessage(clientId, message, pipeline);
  }

  async sendAppMessage<Output, Params = never>(
    clientId: string,
    method: string,
    params?: Params,
  ): Promise<Output> {
    const id = nextRequestId();
    const signal = AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal });
    const responsePromise = session.waitForCustomized<AppResponseMessage>("App", {
      id,
      description: `Customized App`,
      signal,
    });
    session.sendCustomized(
      "App",
      {
        id,
        method,
        params: /** App message requires params to be an object */ { ...params },
      },
      -1,
    );
    const [message] = await Promise.all([responsePromise, session.writesSettled]);
    let parsed: { code: number | string; message: string };
    try {
      parsed = JSON.parse(message.result) as { code: number | string; message: string };
    } catch (err) {
      throw new Error("Failed to parse App response message", { cause: err });
    }
    if (/** Android */ parsed.code !== 0 && /** iOS */ parsed.code !== "0") {
      throw new Error(`App request ${method} error: ${parsed.message}`, { cause: message });
    }
    return parsed as unknown as Output;
  }

  /**
   * Open a page on the given client by sending an `OpenCard` Customized event.
   */
  async openPage(clientId: string, url: string, signal?: AbortSignal): Promise<ListSessionResponse> {
    const effectiveSignal = signal ?? AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal: effectiveSignal });
    // Pulling an old page and plugging the requested page both broadcast an
    // uncorrelated SessionList. An empty list cannot mean OpenCard succeeded.
    const responsePromise = session.waitForMessage(isNonEmptyListSessionResponse, {
      description: "Customized OpenCard",
      signal: effectiveSignal,
    });
    session.send({
      event: "Customized",
      data: {
        type: "OpenCard",
        data: {
          type: "url",
          url,
        },
        sender: -1,
      },
      from: -1,
    });
    const [response] = await Promise.all([responsePromise, session.writesSettled]);
    return response;
  }

  async sendCDPMessage<Output, Params = never>(
    clientId: string,
    sessionId: number,
    method: string,
    params?: Params,
    isMainThread = false,
    signal?: AbortSignal,
  ): Promise<Output> {
    if (isMainThread && !MAIN_THREAD_SUPPORTED_DOMAINS.some(domain => method.startsWith(`${domain}.`))) {
      throw new Error(
        `Method ${method} is not supported for main thread. Supported domains: ${
          MAIN_THREAD_SUPPORTED_DOMAINS.join(", ")
        }`,
      );
    }

    const effectiveSignal = signal ?? AbortSignal.timeout(10_000);
    await using session = await this.openCDPSession(clientId, sessionId, { signal: effectiveSignal });
    return await session.call<Output, Params>(method, params, {
      isMainThread,
      signal: effectiveSignal,
    });
  }

  async sendListSessionMessage(
    clientId: string,
    signal?: AbortSignal,
  ): Promise<Session[]> {
    return await this.#sendListSessionMessage(clientId, signal);
  }

  async #sendListSessionMessage(
    clientId: string,
    signal?: AbortSignal,
  ): Promise<Session[]> {
    const id = nextRequestId();
    const effectiveSignal = signal ?? AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal: effectiveSignal });
    const responsePromise = session.waitForMessage(
      createCorrelatedFilter(isListSessionResponse, id),
      { description: "Customized ListSession", signal: effectiveSignal },
    );
    session.send({
      event: "Customized",
      data: {
        type: "ListSession",
        data: {},
        id,
      },
    });
    const [{ data: { data: sessions } }] = await Promise.all([responsePromise, session.writesSettled]);

    return sessions.map(item => ({
      ...item,
      type: item.type === "" ? "lynx" : item.type,
    }));
  }

  async getGlobalSwitch(
    clientId: string,
    key: GlobalKeys,
  ): Promise<boolean> {
    const id = nextRequestId();
    const signal = AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal });
    const responsePromise = session.waitForMessage(
      createCorrelatedFilter(isGetGlobalSwitchResponse, id),
      {
        description: "Customized GetGlobalSwitch",
        signal,
      },
    );
    session.sendCustomized("GetGlobalSwitch", { global_key: key }, -1, id);
    const [{ data: { data: { message } } }] = await Promise.all([responsePromise, session.writesSettled]);

    if (typeof message === "object") {
      return message?.global_value === "true" || message?.global_value === true;
    } else {
      return message === "true" || message === true;
    }
  }

  async setGlobalSwitch(
    clientId: string,
    key: GlobalKeys,
    value: boolean,
  ): Promise<void> {
    const id = nextRequestId();
    const signal = AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal });
    const responsePromise = session.waitForMessage(
      createCorrelatedFilter(isSetGlobalSwitchResponse, id),
      {
        description: "Customized SetGlobalSwitch",
        signal,
      },
    );
    session.sendCustomized("SetGlobalSwitch", { global_key: key, global_value: value }, -1, id);
    await Promise.all([responsePromise, session.writesSettled]);
  }

  async openClientSession(
    clientId: string,
    options: ClientSessionOptions = {},
  ): Promise<ClientSession> {
    return await this.#openClientSession(clientId, options);
  }

  async openCDPSession(
    clientId: string,
    sessionId: number,
    options: CDPSessionOptions = {},
  ): Promise<CDPSession> {
    options.signal?.throwIfAborted();
    const clientSession = await this.#openClientSession(clientId, options);
    return createCDPSession(clientSession, clientId, sessionId);
  }

  /**
   * @deprecated Use {@link Connector.openClientSession} for client-level Customized messaging and event streams.
   */
  async sendStream<I, O>(
    clientId: string,
    inputStream: ReadableStream<I>,
    { signal, pipeline }: { signal?: AbortSignal | undefined; pipeline?: Pipeline | undefined } = {},
  ): Promise<OutputStream<O>> {
    const { transportId, deviceId, port } = this.#resolveClientId(clientId);
    const transport = this.#resolveTransport(transportId);

    return await this.#connect(
      transport,
      { transportId, deviceId, port, signal },
      inputStream,
      pipeline ?? { input: [], output: [] },
    );
  }

  /**
   * @deprecated Use {@link Connector.openCDPSession} for session-scoped CDP commands and event streams.
   */
  async sendCDPStream(
    clientId: string,
    sessionId: number,
    inputStream: ReadableStream<CDPRequestMessage>,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<OutputStream<CDPRequestMessage>> {
    return await this.sendStream(clientId, inputStream, {
      signal,
      pipeline: {
        input: [
          new CDPRequestTransformStream(sessionId),
        ],
        output: [
          new SessionGuardTransformStream(sessionId),
          new CDPResponseTransformStream<CDPRequestMessage>(undefined, sessionId),
        ],
      },
    });
  }

  async #openClientSession(
    clientId: string,
    options: ClientSessionOptions = {},
    explicitTransport?: Transport,
  ): Promise<InternalClientSession> {
    options.signal?.throwIfAborted();
    const { transportId, deviceId, port } = this.#resolveClientId(clientId);
    const transport = explicitTransport ?? this.#resolveTransport(transportId);
    options.signal?.throwIfAborted();

    const conn = transport instanceof DaemonTransport
      ? await transport.connect<unknown, Response>({
        transportId,
        deviceId,
        port,
        signal: options.signal,
      })
      : await transport.connect<unknown, Response>({
        deviceId,
        port,
        signal: options.signal,
      });

    if (options.signal?.aborted) {
      try {
        await conn[Symbol.asyncDispose]();
      } catch {
        // Ignore cleanup failure when connect signal is already aborted.
      }
      options.signal.throwIfAborted();
    }

    return createClientSession({
      conn,
      canonicalClientId: ClientId.serialize(transportId, deviceId, port),
      deviceId,
      port,
      transportName: transport.constructor.name,
      debug,
    });
  }

  #resolveClientId(clientId: string): ClientId {
    const parsed = ClientId.deserialize(clientId);
    if (!parsed) {
      throw new Error(`Invalid clientId: ${clientId}`);
    }
    return parsed;
  }

  #resolveTransport(transportId: string): Transport {
    if (this.#daemonTransport) {
      return this.#daemonTransport;
    }
    const matched = this.#transports.find(t => t.id === transportId);
    if (matched) {
      return matched;
    }
    throw new Error(`Transport with id: ${transportId} not found`);
  }

  async #connect<I, O>(
    transport: Transport,
    options: TransportConnectOptions & { transportId: string },
    inputStream: ReadableStream<I>,
    pipeline: Pipeline,
  ): Promise<OutputStream<O>> {
    const { deviceId, port } = options;

    const conn = transport instanceof DaemonTransport
      ? await transport.connect<I, O>(options)
      : await transport.connect<I, O>({ deviceId, port, signal: options.signal });

    const inputAbortController = new AbortController();
    const inputAbortReason = new Error("Connector input stream disposed");
    const inputSignal = options.signal
      ? AbortSignal.any([inputAbortController.signal, options.signal])
      : inputAbortController.signal;

    const inputClosed = [
      ...pipeline.input,
      new CustomizedClientIdTransformStream(port),
      new InspectStream((msg) => debug(`connect ${deviceId}:${port} input stream send %o`, JSON.stringify(msg))),
    ].reduce((stream, transform) => stream.pipeThrough(transform), inputStream)
      .pipeTo(conn.writable, { preventClose: true, signal: inputSignal })
      .catch((err) => {
        if (err === inputAbortReason) {
          return;
        }
        debug(`connect ${deviceId}:${port} input stream err %O`, err);
        throw err;
      });
    const inputSettled = inputClosed.catch(() => {});

    let connectionDisposePromise: Promise<void> | undefined;
    const disposeConnection = (): Promise<void> => {
      connectionDisposePromise ??= Promise.resolve().then(() => conn[Symbol.asyncDispose]());
      void connectionDisposePromise.catch(() => {});
      return connectionDisposePromise;
    };

    const pipedOutputStream = [
      new InspectStream((msg) => debug(`connect ${deviceId}:${port} output stream receive %O`, msg)),
      ...pipeline.output,
    ].reduce(
      (stream, transform) => stream.pipeThrough(transform),
      conn.readable,
    );
    const outputStream = options.signal
      ? attachAbortSignalToStream(pipedOutputStream, options.signal, () => {
        inputAbortController.abort(inputAbortReason);
        void disposeConnection();
      })
      : pipedOutputStream;

    return Object.assign(outputStream, {
      inputClosed,
      async [Symbol.asyncDispose]() {
        debug(`connect ${deviceId}:${port} close connection`);
        inputAbortController.abort(inputAbortReason);
        if (!outputStream.locked) {
          void outputStream.cancel(inputAbortReason).catch(() => {});
        }
        const connectionDisposed = disposeConnection();
        await inputSettled;
        return connectionDisposed;
      },
    });
  }

  async #sendMessage<I, O>(
    clientId: string,
    input: I,
    pipeline: Pipeline = { input: [], output: [] },
    signal?: AbortSignal,
  ): Promise<O> {
    const { transportId, deviceId, port } = this.#resolveClientId(clientId);
    const transport = this.#resolveTransport(transportId);

    const effectiveSignal = signal ?? AbortSignal.timeout(10_000);
    const outputStream = await this.#connect<I, O>(
      transport,
      { transportId, deviceId, port, signal: effectiveSignal },
      ReadableStream.from([input]),
      pipeline,
    );
    const reader = outputStream.getReader();
    let failed = false;
    let primaryError: unknown;
    let result!: O;
    try {
      const read = reader.read();
      await Promise.race([read, outputStream.inputClosed]);
      const response = await read;
      await outputStream.inputClosed;
      if (!response.done) {
        result = response.value;
      } else {
        effectiveSignal.throwIfAborted();
        throw new Error(
          `Transport ${transport.constructor.name} ended cleanly (EOF) while waiting for a response to ${
            describeRequest(input)
          } on clientId: ${ClientId.serialize(transportId, deviceId, port)}.`,
        );
      }
    } catch (err) {
      failed = true;
      primaryError = err;
    } finally {
      await reader.cancel(primaryError).catch(() => {});
      reader.releaseLock();
    }

    try {
      await outputStream[Symbol.asyncDispose]();
    } catch (err) {
      if (!failed) {
        failed = true;
        primaryError = err;
      } else {
        debug("connection cleanup suppressed after request failure %O", err);
      }
    }

    if (failed) {
      throw primaryError;
    }
    return result;
  }

  async #listClientsForTargets(
    transport: Transport,
    targets: readonly TransportTarget[],
  ): Promise<{ id: string; info: AppInfo; port: number }[]> {
    if (targets.length === 0) {
      return [];
    }
    const discoverySignal = AbortSignal.timeout(5_000);
    const results = await Promise.allSettled(targets.map(async ({ deviceId, port }) => {
      const numericPort = requireNumericPort(port);
      const info = await this.#discoverAndSetupClient(transport, deviceId, numericPort, discoverySignal);
      return { id: ClientId.serialize(transport.id, deviceId, numericPort), info, port: numericPort };
    }));

    const clients = results
      .filter(result => result.status === "fulfilled")
      .map(result => result.value);
    if (clients.length === 0) {
      discoverySignal.throwIfAborted();
    }
    return clients;
  }

  async #discoverAndSetupClient(
    transport: Transport,
    deviceId: string,
    port: number,
    discoverySignal: AbortSignal,
  ): Promise<AppInfo> {
    const lifetime = new AbortController();
    const forwardStageSignal = (signal: AbortSignal): () => void => {
      const abort = () => lifetime.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      try {
        lifetime.signal.throwIfAborted();
      } catch (err) {
        signal.removeEventListener("abort", abort);
        throw err;
      }
      return () => signal.removeEventListener("abort", abort);
    };

    const exchange = async <T extends Response>(
      connection: Connection<Response, unknown>,
      message: unknown,
      predicate: (response: Response) => response is T,
      signal: AbortSignal,
    ): Promise<T> => {
      const stopForwardingSignal = forwardStageSignal(signal);
      try {
        signal.throwIfAborted();
        const writer = connection.writable.getWriter();
        debug("connect input stream send %o", JSON.stringify(message));
        await writer.write(message).finally(() => writer.releaseLock());

        signal.throwIfAborted();
        for await (const value of connection.readable.values({ preventCancel: true })) {
          signal.throwIfAborted();
          debug("connect output stream receive %O", value);
          if (predicate(value)) return value;
        }
        signal.throwIfAborted();
        throw new Error("Connection closed before receiving the expected response");
      } catch (err) {
        signal.throwIfAborted();
        throw err;
      } finally {
        stopForwardingSignal();
      }
    };

    const stopForwardingDiscovery = forwardStageSignal(discoverySignal);
    await using connection = await transport.connect<unknown, Response>({
      deviceId,
      port,
      signal: lifetime.signal,
    }).finally(stopForwardingDiscovery);
    const register = await exchange(
      connection,
      { event: "Initialize", data: port } satisfies InitializeRequest,
      isInitializeResponse,
      discoverySignal,
    );

    for (const { key, value, required } of clientSetupSwitches) {
      try {
        const id = nextRequestId();
        await exchange(
          connection,
          {
            event: "Customized",
            data: {
              type: "SetGlobalSwitch",
              id,
              data: {
                client_id: port,
                session_id: -1,
                message: { global_key: key, global_value: value },
              },
              sender: port,
            },
          },
          createCorrelatedFilter(isSetGlobalSwitchResponse, id),
          AbortSignal.timeout(3_000),
        );
      } catch (err) {
        debug(`setupClient ${deviceId}:${port} ${key} failed %O`, err);
        if (required) throw err;
      }
    }

    return register.data.info;
  }

  async #setupClient(transport: Transport, clientId: string): Promise<void> {
    const { deviceId, port } = this.#resolveClientId(clientId);
    let session: InternalClientSession | undefined;
    try {
      session = await this.#openClientSession(
        clientId,
        { signal: AbortSignal.timeout(3_000) },
        transport,
      );
      for (const { key, value } of clientSetupSwitches) {
        try {
          const id = nextRequestId();
          const signal = AbortSignal.timeout(3_000);
          const responsePromise = session.waitForMessage(
            createCorrelatedFilter(isSetGlobalSwitchResponse, id),
            {
              description: "Customized SetGlobalSwitch",
              signal,
            },
          );
          session.sendCustomized("SetGlobalSwitch", { global_key: key, global_value: value }, -1, id);
          await Promise.all([responsePromise, session.writesSettled]);
        } catch (err) {
          debug(`setupClient ${deviceId}:${port} ${key} failed %O`, err);
        }
      }
    } catch (err) {
      debug(`setupClient ${deviceId}:${port} session failed %O`, err);
    } finally {
      await session?.close().catch(() => {});
    }
  }
}

export * from "./types.ts";

export type { ClientTarget };
export { nextRequestId } from "./request-id.ts";
