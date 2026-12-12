// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { addAbortListener } from "node:events";
import type { ClientTarget } from "./client-id.ts";
import { nextRequestId } from "./request-id.ts";
import { decompressCDPResult } from "./streams/cdp.ts";
import type { Connection } from "./transport/transport.ts";
import {
  type AppResponseMessage,
  createCorrelatedFilter,
  GLOBAL_SWITCH_KEYS,
  type GlobalKeys,
  isGetGlobalSwitchResponse,
  isListSessionResponse,
  isSetGlobalSwitchResponse,
  type Response,
} from "./types.ts";

export const MAIN_THREAD_SUPPORTED_DOMAINS = ["Debugger", "Runtime", "HeapProfiler", "Profiler"] as const;

export interface CDPSessionOptions {
  signal?: AbortSignal | undefined;
  connectTimeoutMs?: number | undefined;
}

export interface CDPSendOptions {
  isMainThread?: boolean | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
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
  idleMs?: number | (() => number) | undefined;
  maxMs?: number | undefined;
  onIdle?: (() => boolean) | undefined;
  signal?: AbortSignal | undefined;
  until?: Promise<unknown> | undefined;
}

export interface ManagedEventStream<T> extends AsyncIterableIterator<T> {
  close(): void;
}

export interface CDPWaitForEventOptions<Params = unknown> {
  filter?: ((params: Params, event: CDPEventMessage<Params>) => boolean) | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface CDPSession extends AsyncDisposable {
  readonly closed: Promise<void>;
  send<Params = never>(method: string, params?: Params, options?: CDPSendOptions): void;
  call<Output = unknown, Params = never>(method: string, params?: Params, options?: CDPSendOptions): Promise<Output>;
  waitForEvent<Params = unknown>(method: string, options?: CDPWaitForEventOptions<Params>): Promise<Params>;
  events<Params = unknown>(
    method: string,
    options?: CDPSessionStreamOptions,
  ): ManagedEventStream<CDPEventMessage<Params>>;
  events(options?: CDPSessionStreamOptions): ManagedEventStream<CDPSessionMessage>;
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

export interface CustomizedEventEnvelope<TMessage = unknown> {
  sessionId?: number | undefined;
  message: TMessage;
  raw: Response;
}

export interface ClientSessionOptions {
  signal?: AbortSignal | undefined;
  connectTimeoutMs?: number | undefined;
  skipDefaultSwitches?: boolean | undefined;
}

export interface ClientCallOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface GlobalSwitchEntry {
  key: GlobalKeys;
  value?: boolean;
  error?: string;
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
  getGlobalSwitch(key: GlobalKeys, options?: ClientCallOptions): Promise<boolean>;
  setGlobalSwitch(key: GlobalKeys, value: boolean, options?: ClientCallOptions): Promise<void>;
  callApp<Output = unknown, Params = never>(
    method: string,
    params?: Params,
    options?: ClientCallOptions,
  ): Promise<Output>;
  openCDPSession(sessionId: number, options?: CDPSessionOptions): CDPSession;
  waitForMessage<T extends Response>(
    predicate: (message: Response) => message is T,
    options?: ClientWaitForMessageOptions,
  ): Promise<T>;
  waitForMessage<T = Response>(
    predicate?: (message: Response) => boolean,
    options?: ClientWaitForMessageOptions,
  ): Promise<T>;
  waitForCustomized<T = unknown>(type: string, options?: ClientWaitForCustomizedOptions<T>): Promise<T>;
  messages(options?: CDPSessionStreamOptions): ManagedEventStream<Response>;
  customized<T = unknown>(
    type: string,
    options?: ClientCustomizedStreamOptions,
  ): ManagedEventStream<CustomizedEventEnvelope<T>>;
  onMessage(listener: (message: Response) => void, options?: { signal?: AbortSignal | undefined }): () => void;
  onCustomized<T = unknown>(
    type: string,
    listener: (message: T, envelope: CustomizedEventEnvelope<T>) => void,
    options?: { sessionId?: number | undefined; signal?: AbortSignal | undefined },
  ): () => void;
  close(): Promise<void>;
}

export function combineSignalWithTimeout(
  signal?: AbortSignal,
  timeoutMs?: number,
): AbortSignal | undefined {
  const timeoutSignal = timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined;
  if (signal && timeoutSignal) return AbortSignal.any([signal, timeoutSignal]);
  return signal ?? timeoutSignal;
}

type CloseListener = (err?: unknown, hasError?: boolean) => void;

interface CloseState {
  readonly closed: Promise<void>;
  readonly ended: () => boolean;
  readonly hasError: () => boolean;
  readonly error: () => unknown;
  onClose(listener: CloseListener): () => void;
  finish(err?: unknown, isError?: boolean): boolean;
}

function createCloseState(): CloseState {
  const { promise: closed, resolve, reject } = Promise.withResolvers<void>();
  void closed.catch(() => {});
  const listeners = new Set<CloseListener>();
  let ended = false;
  let hasError = false;
  let error: unknown;

  return {
    closed,
    ended: () => ended,
    hasError: () => hasError,
    error: () => error,
    onClose(listener: CloseListener): () => void {
      if (ended) {
        listener(error, hasError);
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    finish(err?: unknown, isError = false): boolean {
      if (ended) return false;
      ended = true;
      if (isError) {
        hasError = true;
        error = err;
        reject(err);
      } else {
        resolve();
      }
      const snapshot = [...listeners];
      listeners.clear();
      for (const listener of snapshot) {
        try {
          listener(error, hasError);
        } catch {
          // Listener errors must not break teardown.
        }
      }
      return true;
    },
  };
}

function waitOnce<T>(options: {
  closeState: CloseState;
  eofMessage: string;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  onAborted?: (() => void) | undefined;
  subscribe: (resolve: (value: T) => void, reject: (reason: unknown) => void) => () => void;
}): Promise<T> {
  const { closeState, eofMessage, onAborted, subscribe } = options;
  const callSignal = combineSignalWithTimeout(options.signal, options.timeoutMs);
  if (callSignal?.aborted) {
    onAborted?.();
    return Promise.reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError"));
  }
  if (closeState.ended()) {
    return Promise.reject(closeState.hasError() ? closeState.error() : new Error(eofMessage));
  }

  const { promise, resolve, reject } = Promise.withResolvers<T>();
  let settled = false;
  let abortSub: Disposable | undefined;
  let offClose = () => {};
  let offSub = () => {};

  const finish = (fn: () => void) => {
    if (settled) return;
    settled = true;
    offSub();
    offClose();
    abortSub?.[Symbol.dispose]();
    abortSub = undefined;
    fn();
  };

  if (callSignal) {
    abortSub = addAbortListener(callSignal, () => {
      onAborted?.();
      finish(() => reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError")));
    });
  }
  offSub = subscribe(
    (value) => finish(() => resolve(value)),
    (err) => finish(() => reject(err)),
  );
  offClose = closeState.onClose((err, isError) => {
    finish(() => reject(isError ? err : new Error(eofMessage)));
  });

  return promise;
}

function injectPortClientId(envelope: unknown, port: ClientTarget): unknown {
  if (typeof envelope !== "object" || envelope === null || !("event" in envelope)) {
    return envelope;
  }
  const eventRecord = envelope as Record<string, unknown>;
  if (eventRecord["event"] !== "Customized") return envelope;
  const outerData = eventRecord["data"];
  if (typeof outerData !== "object" || outerData === null) return envelope;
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
      data?: { session_id?: unknown; message?: unknown };
    };
  };
  if (envelope.event !== "Customized" || envelope.data?.type !== expectedType) return undefined;
  const payload = envelope.data.data;
  if (!payload || !("message" in payload) || payload.message === undefined) return undefined;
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
    if (typeof parsed !== "object" || parsed === null || (parsed as { id?: unknown }).id !== expectedId) {
      return undefined;
    }
  }
  return {
    sessionId: typeof responseSessionId === "number" ? responseSessionId : undefined,
    message: parsed as T,
    raw,
  };
}

export function createManagedEventStream<T>(options: {
  onClose?: ((listener: CloseListener) => () => void) | undefined;
  closed?: Promise<void> | undefined;
  subscribe: (push: (item: T) => void) => () => void;
  streamOptions?: CDPSessionStreamOptions | undefined;
}): ManagedEventStream<T> {
  const { onClose, closed, subscribe, streamOptions } = options;
  const signal = streamOptions?.signal;
  const idleMs = streamOptions?.idleMs;
  const maxMs = streamOptions?.maxMs;
  const onIdle = streamOptions?.onIdle;
  const until = streamOptions?.until;

  const queue: T[] = [];
  let head = 0;
  let pendingNext: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void } | undefined;
  let ended = false;
  let failure: unknown;
  let hasFailure = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let abortSub: Disposable | undefined;
  let offClose = () => {};
  const maxDeadline = maxMs !== undefined ? Date.now() + maxMs : undefined;

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const cleanup = () => {
    clearIdleTimer();
    if (maxTimer !== undefined) {
      clearTimeout(maxTimer);
      maxTimer = undefined;
    }
    unsubscribe();
    offClose();
    abortSub?.[Symbol.dispose]();
    abortSub = undefined;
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
    queue.length = 0;
    head = 0;
    cleanup();
    if (pendingNext) {
      const waiter = pendingNext;
      pendingNext = undefined;
      waiter.reject(err);
    }
  };

  const scheduleIdle = () => {
    if (ended || idleMs === undefined) return;
    clearIdleTimer();
    let resolvedIdleMs: number;
    try {
      resolvedIdleMs = typeof idleMs === "function" ? idleMs() : idleMs;
    } catch (err) {
      finishError(err);
      return;
    }
    let waitMs = resolvedIdleMs;
    let deadlineWins = false;
    if (maxDeadline !== undefined) {
      const remainingMs = maxDeadline - Date.now();
      if (remainingMs <= 0) {
        finishDone();
        return;
      }
      if (remainingMs <= resolvedIdleMs) {
        waitMs = remainingMs;
        deadlineWins = true;
      }
    }
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (ended) return;
      if (deadlineWins || (maxDeadline !== undefined && Date.now() >= maxDeadline)) {
        finishDone();
        return;
      }
      try {
        if (onIdle?.() === true) {
          scheduleIdle();
          return;
        }
      } catch (err) {
        finishError(err);
        return;
      }
      finishDone();
    }, waitMs);
  };

  const onAbort = () => {
    finishError(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
  };

  const unsubscribe = subscribe((item) => {
    if (ended) return;
    if (pendingNext) {
      clearIdleTimer();
      const waiter = pendingNext;
      pendingNext = undefined;
      waiter.resolve({ value: item, done: false });
      return;
    }
    queue.push(item);
    scheduleIdle();
  });

  if (signal) {
    if (signal.aborted) onAbort();
    else abortSub = addAbortListener(signal, onAbort);
  }

  if (!ended) {
    if (maxMs !== undefined) maxTimer = setTimeout(finishDone, maxMs);
    scheduleIdle();
    if (onClose) {
      offClose = onClose((err, hasError) => {
        if (hasError) finishError(err);
        else finishDone();
      });
    } else if (closed) {
      void closed.then(finishDone, finishError);
    }
    if (until) void until.then(() => finishDone(), finishError);
  }

  const iterator: ManagedEventStream<T> = {
    [Symbol.asyncIterator]: () => iterator,
    next(): Promise<IteratorResult<T>> {
      if (head < queue.length) {
        const value = queue[head]!;
        head += 1;
        if (head >= 64 && head * 2 >= queue.length) {
          queue.splice(0, head);
          head = 0;
        } else if (head === queue.length) {
          queue.length = 0;
          head = 0;
        }
        return Promise.resolve({ value, done: false });
      }
      scheduleIdle();
      if (hasFailure) return Promise.reject(failure);
      if (ended) return Promise.resolve({ value: undefined, done: true });
      const { promise, resolve, reject } = Promise.withResolvers<IteratorResult<T>>();
      pendingNext = { resolve, reject };
      return promise;
    },
    close: finishDone,
    return(): Promise<IteratorResult<T>> {
      finishDone();
      queue.length = 0;
      head = 0;
      return Promise.resolve({ value: undefined, done: true });
    },
    throw(err?: unknown): Promise<IteratorResult<T>> {
      finishDone();
      queue.length = 0;
      head = 0;
      return Promise.reject(err);
    },
  };
  return iterator;
}

export interface InternalClientSession extends ClientSession {
  readonly clientId: string;
  readonly transportName: string;
  onClose(listener: CloseListener): () => void;
  notifyOperationAborted(): void;
}

export function createClientSession(params: {
  conn: Connection<Response, unknown>;
  canonicalClientId: string;
  deviceId: string;
  port: ClientTarget;
  transportName: string;
  debug: (formatter: string, ...args: unknown[]) => void;
}): InternalClientSession {
  const { conn, canonicalClientId, deviceId, port, transportName, debug } = params;
  const listeners = new Set<(message: Response) => void>();
  const closeState = createCloseState();
  let pendingWrites = 0;
  let abortedWhileWriting = false;
  let sinkBroken = false;
  let writeChain: Promise<void> = Promise.resolve();
  let disposePromise: Promise<void> | undefined;
  const reader = conn.readable.getReader();

  const disposeConn = (flushPendingWrites: boolean): Promise<void> => {
    disposePromise ??= (async () => {
      debug(`connect ${deviceId}:${port} close connection`);
      if (flushPendingWrites) {
        await writeChain.catch(() => {});
      }
      await conn[Symbol.asyncDispose]();
    })();
    void disposePromise.catch(() => {});
    return disposePromise;
  };

  const finishSession = (err?: unknown, isError = false) => {
    if (!closeState.finish(err, isError)) return;
    listeners.clear();
  };

  const notifyOperationAborted = () => {
    if (pendingWrites > 0) {
      abortedWhileWriting = true;
    }
  };

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          finishSession();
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
      if (!closeState.ended()) sinkBroken = true;
      finishSession(err, true);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if already released.
      }
    }
  })();

  const send = (envelope: unknown): void => {
    if (closeState.ended()) {
      if (closeState.hasError()) throw closeState.error();
      throw new Error(`ClientSession for clientId: ${canonicalClientId} is already closed.`);
    }
    const transformed = injectPortClientId(envelope, port);
    pendingWrites += 1;
    writeChain = writeChain.then(async () => {
      try {
        if (sinkBroken) return;
        const writer = conn.writable.getWriter();
        try {
          debug(`connect ${deviceId}:${port} input stream send %o`, JSON.stringify(transformed));
          await writer.write(transformed);
        } finally {
          writer.releaseLock();
        }
      } finally {
        pendingWrites -= 1;
      }
    });
    void writeChain.catch((err) => {
      debug(`connect ${deviceId}:${port} input stream err %O`, err);
      sinkBroken = true;
      finishSession(err, true);
      void reader.cancel(err).catch(() => {});
    });
  };

  const sendCustomized = (type: string, message: unknown, sessionId = -1, id?: number): void => {
    send({
      event: "Customized",
      data: {
        type,
        ...(id === undefined ? {} : { id }),
        data: { client_id: -1, session_id: sessionId, message },
        sender: -1,
      },
      from: -1,
    });
  };

  const onMessage = (
    listener: (message: Response) => void,
    listenerOptions?: { signal?: AbortSignal | undefined },
  ): () => void => {
    if (closeState.ended() || listenerOptions?.signal?.aborted) return () => {};
    listeners.add(listener);
    let abortSub: Disposable | undefined;
    const unsubscribe = () => {
      listeners.delete(listener);
      abortSub?.[Symbol.dispose]();
      abortSub = undefined;
    };
    if (listenerOptions?.signal) {
      abortSub = addAbortListener(listenerOptions.signal, unsubscribe);
    }
    return unsubscribe;
  };

  const eofMessage = (desc: string) =>
    `Transport ${transportName} ended cleanly (EOF) while waiting for a response to ${desc} on clientId: ${canonicalClientId}.`;

  function waitForMessage<T extends Response>(
    predicate: (message: Response) => message is T,
    waitOptions?: ClientWaitForMessageOptions,
  ): Promise<T>;
  function waitForMessage<T = Response>(
    predicate?: (message: Response) => boolean,
    waitOptions?: ClientWaitForMessageOptions,
  ): Promise<T>;
  function waitForMessage<T = Response>(
    predicate: (message: Response) => boolean = () => true,
    waitOptions: ClientWaitForMessageOptions = {},
  ): Promise<T> {
    return waitOnce<T>({
      closeState,
      eofMessage: eofMessage(waitOptions.description ?? "request"),
      signal: waitOptions.signal,
      timeoutMs: waitOptions.timeoutMs,
      onAborted: notifyOperationAborted,
      subscribe: (resolve, reject) =>
        onMessage((msg) => {
          try {
            if (predicate(msg)) resolve(msg as unknown as T);
          } catch (err) {
            reject(err);
          }
        }),
    });
  }

  const onCustomized = <T = unknown>(
    type: string,
    listener: (message: T, envelope: CustomizedEventEnvelope<T>) => void,
    customizedOptions?: { sessionId?: number | undefined; signal?: AbortSignal | undefined },
  ): () => void =>
    onMessage(
      (raw) => {
        try {
          const detail = extractCustomizedEnvelopeDetail<T>(raw, type, undefined, customizedOptions?.sessionId);
          if (detail) listener(detail.message, detail);
        } catch (err) {
          sinkBroken = true;
          finishSession(err, true);
          void reader.cancel(err).catch(() => {});
          void disposeConn(false);
        }
      },
      customizedOptions?.signal === undefined ? undefined : { signal: customizedOptions.signal },
    );

  const waitForCustomized = <T = unknown>(
    type: string,
    waitOptions: ClientWaitForCustomizedOptions<T> = {},
  ): Promise<T> =>
    waitOnce<T>({
      closeState,
      eofMessage: eofMessage(waitOptions.description ?? `Customized ${type}`),
      signal: waitOptions.signal,
      timeoutMs: waitOptions.timeoutMs,
      onAborted: notifyOperationAborted,
      subscribe: (resolve, reject) =>
        onMessage((raw) => {
          try {
            const detail = extractCustomizedEnvelopeDetail<T>(raw, type, waitOptions.id, waitOptions.sessionId);
            if (!detail) return;
            if (waitOptions.filter && !waitOptions.filter(detail.message, detail)) return;
            resolve(detail.message);
          } catch (err) {
            reject(err);
          }
        }),
    });

  const getGlobalSwitch = async (key: GlobalKeys, callOptions: ClientCallOptions = {}): Promise<boolean> => {
    const id = nextRequestId();
    const responsePromise = waitForMessage(createCorrelatedFilter(isGetGlobalSwitchResponse, id), {
      description: "Customized GetGlobalSwitch",
      signal: callOptions.signal,
      timeoutMs: callOptions.timeoutMs,
    });
    void responsePromise.catch(() => {});
    sendCustomized("GetGlobalSwitch", { global_key: key }, -1, id);
    const [{ data: { data: { message } } }] = await Promise.all([responsePromise, writeChain]);
    if (typeof message === "object") {
      return message?.global_value === "true" || message?.global_value === true;
    }
    return message === "true" || message === true;
  };

  const setGlobalSwitch = async (
    key: GlobalKeys,
    value: boolean,
    callOptions: ClientCallOptions = {},
  ): Promise<void> => {
    const id = nextRequestId();
    const responsePromise = waitForMessage(createCorrelatedFilter(isSetGlobalSwitchResponse, id), {
      description: "Customized SetGlobalSwitch",
      signal: callOptions.signal,
      timeoutMs: callOptions.timeoutMs,
    });
    void responsePromise.catch(() => {});
    sendCustomized("SetGlobalSwitch", { global_key: key, global_value: value }, -1, id);
    await Promise.all([responsePromise, writeChain]);
  };

  const callApp = async <Output = unknown, Params = never>(
    method: string,
    params?: Params,
    callOptions: ClientCallOptions = {},
  ): Promise<Output> => {
    const id = nextRequestId();
    const responsePromise = waitForCustomized<AppResponseMessage>("App", {
      id,
      description: "Customized App",
      signal: callOptions.signal,
      timeoutMs: callOptions.timeoutMs,
    });
    void responsePromise.catch(() => {});
    sendCustomized(
      "App",
      {
        id,
        method,
        params: /** App message requires params to be an object */ { ...params },
      },
      -1,
    );
    const [message] = await Promise.all([responsePromise, writeChain]);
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
  };

  const close = async (): Promise<void> => {
    const hadError = closeState.hasError();
    const priorError = closeState.error();
    const shouldFlush = !sinkBroken && !abortedWhileWriting;
    if (!shouldFlush) sinkBroken = true;
    const disposeReason = new Error("ClientSession closed");
    finishSession(disposeReason, true);
    await reader.cancel(hadError ? priorError : disposeReason).catch(() => {});
    try {
      await disposeConn(shouldFlush);
    } catch (err) {
      if (!hadError) throw err;
      debug("connection cleanup suppressed after request failure %O", err);
    }
  };

  const internalSession: InternalClientSession = {
    closed: closeState.closed,
    get writesSettled() {
      return writeChain;
    },
    clientId: canonicalClientId,
    transportName,
    onClose: closeState.onClose,
    notifyOperationAborted,
    send,
    sendCustomized,
    getGlobalSwitch,
    setGlobalSwitch,
    callApp,
    openCDPSession(sessionId: number, cdpOptions: CDPSessionOptions = {}): CDPSession {
      cdpOptions.signal?.throwIfAborted();
      return createCDPSession(internalSession, canonicalClientId, sessionId, false);
    },
    waitForMessage,
    waitForCustomized,
    messages: (streamOptions) =>
      createManagedEventStream<Response>({
        onClose: closeState.onClose,
        streamOptions,
        subscribe: (push) => onMessage(push),
      }),
    customized: <T = unknown>(type: string, streamOptions?: ClientCustomizedStreamOptions) =>
      createManagedEventStream<CustomizedEventEnvelope<T>>({
        onClose: closeState.onClose,
        streamOptions,
        subscribe: (push) =>
          onCustomized<T>(
            type,
            (_message, envelope) => push(envelope),
            streamOptions?.sessionId === undefined ? undefined : { sessionId: streamOptions.sessionId },
          ),
      }),
    onMessage,
    onCustomized,
    close,
    async [Symbol.asyncDispose]() {
      await close();
    },
  };
  return internalSession;
}

export async function listGlobalSwitches(
  connector: { openClientSession(clientId: string, options?: ClientSessionOptions): Promise<ClientSession> },
  clientId: string,
  options: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined; failFast?: boolean | undefined } = {},
): Promise<GlobalSwitchEntry[]> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const switches: GlobalSwitchEntry[] = [];
  let session: ClientSession | undefined;
  try {
    for (const key of GLOBAL_SWITCH_KEYS) {
      options.signal?.throwIfAborted();
      try {
        session ??= await connector.openClientSession(clientId, {
          signal: options.signal,
          connectTimeoutMs: timeoutMs,
          skipDefaultSwitches: true,
        });
        const value = await session.getGlobalSwitch(key, { signal: options.signal, timeoutMs });
        switches.push({ key, value });
      } catch (error) {
        if (session) {
          await session.close().catch(() => {});
          session = undefined;
        }
        options.signal?.throwIfAborted();
        if (options.failFast) throw error;
        switches.push({ key, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return switches;
  } finally {
    await session?.close().catch(() => {});
  }
}

export function createCDPSession(
  clientSession: InternalClientSession,
  clientId: string,
  sessionId: number,
  ownClientSession = true,
): CDPSession {
  interface PendingRequest {
    method: string;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
    abortSub?: Disposable;
  }

  const pending = new Map<number, PendingRequest>();
  const methodListeners = new Map<string, Set<(params: unknown, event: CDPEventMessage) => void>>();
  const anyListeners = new Set<(message: CDPSessionMessage) => void>();
  const closeState = createCloseState();
  let offClientClose = () => {};

  const finishCdp = (err?: unknown, hasError = false) => {
    if (!closeState.finish(err, hasError)) return;
    offRaw();
    offClientClose();
    for (const req of pending.values()) {
      req.abortSub?.[Symbol.dispose]();
      req.reject(
        hasError
          ? err
          : new Error(
            `Transport ${clientSession.transportName} ended cleanly (EOF) while waiting for a response to method ${req.method} on clientId: ${clientSession.clientId}.`,
          ),
      );
    }
    pending.clear();
    methodListeners.clear();
    anyListeners.clear();
  };

  const offRaw = clientSession.onMessage((raw) => {
    if (closeState.ended()) return;
    if (sessionId >= 0 && isListSessionResponse(raw)) {
      const sessions = raw.data.data;
      if (Array.isArray(sessions) && !sessions.some(s => s?.session_id === sessionId)) {
        finishCdp();
        if (ownClientSession) void clientSession.close().catch(() => {});
        return;
      }
    }

    let message: CDPSessionMessage | undefined;
    try {
      message = extractCustomizedEnvelopeDetail<CDPSessionMessage>(raw, "CDP", undefined, sessionId)?.message;
    } catch (err) {
      finishCdp(err, true);
      if (ownClientSession) void clientSession.close().catch(() => {});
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
        req.abortSub?.[Symbol.dispose]();
        if (message.error !== undefined) {
          req.reject(new Error(`CDP request error: ${message.error.message}`, { cause: message }));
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

  offClientClose = clientSession.onClose((err, isError) => {
    finishCdp(err, isError ?? false);
  });

  const on = <Params = unknown>(
    method: string,
    listener: (params: Params, event: CDPEventMessage<Params>) => void,
    listenerOptions?: { signal?: AbortSignal | undefined },
  ): () => void => {
    if (closeState.ended() || listenerOptions?.signal?.aborted) return () => {};
    let set = methodListeners.get(method);
    if (!set) {
      set = new Set();
      methodListeners.set(method, set);
    }
    const wrapped = listener as (params: unknown, event: CDPEventMessage) => void;
    set.add(wrapped);
    let abortSub: Disposable | undefined;
    const unsubscribe = () => {
      set?.delete(wrapped);
      if (set?.size === 0) methodListeners.delete(method);
      abortSub?.[Symbol.dispose]();
      abortSub = undefined;
    };
    if (listenerOptions?.signal) {
      abortSub = addAbortListener(listenerOptions.signal, unsubscribe);
    }
    return unsubscribe;
  };

  const onAny = (
    listener: (message: CDPSessionMessage) => void,
    listenerOptions?: { signal?: AbortSignal | undefined },
  ): () => void => {
    if (closeState.ended() || listenerOptions?.signal?.aborted) return () => {};
    anyListeners.add(listener);
    let abortSub: Disposable | undefined;
    const unsubscribe = () => {
      anyListeners.delete(listener);
      abortSub?.[Symbol.dispose]();
      abortSub = undefined;
    };
    if (listenerOptions?.signal) {
      abortSub = addAbortListener(listenerOptions.signal, unsubscribe);
    }
    return unsubscribe;
  };

  function events<Params = unknown>(
    method: string,
    streamOptions?: CDPSessionStreamOptions,
  ): ManagedEventStream<CDPEventMessage<Params>>;
  function events(streamOptions?: CDPSessionStreamOptions): ManagedEventStream<CDPSessionMessage>;
  function events<Params = unknown>(
    methodOrOptions?: string | CDPSessionStreamOptions,
    maybeOptions?: CDPSessionStreamOptions,
  ): ManagedEventStream<CDPEventMessage<Params>> | ManagedEventStream<CDPSessionMessage> {
    if (typeof methodOrOptions === "string") {
      return createManagedEventStream<CDPEventMessage<Params>>({
        onClose: closeState.onClose,
        streamOptions: maybeOptions,
        subscribe: (push) => on<Params>(methodOrOptions, (_params, event) => push(event)),
      });
    }
    return createManagedEventStream<CDPSessionMessage>({
      onClose: closeState.onClose,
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
    if (signal?.aborted) {
      clientSession.notifyOperationAborted();
      signal.throwIfAborted();
    }
    if (closeState.ended()) {
      if (closeState.hasError()) throw closeState.error();
      throw new Error(`CDPSession for clientId: ${clientId} sessionId: ${sessionId} is already closed.`);
    }
    return isMainThread;
  };

  const close = async (): Promise<void> => {
    finishCdp(new Error("CDPSession closed"), true);
    if (ownClientSession) await clientSession.close();
    else await clientSession.writesSettled;
  };

  return {
    closed: closeState.closed,
    send<Params = never>(method: string, params?: Params, sendOptions: CDPSendOptions = {}): void {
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
      const callSignal = combineSignalWithTimeout(sendOptions.signal, sendOptions.timeoutMs);
      const isMainThread = validateSend(method, { isMainThread: sendOptions.isMainThread, signal: callSignal });
      const id = nextRequestId();
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      const entry: PendingRequest = { method, resolve, reject };
      if (callSignal) {
        entry.abortSub = addAbortListener(callSignal, () => {
          if (!pending.delete(id)) return;
          entry.abortSub?.[Symbol.dispose]();
          clientSession.notifyOperationAborted();
          reject(callSignal.reason ?? new DOMException("The operation was aborted", "AbortError"));
        });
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
          entry.abortSub?.[Symbol.dispose]();
        }
        reject(err);
      }

      const rawResult = await promise;
      await clientSession.writesSettled;
      return decompressCDPResult(method, rawResult as Output);
    },
    waitForEvent<Params = unknown>(method: string, waitOptions: CDPWaitForEventOptions<Params> = {}): Promise<Params> {
      return waitOnce<Params>({
        closeState,
        eofMessage:
          `Transport ${clientSession.transportName} ended cleanly (EOF) while waiting for event ${method} on clientId: ${clientSession.clientId}.`,
        signal: waitOptions.signal,
        timeoutMs: waitOptions.timeoutMs,
        onAborted: clientSession.notifyOperationAborted,
        subscribe: (resolve, reject) =>
          on<Params>(method, (params, event) => {
            try {
              if (!waitOptions.filter || waitOptions.filter(params, event)) resolve(params);
            } catch (err) {
              reject(err);
            }
          }),
      });
    },
    events,
    on,
    onAny,
    close,
    async [Symbol.asyncDispose]() {
      await close();
    },
  };
}
