// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, type TransformStream } from "node:stream/web";
import { createDebug } from "obug";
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
import { isDaemonLifecycleError } from "./daemon/manager.ts";
import { nextRequestId } from "./request-id.ts";
import { DaemonTransport } from "./transport/daemon.ts";
import { HDTTransport } from "./transport/hdt.ts";
import {
  type App,
  type Client,
  type ClientList,
  type Connection,
  type Device,
  type ListAvailableAppsOptions,
  type OpenAppOptions,
  Platform,
  type Transport,
  type TransportConnectOptions,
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
const openAppClientWaitTimeoutMs = 55_000;
const MAIN_THREAD_SUPPORTED_DOMAINS = ["Debugger", "Runtime", "HeapProfiler", "Profiler"] as const;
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

export { ClientId, Platform };
export type { ListAvailableAppsOptions, OpenAppOptions };

export interface CDPSessionOptions {
  signal?: AbortSignal | undefined;
}

export interface CDPSendOptions {
  isMainThread?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface CDPEventMessage<Params = unknown> {
  method: string;
  params?: Params;
  sessionId?: string;
}

export interface CDPSessionMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
  sessionId?: string;
}

export interface CDPSessionStreamOptions {
  idleMs?: number | undefined;
  maxMs?: number | undefined;
  onIdle?: (() => boolean) | undefined;
  signal?: AbortSignal | undefined;
}

export interface CDPWaitForEventOptions<Params = unknown> {
  filter?: ((params: Params, event: CDPEventMessage<Params>) => boolean) | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface CDPSession extends AsyncDisposable {
  readonly closed: Promise<void>;
  send<Params = never>(
    method: string,
    params?: Params,
    options?: CDPSendOptions,
  ): void;
  call<Output = unknown, Params = never>(
    method: string,
    params?: Params,
    options?: CDPSendOptions,
  ): Promise<Output>;
  waitForEvent<Params = unknown>(
    method: string,
    options?: CDPWaitForEventOptions<Params>,
  ): Promise<Params>;
  events<Params = unknown>(
    method: string,
    options?: CDPSessionStreamOptions,
  ): AsyncIterableIterator<CDPEventMessage<Params>>;
  events(options?: CDPSessionStreamOptions): AsyncIterableIterator<CDPSessionMessage>;
  on<Params = unknown>(
    method: string,
    listener: (params: Params, event: CDPEventMessage<Params>) => void,
    options?: { signal?: AbortSignal | undefined },
  ): () => void;
  onAny(
    listener: (message: CDPSessionMessage) => void,
    options?: { signal?: AbortSignal | undefined },
  ): () => void;
  close(): Promise<void>;
}

export interface ClientSessionOptions {
  signal?: AbortSignal | undefined;
}

export interface CustomizedEventEnvelope<TMessage = unknown> {
  sessionId?: number | undefined;
  message: TMessage;
  raw: Response;
}

export interface ClientWaitForMessageOptions {
  description?: string | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface ClientWaitForCustomizedOptions<T = unknown> {
  sessionId?: number | undefined;
  id?: number | undefined;
  filter?: ((message: T, envelope: CustomizedEventEnvelope<T>) => boolean) | undefined;
  description?: string | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface ClientCustomizedStreamOptions extends CDPSessionStreamOptions {
  sessionId?: number | undefined;
}

export interface ClientSession extends AsyncDisposable {
  readonly closed: Promise<void>;
  readonly writesSettled: Promise<void>;
  send(envelope: unknown): void;
  sendCustomized(type: string, message: unknown, sessionId?: number, id?: number): void;
  waitForMessage<T extends Response>(
    predicate: (message: Response) => message is T,
    options?: ClientWaitForMessageOptions,
  ): Promise<T>;
  waitForMessage<T = Response>(
    predicate?: (message: Response) => boolean,
    options?: ClientWaitForMessageOptions,
  ): Promise<T>;
  waitForCustomized<T = unknown>(
    type: string,
    options?: ClientWaitForCustomizedOptions<T>,
  ): Promise<T>;
  messages(options?: CDPSessionStreamOptions): AsyncIterableIterator<Response>;
  customized<T = unknown>(
    type: string,
    options?: ClientCustomizedStreamOptions,
  ): AsyncIterableIterator<CustomizedEventEnvelope<T>>;
  onMessage(
    listener: (message: Response) => void,
    options?: { signal?: AbortSignal | undefined },
  ): () => void;
  onCustomized<T = unknown>(
    type: string,
    listener: (message: T, envelope: CustomizedEventEnvelope<T>) => void,
    options?: { sessionId?: number | undefined; signal?: AbortSignal | undefined },
  ): () => void;
  close(): Promise<void>;
}

interface InternalClientSession extends ClientSession {
  readonly clientId: string;
  readonly transportName: string;
}

type Pipeline = {
  input: TransformStream[];
  output: TransformStream[];
};

type ClientListTransport = Transport & {
  listClients(): Promise<Client[]>;
};

function hasClientList(transport: Transport): transport is ClientListTransport {
  return typeof transport.listClients === "function";
}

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

function injectPortClientId(envelope: unknown, port: ClientTarget): unknown {
  if (typeof envelope !== "object" || envelope === null || !("event" in envelope)) {
    return envelope;
  }
  const eventRecord = envelope as Record<string, unknown>;
  if (eventRecord["event"] !== "Customized") {
    return envelope;
  }
  const outerData = eventRecord["data"];
  if (typeof outerData !== "object" || outerData === null) {
    return envelope;
  }
  const outerRecord = outerData as Record<string, unknown>;
  const innerData = outerRecord["data"];
  return {
    ...eventRecord,
    data: {
      ...outerRecord,
      data: typeof innerData === "object" && innerData !== null
        ? { ...(innerData as Record<string, unknown>), client_id: port }
        : innerData,
      sender: port,
    },
  };
}

function extractCustomizedEnvelopeDetail<T = unknown>(
  raw: Response,
  expectedType: string,
  expectedId?: number,
  expectedSessionId?: number,
): CustomizedEventEnvelope<T> | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const envelope = raw as {
    event?: unknown;
    data?: {
      type?: unknown;
      data?: {
        session_id?: unknown;
        message?: unknown;
      };
    };
  };
  if (envelope.event !== "Customized" || envelope.data?.type !== expectedType) {
    return undefined;
  }
  const payload = envelope.data.data;
  if (!payload || !("message" in payload) || payload.message === undefined) {
    return undefined;
  }
  const responseSessionId = payload.session_id;
  if (
    expectedSessionId !== undefined
    && expectedSessionId >= 0
    && typeof responseSessionId === "number"
    && responseSessionId >= 0
    && responseSessionId !== expectedSessionId
  ) {
    return undefined;
  }
  let parsed: unknown;
  if (typeof payload.message === "string") {
    try {
      parsed = JSON.parse(payload.message);
    } catch (err) {
      throw new Error(`Failed to parse response for type ${expectedType}`, { cause: err });
    }
  } else {
    parsed = payload.message;
  }
  if (expectedId !== undefined) {
    if (
      typeof parsed !== "object"
      || parsed === null
      || (parsed as { id?: unknown }).id !== expectedId
    ) {
      return undefined;
    }
  }
  return {
    sessionId: typeof responseSessionId === "number" ? responseSessionId : undefined,
    message: parsed as T,
    raw,
  };
}

function extractCustomizedEnvelope(
  raw: Response,
  expectedType: string,
  expectedId?: number,
  expectedSessionId?: number,
): unknown {
  return extractCustomizedEnvelopeDetail(raw, expectedType, expectedId, expectedSessionId)?.message;
}

function combineSignals(
  signal?: AbortSignal,
  timeoutMs?: number,
): AbortSignal | undefined {
  const timeoutSignal = timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined;
  if (signal && timeoutSignal) return AbortSignal.any([signal, timeoutSignal]);
  return signal ?? timeoutSignal;
}

function createManagedEventStream<T>(options: {
  closed: Promise<void>;
  subscribe: (push: (item: T) => void) => () => void;
  streamOptions?: CDPSessionStreamOptions | undefined;
}): AsyncIterableIterator<T> {
  const { closed, subscribe, streamOptions } = options;
  const signal = streamOptions?.signal;
  const idleMs = streamOptions?.idleMs;
  const maxMs = streamOptions?.maxMs;
  const onIdle = streamOptions?.onIdle;

  const queue: T[] = [];
  let pendingNext:
    | {
      resolve: (result: IteratorResult<T>) => void;
      reject: (reason: unknown) => void;
    }
    | undefined;
  let ended = false;
  let failure: unknown;
  let hasFailure = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (maxTimer !== undefined) {
      clearTimeout(maxTimer);
      maxTimer = undefined;
    }
  };

  const cleanup = () => {
    clearTimers();
    unsubscribe();
    signal?.removeEventListener("abort", onAbort);
  };

  const finishDone = () => {
    if (ended) return;
    ended = true;
    cleanup();
    if (pendingNext) {
      const waiter = pendingNext;
      pendingNext = undefined;
      waiter.resolve({ value: undefined, done: true });
    }
  };

  const finishError = (err: unknown) => {
    if (ended) return;
    ended = true;
    hasFailure = true;
    failure = err;
    cleanup();
    if (pendingNext) {
      const waiter = pendingNext;
      pendingNext = undefined;
      waiter.reject(err);
    }
  };

  const scheduleIdle = () => {
    if (ended || idleMs === undefined) return;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (ended) return;
      if (onIdle?.() === true) {
        scheduleIdle();
        return;
      }
      finishDone();
    }, idleMs);
  };

  const onAbort = () => {
    finishError(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
  };

  const unsubscribe = subscribe((item) => {
    if (ended) return;
    scheduleIdle();
    if (pendingNext) {
      const waiter = pendingNext;
      pendingNext = undefined;
      waiter.resolve({ value: item, done: false });
      return;
    }
    queue.push(item);
  });

  if (signal) {
    if (signal.aborted) {
      finishError(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  if (!ended) {
    if (maxMs !== undefined) {
      maxTimer = setTimeout(finishDone, maxMs);
    }
    scheduleIdle();
    void closed.then(finishDone, finishError);
  }

  const iterator: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator]() {
      return iterator;
    },
    next(): Promise<IteratorResult<T>> {
      if (queue.length > 0) {
        return Promise.resolve({ value: queue.shift()!, done: false });
      }
      if (hasFailure) {
        return Promise.reject(failure);
      }
      if (ended) {
        return Promise.resolve({ value: undefined, done: true });
      }
      return new Promise<IteratorResult<T>>((resolve, reject) => {
        pendingNext = { resolve, reject };
      });
    },
    return(): Promise<IteratorResult<T>> {
      finishDone();
      queue.length = 0;
      return Promise.resolve({ value: undefined, done: true });
    },
    throw(err?: unknown): Promise<IteratorResult<T>> {
      finishDone();
      queue.length = 0;
      return Promise.reject(err);
    },
  };

  return iterator;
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

export class Connector<TPlatform extends string = Platform> {
  #transports: Transport[];
  #hdtTransports: HDTTransport[];
  #daemonTransports: DaemonTransport[];

  constructor(transports: Transport[]) {
    this.#transports = transports;
    this.#hdtTransports = transports.filter((t): t is HDTTransport => t instanceof HDTTransport);
    this.#daemonTransports = transports.filter((t): t is DaemonTransport => t instanceof DaemonTransport);
  }

  async listClients(): Promise<ClientList> {
    const discoveryFailures: unknown[] = [];

    // 0. Try to get clients from daemon transport, which supports multiplexing.
    const daemonClientResults = await Promise.allSettled(
      this.#daemonTransports.map(async (transport) => {
        const clients = await transport.listClients();
        await Promise.allSettled(
          clients.flatMap(({ id }) => this.#setupClient(transport, id)),
        );
        return clients;
      }),
    );
    const fulfilledDaemonClientResults = daemonClientResults
      .filter((r) => r.status === "fulfilled");
    discoveryFailures.push(
      ...daemonClientResults.filter((r) => r.status === "rejected").map((r) => r.reason),
    );
    const daemonClients = fulfilledDaemonClientResults.flatMap((r) => r.value);

    if (fulfilledDaemonClientResults.length > 0) {
      debug("Using clients from daemon transport: %o", daemonClients);
      return withTransports(
        daemonClients,
        fulfilledDaemonClientResults.flatMap(r => r.value.transports ?? ["daemon"]),
      );
    }

    const daemonLifecycleFailure = daemonClientResults
      .filter((result) => result.status === "rejected")
      .map(result => result.reason)
      .find(isDaemonLifecycleError);
    if (daemonLifecycleFailure) {
      // A lifecycle failure means the daemon may still own the one permitted
      // debug-router connection. Falling back to HDT/direct transports here
      // could create a second active connection and break both callers.
      throw daemonLifecycleFailure;
    }

    // 1. If no daemon transport fulfilled, try HDT transport, which also supports multiplexing.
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
    const directTransports = this.#transports
      .filter(t => !(t instanceof DaemonTransport));
    const clientListTransports = directTransports
      .filter(t => !(t instanceof HDTTransport))
      .filter(hasClientList);
    const deviceProbeTransports = directTransports.filter(t => !hasClientList(t));

    const [clientListResults, transportDevices] = await Promise.all([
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
        deviceProbeTransports.map(async (transport) => ({
          transport,
          devices: await transport.listDevices(),
        })),
      ),
    ]);

    for (const result of clientListResults) {
      if (result.status === "rejected") {
        discoveryFailures.push(result.reason);
        debug("listClients: listClients failed on one transport: %O", result.reason);
      }
    }

    for (const result of transportDevices) {
      if (result.status === "rejected") {
        discoveryFailures.push(result.reason);
        debug("listClients: listDevices failed on one transport: %O", result.reason);
      }
    }

    const fulfilledClientListResults = clientListResults
      .filter(result => result.status === "fulfilled");
    const fulfilledTransportDevices = transportDevices
      .filter(result => result.status === "fulfilled");
    if (
      fulfilledClientListResults.length === 0
      && fulfilledTransportDevices.length === 0
      && discoveryFailures.length > 0
    ) {
      throwClientDiscoveryFailures(discoveryFailures);
    }

    const results = await Promise.allSettled(
      fulfilledTransportDevices
        .map(r => r.value)
        .flatMap(({ transport, devices }) => devices.flatMap(({ id }) => this.#listClientsForDevice(transport, id))),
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
      ...fulfilledTransportDevices.map(r => r.value.transport.id),
    ];
    return withTransports(
      [
        ...fulfilledClientListResults.flatMap((r) => r.value.clients),
        ...fulfilledClientResults.flatMap((r) => r.value),
      ],
      fulfilledTransports.length > 0 ? fulfilledTransports : undefined,
    );
  }

  async listDevices(): Promise<Device[]> {
    const results = await Promise.allSettled(
      this.#transports.map(t => t.listDevices()),
    );

    return results
      .filter(result => result.status === "fulfilled")
      .flatMap(({ value }) => value);
  }

  async listAvailableApps(deviceId: string, options?: ListAvailableAppsOptions<TPlatform>): Promise<App[]> {
    const transport = await this.#findTransportWithDeviceId(deviceId, options?.platform);

    return await transport.listAvailableApps(
      deviceId,
      options?.platform === undefined ? undefined : { platform: options.platform },
    );
  }

  async openApp(deviceId: string, packageName: string, options?: OpenAppOptions<TPlatform>): Promise<string> {
    const transport = await this.#findTransportWithDeviceId(deviceId, options?.platform);

    await transport.openApp(deviceId, packageName, options);

    const signal = AbortSignal.any([
      options?.signal,
      AbortSignal.timeout(openAppClientWaitTimeoutMs),
    ].filter(i => i !== undefined));

    const { setTimeout } = await import("node:timers/promises");
    while (!signal.aborted) {
      try {
        const clients = hasClientList(transport)
          ? (await transport.listClients())
            .filter(({ id }) => ClientId.deserialize(id)?.deviceId === deviceId)
          : await this.#listClientsForDevice(transport, deviceId);

        const appClient = clients.find(({ info }) =>
          /** Android */ info.AppProcessName === packageName
            /** iOS */ || info.bundleId === packageName
            /** OpenHarmony */ || info.bundleName === packageName
        );
        if (appClient !== undefined) {
          return appClient.id;
        }
      } catch (err) {
        // ignore error
        debug(`openApp ${deviceId} ${packageName} client not found %o`, err);
      }
      try {
        await setTimeout(1_000, undefined, { signal });
      } catch {
        break;
      }
    }

    throw new Error(
      `Timed out waiting for app client ${packageName} on device ${deviceId}.`,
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
    const signal = AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal });
    const responsePromise = session.waitForMessage(isGetGlobalSwitchResponse, {
      description: "Customized GetGlobalSwitch",
      signal,
    });
    session.sendCustomized("GetGlobalSwitch", { global_key: key }, -1);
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
    const signal = AbortSignal.timeout(10_000);
    await using session = await this.#openClientSession(clientId, { signal });
    const responsePromise = session.waitForMessage(isSetGlobalSwitchResponse, {
      description: "Customized SetGlobalSwitch",
      signal,
    });
    session.sendCustomized("SetGlobalSwitch", { global_key: key, global_value: value }, -1);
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

    interface PendingRequest {
      method: string;
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      cleanupAbort?: () => void;
    }

    const pending = new Map<number, PendingRequest>();
    const methodListeners = new Map<string, Set<(params: unknown, event: CDPEventMessage) => void>>();
    const anyListeners = new Set<(message: CDPSessionMessage) => void>();

    let ended = false;
    let closeReason: unknown;
    let hasCloseError = false;
    let resolveClosed!: () => void;
    let rejectClosed!: (reason: unknown) => void;
    const closed = new Promise<void>((res, rej) => {
      resolveClosed = res;
      rejectClosed = rej;
    });
    void closed.catch(() => {});

    const finishCdp = (err?: unknown, hasError = false) => {
      if (ended) return;
      ended = true;
      offRaw();
      if (hasError) {
        hasCloseError = true;
        closeReason = err;
        for (const req of pending.values()) {
          req.cleanupAbort?.();
          req.reject(err);
        }
        pending.clear();
        rejectClosed(err);
      } else {
        for (const req of pending.values()) {
          req.cleanupAbort?.();
          req.reject(
            new Error(
              `Transport ${clientSession.transportName} ended cleanly (EOF) while waiting for a response to method ${req.method} on clientId: ${clientSession.clientId}.`,
            ),
          );
        }
        pending.clear();
        resolveClosed();
      }
      methodListeners.clear();
      anyListeners.clear();
    };

    const offRaw = clientSession.onMessage((raw) => {
      if (ended) return;
      if (isListSessionResponse(raw)) {
        const sessions = raw.data.data;
        if (Array.isArray(sessions) && !sessions.some(s => s?.session_id === sessionId)) {
          finishCdp();
          void clientSession.close().catch(() => {});
          return;
        }
      }

      let message: CDPSessionMessage | undefined;
      try {
        message = extractCustomizedEnvelope(raw, "CDP", undefined, sessionId) as CDPSessionMessage | undefined;
      } catch (err) {
        finishCdp(err, true);
        void clientSession.close().catch(() => {});
        return;
      }
      if (!message) return;

      for (const listener of [...anyListeners]) {
        try {
          listener(message);
        } catch {
          // Listener errors must not break the pump.
        }
      }

      if (typeof message.id === "number") {
        const req = pending.get(message.id);
        if (req) {
          pending.delete(message.id);
          req.cleanupAbort?.();
          if (message.error !== undefined) {
            req.reject(
              new Error(`CDP request error: ${message.error.message}`, {
                cause: message,
              }),
            );
          } else if ("result" in message) {
            req.resolve(message.result);
          } else {
            req.reject(new Error("No result in CDP response message", { cause: message }));
          }
        }
      }

      if (typeof message.method === "string") {
        const event: CDPEventMessage = {
          method: message.method,
          ...(message.params === undefined ? {} : { params: message.params }),
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
        };
        const listeners = methodListeners.get(message.method);
        if (listeners) {
          for (const listener of [...listeners]) {
            try {
              listener(message.params, event);
            } catch {
              // Listener errors must not break the pump.
            }
          }
        }
      }
    });

    void clientSession.closed.then(
      () => finishCdp(),
      (err) => finishCdp(err, true),
    );

    const close = async (): Promise<void> => {
      finishCdp(new Error("CDPSession closed"), true);
      await clientSession.close();
    };

    const on = <Params = unknown>(
      method: string,
      listener: (params: Params, event: CDPEventMessage<Params>) => void,
      listenerOptions?: { signal?: AbortSignal | undefined },
    ): () => void => {
      if (ended || listenerOptions?.signal?.aborted) {
        return () => {};
      }
      let set = methodListeners.get(method);
      if (!set) {
        set = new Set();
        methodListeners.set(method, set);
      }
      const wrapped = listener as (params: unknown, event: CDPEventMessage) => void;
      set.add(wrapped);

      const unsubscribe = () => {
        set?.delete(wrapped);
        if (set?.size === 0) {
          methodListeners.delete(method);
        }
        listenerOptions?.signal?.removeEventListener("abort", unsubscribe);
      };
      listenerOptions?.signal?.addEventListener("abort", unsubscribe, { once: true });
      return unsubscribe;
    };

    const onAny = (
      listener: (message: CDPSessionMessage) => void,
      listenerOptions?: { signal?: AbortSignal | undefined },
    ): () => void => {
      if (ended || listenerOptions?.signal?.aborted) {
        return () => {};
      }
      anyListeners.add(listener);
      const unsubscribe = () => {
        anyListeners.delete(listener);
        listenerOptions?.signal?.removeEventListener("abort", unsubscribe);
      };
      listenerOptions?.signal?.addEventListener("abort", unsubscribe, { once: true });
      return unsubscribe;
    };

    const waitForEvent = <Params = unknown>(
      method: string,
      waitOptions: CDPWaitForEventOptions<Params> = {},
    ): Promise<Params> => {
      const callSignal = combineSignals(waitOptions.signal, waitOptions.timeoutMs);
      if (callSignal?.aborted) {
        return Promise.reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError"));
      }
      if (ended) {
        if (hasCloseError) return Promise.reject(closeReason);
        return Promise.reject(
          new Error(
            `Transport ${clientSession.transportName} ended cleanly (EOF) while waiting for event ${method} on clientId: ${clientSession.clientId}.`,
          ),
        );
      }

      return new Promise<Params>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          offEvent();
          callSignal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () => {
          finish(() => reject(callSignal?.reason ?? new DOMException("The operation was aborted", "AbortError")));
        };
        if (callSignal) {
          callSignal.addEventListener("abort", onAbort, { once: true });
        }

        const offEvent = on<Params>(method, (params, event) => {
          try {
            if (waitOptions.filter && !waitOptions.filter(params, event)) {
              return;
            }
          } catch (err) {
            finish(() => reject(err));
            return;
          }
          finish(() => resolve(params));
        });

        void closed.then(
          () => {
            finish(() =>
              reject(
                new Error(
                  `Transport ${clientSession.transportName} ended cleanly (EOF) while waiting for event ${method} on clientId: ${clientSession.clientId}.`,
                ),
              )
            );
          },
          (err) => finish(() => reject(err)),
        );
      });
    };

    function events<Params = unknown>(
      method: string,
      streamOptions?: CDPSessionStreamOptions,
    ): AsyncIterableIterator<CDPEventMessage<Params>>;
    function events(streamOptions?: CDPSessionStreamOptions): AsyncIterableIterator<CDPSessionMessage>;
    function events<Params = unknown>(
      methodOrOptions?: string | CDPSessionStreamOptions,
      maybeOptions?: CDPSessionStreamOptions,
    ): AsyncIterableIterator<CDPEventMessage<Params>> | AsyncIterableIterator<CDPSessionMessage> {
      if (typeof methodOrOptions === "string") {
        return createManagedEventStream<CDPEventMessage<Params>>({
          closed,
          streamOptions: maybeOptions,
          subscribe: (push) => on<Params>(methodOrOptions, (_params, event) => push(event)),
        });
      }
      return createManagedEventStream<CDPSessionMessage>({
        closed,
        streamOptions: methodOrOptions,
        subscribe: (push) => onAny(push),
      });
    }

    const validateSend = (method: string, sendOptions: CDPSendOptions): boolean => {
      const { isMainThread = false, signal } = sendOptions;
      if (isMainThread && !MAIN_THREAD_SUPPORTED_DOMAINS.some(domain => method.startsWith(`${domain}.`))) {
        throw new Error(
          `Method ${method} is not supported for main thread. Supported domains: ${
            MAIN_THREAD_SUPPORTED_DOMAINS.join(", ")
          }`,
        );
      }
      signal?.throwIfAborted();
      options.signal?.throwIfAborted();
      if (ended) {
        if (hasCloseError) throw closeReason;
        throw new Error(`CDPSession for clientId: ${clientId} sessionId: ${sessionId} is already closed.`);
      }
      return isMainThread;
    };

    return {
      closed,
      send<Params = never>(
        method: string,
        params?: Params,
        sendOptions: CDPSendOptions = {},
      ): void {
        const isMainThread = validateSend(method, sendOptions);
        clientSession.sendCustomized(
          "CDP",
          {
            id: nextRequestId(),
            method,
            ...(params === undefined ? {} : { params }),
            ...(isMainThread ? { sessionId: "Main" } : {}),
          },
          sessionId,
        );
      },
      async call<Output = unknown, Params = never>(
        method: string,
        params?: Params,
        sendOptions: CDPSendOptions = {},
      ): Promise<Output> {
        const isMainThread = validateSend(method, sendOptions);
        const { signal } = sendOptions;

        const id = nextRequestId();
        const rawResult = await new Promise<unknown>((resolve, reject) => {
          const entry: PendingRequest = { method, resolve, reject };
          if (signal) {
            const onAbort = () => {
              if (!pending.delete(id)) return;
              reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            entry.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
          }
          pending.set(id, entry);

          try {
            clientSession.sendCustomized(
              "CDP",
              {
                id,
                method,
                ...(params === undefined ? {} : { params }),
                ...(isMainThread ? { sessionId: "Main" } : {}),
              },
              sessionId,
            );
          } catch (err) {
            if (pending.delete(id)) {
              entry.cleanupAbort?.();
            }
            reject(err);
          }
        });

        await clientSession.writesSettled;
        return await decompressCDPResult(method, rawResult as Output);
      },
      waitForEvent,
      events,
      on,
      onAny,
      close,
      async [Symbol.asyncDispose]() {
        await close();
      },
    };
  }

  async sendStream<I, O>(
    clientId: string,
    inputStream: ReadableStream<I>,
    { signal, pipeline }: { signal?: AbortSignal | undefined; pipeline?: Pipeline | undefined } = {},
  ): Promise<OutputStream<O>> {
    const { transportId, deviceId, port } = this.#resolveClientId(clientId);
    const transport = await this.#findTransportWithDeviceId(deviceId, transportId);

    return await this.#connect(
      transport,
      { transportId, deviceId, port, signal },
      inputStream,
      pipeline ?? { input: [], output: [] },
    );
  }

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
    options: { signal?: AbortSignal | undefined } = {},
    explicitTransport?: Transport,
  ): Promise<InternalClientSession> {
    options.signal?.throwIfAborted();
    const { transportId, deviceId, port } = this.#resolveClientId(clientId);
    const transport = explicitTransport ?? await this.#findTransportWithDeviceId(deviceId, transportId);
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

    const canonicalClientId = ClientId.serialize(transportId, deviceId, port);
    const transportName = transport.constructor.name;
    const listeners = new Set<(message: Response) => void>();

    let ended = false;
    let closeError: unknown;
    let hasCloseError = false;
    let resolveClosed!: () => void;
    let rejectClosed!: (reason: unknown) => void;
    const closed = new Promise<void>((res, rej) => {
      resolveClosed = res;
      rejectClosed = rej;
    });
    void closed.catch(() => {});

    let writeChain: Promise<void> = Promise.resolve();
    let disposePromise: Promise<void> | undefined;

    const reader = conn.readable.getReader();

    const disposeConn = (): Promise<void> => {
      disposePromise ??= (async () => {
        debug(`connect ${deviceId}:${port} close connection`);
        await writeChain.catch(() => {});
        await conn[Symbol.asyncDispose]();
      })();
      void disposePromise.catch(() => {});
      return disposePromise;
    };

    const finishSession = (err?: unknown, isError = false) => {
      if (ended) return;
      ended = true;
      options.signal?.removeEventListener("abort", onSessionAbort);
      listeners.clear();
      if (isError) {
        hasCloseError = true;
        closeError = err;
        rejectClosed(err);
      } else {
        resolveClosed();
      }
    };

    const onSessionAbort = () => {
      const reason = options.signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
      finishSession(reason, true);
      void reader.cancel(reason).catch(() => {});
      void disposeConn();
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onSessionAbort();
      } else {
        options.signal.addEventListener("abort", onSessionAbort, { once: true });
      }
    }

    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            if (!ended) {
              if (options.signal?.aborted) {
                finishSession(
                  options.signal.reason ?? new DOMException("The operation was aborted", "AbortError"),
                  true,
                );
              } else {
                finishSession();
              }
            }
            break;
          }
          debug(`connect ${deviceId}:${port} output stream receive %O`, value);
          for (const listener of [...listeners]) {
            try {
              listener(value);
            } catch {
              // Listener errors must not break the pump.
            }
          }
        }
      } catch (err) {
        const failure = options.signal?.aborted ? (options.signal.reason ?? err) : err;
        finishSession(failure, true);
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore if already released.
        }
      }
    })();

    const send = (envelope: unknown): void => {
      options.signal?.throwIfAborted();
      if (ended) {
        if (hasCloseError) throw closeError;
        throw new Error(`ClientSession for clientId: ${canonicalClientId} is already closed.`);
      }
      const transformed = injectPortClientId(envelope, port);
      writeChain = writeChain.then(async () => {
        if (ended) return;
        const writer = conn.writable.getWriter();
        try {
          debug(`connect ${deviceId}:${port} input stream send %o`, JSON.stringify(transformed));
          await writer.write(transformed);
        } finally {
          writer.releaseLock();
        }
      });
      void writeChain.catch((err) => {
        const failure = options.signal?.aborted ? (options.signal.reason ?? err) : err;
        debug(`connect ${deviceId}:${port} input stream err %O`, failure);
        finishSession(failure, true);
        void reader.cancel(failure).catch(() => {});
      });
    };

    const sendCustomized = (
      type: string,
      message: unknown,
      sessionId = -1,
      id?: number,
    ): void => {
      send({
        event: "Customized",
        data: {
          type,
          ...(id === undefined ? {} : { id }),
          data: {
            client_id: -1,
            session_id: sessionId,
            message,
          },
          sender: -1,
        },
        from: -1,
      });
    };

    const onMessage = (
      listener: (message: Response) => void,
      listenerOptions?: { signal?: AbortSignal | undefined },
    ): () => void => {
      if (ended || listenerOptions?.signal?.aborted) {
        return () => {};
      }
      listeners.add(listener);
      const unsubscribe = () => {
        listeners.delete(listener);
        listenerOptions?.signal?.removeEventListener("abort", unsubscribe);
      };
      listenerOptions?.signal?.addEventListener("abort", unsubscribe, { once: true });
      return unsubscribe;
    };

    function waitForMessage<T extends Response>(
      predicate: (message: Response) => message is T,
      waitOptions?: {
        description?: string | undefined;
        signal?: AbortSignal | undefined;
        timeoutMs?: number | undefined;
      },
    ): Promise<T>;
    function waitForMessage<T = Response>(
      predicate?: (message: Response) => boolean,
      waitOptions?: {
        description?: string | undefined;
        signal?: AbortSignal | undefined;
        timeoutMs?: number | undefined;
      },
    ): Promise<T>;
    function waitForMessage<T = Response>(
      predicate: (message: Response) => boolean = () => true,
      waitOptions: {
        description?: string | undefined;
        signal?: AbortSignal | undefined;
        timeoutMs?: number | undefined;
      } = {},
    ): Promise<T> {
      const description = waitOptions.description ?? "request";
      const callSignal = combineSignals(waitOptions.signal, waitOptions.timeoutMs);
      if (callSignal?.aborted) {
        return Promise.reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError"));
      }
      if (ended) {
        if (hasCloseError) return Promise.reject(closeError);
        return Promise.reject(
          new Error(
            `Transport ${transportName} ended cleanly (EOF) while waiting for a response to ${description} on clientId: ${canonicalClientId}.`,
          ),
        );
      }

      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          off();
          callSignal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () => {
          finish(() => reject(callSignal?.reason ?? new DOMException("The operation was aborted", "AbortError")));
        };
        if (callSignal) {
          callSignal.addEventListener("abort", onAbort, { once: true });
        }

        const off = onMessage((msg) => {
          try {
            if (!predicate(msg)) return;
          } catch (err) {
            finish(() => reject(err));
            return;
          }
          finish(() => resolve(msg as unknown as T));
        });

        void closed.then(
          () => {
            finish(() =>
              reject(
                new Error(
                  `Transport ${transportName} ended cleanly (EOF) while waiting for a response to ${description} on clientId: ${canonicalClientId}.`,
                ),
              )
            );
          },
          (err) => finish(() => reject(err)),
        );
      });
    }

    const onCustomized = <T = unknown>(
      type: string,
      listener: (message: T, envelope: CustomizedEventEnvelope<T>) => void,
      customizedOptions?: { sessionId?: number | undefined; signal?: AbortSignal | undefined },
    ): () => void => {
      return onMessage(
        (raw) => {
          let detail: CustomizedEventEnvelope<T> | undefined;
          try {
            detail = extractCustomizedEnvelopeDetail<T>(raw, type, undefined, customizedOptions?.sessionId);
          } catch (err) {
            finishSession(err, true);
            void reader.cancel(err).catch(() => {});
            void disposeConn();
            return;
          }
          if (!detail) return;
          listener(detail.message, detail);
        },
        customizedOptions?.signal === undefined ? undefined : { signal: customizedOptions.signal },
      );
    };

    const waitForCustomized = <T = unknown>(
      type: string,
      waitOptions: ClientWaitForCustomizedOptions<T> = {},
    ): Promise<T> => {
      const description = waitOptions.description ?? `Customized ${type}`;
      const callSignal = combineSignals(waitOptions.signal, waitOptions.timeoutMs);
      if (callSignal?.aborted) {
        return Promise.reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError"));
      }
      if (ended) {
        if (hasCloseError) return Promise.reject(closeError);
        return Promise.reject(
          new Error(
            `Transport ${transportName} ended cleanly (EOF) while waiting for a response to ${description} on clientId: ${canonicalClientId}.`,
          ),
        );
      }

      return new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          off();
          callSignal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () => {
          finish(() => reject(callSignal?.reason ?? new DOMException("The operation was aborted", "AbortError")));
        };
        if (callSignal) {
          callSignal.addEventListener("abort", onAbort, { once: true });
        }

        const off = onMessage((raw) => {
          let detail: CustomizedEventEnvelope<T> | undefined;
          try {
            detail = extractCustomizedEnvelopeDetail<T>(raw, type, waitOptions.id, waitOptions.sessionId);
            if (!detail) return;
            if (waitOptions.filter && !waitOptions.filter(detail.message, detail)) return;
          } catch (err) {
            finish(() => reject(err));
            return;
          }
          finish(() => resolve(detail.message));
        });

        void closed.then(
          () => {
            finish(() =>
              reject(
                new Error(
                  `Transport ${transportName} ended cleanly (EOF) while waiting for a response to ${description} on clientId: ${canonicalClientId}.`,
                ),
              )
            );
          },
          (err) => finish(() => reject(err)),
        );
      });
    };

    const messages = (streamOptions?: CDPSessionStreamOptions): AsyncIterableIterator<Response> => {
      return createManagedEventStream<Response>({
        closed,
        streamOptions,
        subscribe: (push) => onMessage(push),
      });
    };

    const customized = <T = unknown>(
      type: string,
      streamOptions?: ClientCustomizedStreamOptions,
    ): AsyncIterableIterator<CustomizedEventEnvelope<T>> => {
      return createManagedEventStream<CustomizedEventEnvelope<T>>({
        closed,
        streamOptions,
        subscribe: (push) =>
          onCustomized<T>(
            type,
            (_message, envelope) => push(envelope),
            streamOptions?.sessionId === undefined ? undefined : { sessionId: streamOptions.sessionId },
          ),
      });
    };

    const close = async (): Promise<void> => {
      const hadError = hasCloseError;
      const priorError = closeError;
      const disposeReason = new Error("ClientSession closed");
      finishSession(disposeReason, true);
      await reader.cancel(hadError ? priorError : disposeReason).catch(() => {});
      try {
        await disposeConn();
      } catch (err) {
        if (!hadError) {
          throw err;
        }
        debug("connection cleanup suppressed after request failure %O", err);
      }
    };

    return {
      closed,
      get writesSettled() {
        return writeChain;
      },
      clientId: canonicalClientId,
      transportName,
      send,
      sendCustomized,
      waitForMessage,
      waitForCustomized,
      messages,
      customized,
      onMessage,
      onCustomized,
      close,
      async [Symbol.asyncDispose]() {
        await close();
      },
    };
  }

  #resolveClientId(clientId: string): ClientId {
    const parsed = ClientId.deserialize(clientId);
    if (!parsed) {
      throw new Error(`Invalid clientId: ${clientId}`);
    }
    return parsed;
  }

  async #findTransportWithDeviceId(deviceId: string, transportId?: string): Promise<Transport> {
    const [onlyTransport] = this.#transports;
    if (this.#transports.length === 1 && onlyTransport instanceof DaemonTransport) {
      // The daemon can reuse its pooled target before requiring a fresh device scan.
      return onlyTransport;
    }

    // Keep the same preference as listClients(): if a daemon transport can see
    // this device, stick to it for follow-up requests. Otherwise a faster direct
    // transport can win the race here and bypass the stable daemon path that was
    // used during discovery, which is exactly what made list-sessions flaky.
    const daemonTransport = await this.#findTransportWithDeviceIdInPool(this.#daemonTransports, deviceId);
    if (daemonTransport) {
      return daemonTransport;
    }

    const nonDaemonTransports = this.#transports.filter(t => !(t instanceof DaemonTransport));
    if (transportId !== undefined) {
      const matchedById = nonDaemonTransports.find(t => t.id === transportId);
      if (matchedById) {
        return matchedById;
      }
      throw new Error(`Transport with id: ${transportId} not found`);
    }

    const transport = await this.#findTransportWithDeviceIdInPool(
      nonDaemonTransports,
      deviceId,
    );
    if (transport) {
      return transport;
    }

    throw new Error(`Device with id: ${deviceId} not found`);
  }

  async #findTransportWithDeviceIdInPool(transports: Transport[], deviceId: string): Promise<Transport | null> {
    try {
      return await Promise.any(
        transports.map(async (transport) => {
          const devices = await transport.listDevices();
          if (devices.some(({ id }) => id === deviceId)) return transport;
          throw new Error("Not found in this transport");
        }),
      );
    } catch (error) {
      if (error instanceof AggregateError) {
        const daemonLifecycleFailure = error.errors.find(isDaemonLifecycleError);
        if (daemonLifecycleFailure) throw daemonLifecycleFailure;
      }
      return null;
    }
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
    const transport = await this.#findTransportWithDeviceId(deviceId, transportId);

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

  async #listClientsForDevice(
    transport: Transport,
    deviceId: string,
  ): Promise<{ id: string; info: AppInfo; port: number }[]> {
    const MIN_PORT = 8901;
    const PORTS = Array.from({ length: 10 }, (_, i) => MIN_PORT + i);
    const discoverySignal = AbortSignal.timeout(5_000);
    const results = await Promise.allSettled(PORTS.map(async (port: number) => {
      const info = await this.#discoverAndSetupClient(transport, deviceId, port, discoverySignal);
      return { id: ClientId.serialize(transport.id, deviceId, port), info, port };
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
    const result = await this.#probeClient(transport, deviceId, port, discoverySignal, true);
    if (!result.setupTimedOut) return result.info;

    // App-only runtimes may register but never acknowledge Lynx switches. The timed-out
    // connection has been disposed; confirm the same runtime on a fresh connection before
    // publishing it. Do not turn disconnects, cancellation, or replacement into success.
    const current = await this.#probeClient(transport, deviceId, port, AbortSignal.timeout(3_000), false);
    const identityKeys = ["debugRouterId", "AppProcessName", "bundleId", "bundleName", "App"] as const;
    if (identityKeys.some(key => current.info[key] !== result.info[key])) {
      throw new Error("Client identity changed after global-switch setup timed out");
    }
    debug(`setupClient ${deviceId}:${port} retaining registered client without confirmed Lynx switches`);
    return current.info;
  }

  async #probeClient(
    transport: Transport,
    deviceId: string,
    port: number,
    discoverySignal: AbortSignal,
    setup: boolean,
  ): Promise<{ info: AppInfo; setupTimedOut?: boolean }> {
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

    if (!setup) return { info: register.data.info };

    for (const { key, value, required } of clientSetupSwitches) {
      const setupSignal = AbortSignal.timeout(3_000);
      try {
        await exchange(
          connection,
          {
            event: "Customized",
            data: {
              type: "SetGlobalSwitch",
              data: {
                client_id: port,
                session_id: -1,
                message: { global_key: key, global_value: value },
              },
              sender: port,
            },
          },
          isSetGlobalSwitchResponse,
          setupSignal,
        );
      } catch (err) {
        debug(`setupClient ${deviceId}:${port} ${key} failed %O`, err);
        if (
          setupSignal.aborted && err === setupSignal.reason
          && err instanceof DOMException && err.name === "TimeoutError"
          && register.data.info.debugRouterId
        ) {
          return { info: register.data.info, setupTimedOut: true };
        }
        if (required) throw err;
      }
    }

    return { info: register.data.info };
  }

  async #setupClient(transport: Transport, clientId: string): Promise<void> {
    const { deviceId, port } = this.#resolveClientId(clientId);
    for (const { key, value } of clientSetupSwitches) {
      try {
        const signal = AbortSignal.timeout(3_000);
        await using session = await this.#openClientSession(clientId, { signal }, transport);
        const responsePromise = session.waitForMessage(isSetGlobalSwitchResponse, {
          description: "Customized SetGlobalSwitch",
          signal,
        });
        session.sendCustomized("SetGlobalSwitch", { global_key: key, global_value: value }, -1);
        await Promise.all([responsePromise, session.writesSettled]);
      } catch (err) {
        debug(`setupClient ${deviceId}:${port} ${key} failed %O`, err);
      }
    }
  }
}

export * from "./types.ts";

export type { ClientTarget };
export { nextRequestId } from "./request-id.ts";
