// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Effect, Option, Predicate, Result, Schema, type Scope, Stream } from "effect";
import { decompressCDPResult } from "../streams/cdp.ts";
import {
  type ConnectionError,
  makeCustomizedEnvelope,
  makeRequestIdAllocator,
  ProtocolConnection,
} from "./connection.ts";

const MAIN_THREAD_DOMAINS = ["Debugger", "Runtime", "HeapProfiler", "Profiler"] as const;

const ProtocolClientId = Schema.Union([Schema.String, Schema.Int]);
const CdpEnvelope = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("CDP"),
    data: Schema.Struct({
      session_id: Schema.optionalKey(Schema.Unknown),
      message: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
    }),
  }),
});
const SessionListBroadcast = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("SessionList"),
    data: Schema.Array(
      Schema.Struct({
        session_id: Schema.Int,
      }),
    ),
  }),
});
const CdpResponseProbe = Schema.Struct({
  id: Schema.Int,
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
const CdpEventProbe = Schema.Struct({
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
  id: Schema.optionalKey(Schema.Unknown),
});
const CdpRemoteErrorMessage = Schema.Struct({
  id: Schema.Int,
  error: Schema.Struct({
    code: Schema.Int,
    message: Schema.String,
    data: Schema.optionalKey(Schema.Unknown),
  }),
});
const CdpResultMessage = Schema.Struct({
  id: Schema.Int,
  result: Schema.Unknown,
});
const CdpResponseMessage = Schema.Union([CdpResultMessage, CdpRemoteErrorMessage], { mode: "oneOf" });

const decodeEnvelope = Schema.decodeUnknownOption(CdpEnvelope);
const decodeSessionListBroadcast = Schema.decodeUnknownOption(SessionListBroadcast);
const decodeProbeFromString = Schema.decodeUnknownOption(Schema.fromJsonString(CdpResponseProbe));
const decodeProbeFromObject = Schema.decodeUnknownOption(CdpResponseProbe);
const decodeResponse = Schema.decodeUnknownEffect(CdpResponseMessage);
const decodeEventFromString = Schema.decodeUnknownOption(Schema.fromJsonString(CdpEventProbe));
const decodeEventFromObject = Schema.decodeUnknownOption(CdpEventProbe);

function decodeProbe(message: unknown): Option.Option<typeof CdpResponseProbe.Type> {
  if (typeof message === "string") {
    return decodeProbeFromString(message);
  }
  if (Predicate.isObject(message)) {
    return decodeProbeFromObject(message);
  }
  return Option.none();
}

function decodeEvent(message: unknown): Option.Option<typeof CdpEventProbe.Type> {
  if (typeof message === "string") {
    return decodeEventFromString(message);
  }
  if (Predicate.isObject(message)) {
    return decodeEventFromObject(message);
  }
  return Option.none();
}

function isSessionRemovedFromSessionList(message: unknown, sessionId: number): boolean {
  if (sessionId < 0) {
    return false;
  }
  const parsed = decodeSessionListBroadcast(message);
  if (Option.isNone(parsed)) {
    return false;
  }
  return !parsed.value.data.data.some(entry => entry.session_id === sessionId);
}

const nextRequestId = makeRequestIdAllocator();

export type CdpThread = "page" | "main";

export interface CdpRequestOptions {
  readonly params?: unknown;
  readonly thread?: CdpThread;
}

export interface CdpSubscribeOptions<A = unknown, R = never> {
  readonly sessionId?: number;
  readonly schema?: Schema.ConstraintDecoder<A, R>;
}

export class CdpError extends Schema.TaggedError<CdpError, { readonly brand: unique symbol }>()("CdpError", {
  reason: Schema.Literals([
    "UnsupportedMainThreadMethod",
    "MalformedResponse",
    "InvalidResult",
    "RemoteError",
    "SessionClosed",
  ]),
  method: Schema.String,
  requestId: Schema.Int,
  protocolClientId: ProtocolClientId,
  sessionId: Schema.Int,
  thread: Schema.Literals(["page", "main"]),
  message: Schema.String,
  remoteCode: Schema.optionalKey(Schema.Int),
  remoteMessage: Schema.optionalKey(Schema.String),
  remoteData: Schema.optionalKey(Schema.Unknown),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class CdpEventError
  extends Schema.TaggedError<CdpEventError, { readonly brand: unique symbol }>()("CdpEventError", {
    method: Schema.String,
    protocolClientId: ProtocolClientId,
    message: Schema.String,
    cause: Schema.Defect(),
  })
{}

export interface CdpRequest {
  <A, R>(
    sessionId: number,
    method: string,
    options: CdpRequestOptions & { readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<A, CdpError | ConnectionError, R | ProtocolConnection>;
  (
    sessionId: number,
    method: string,
    options?: CdpRequestOptions,
  ): Effect.Effect<unknown, CdpError | ConnectionError, ProtocolConnection>;
}

export interface CdpSubscribe {
  <A, R>(
    method: string,
    schema: Schema.ConstraintDecoder<A, R>,
  ): Effect.Effect<
    Stream.Stream<A, CdpError | CdpEventError | ConnectionError, R>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  >;
  <A, R>(
    method: string,
    options: { readonly sessionId?: number; readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<
    Stream.Stream<A, CdpError | CdpEventError | ConnectionError, R>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  >;
  (
    method: string,
    options?: { readonly sessionId?: number },
  ): Effect.Effect<
    Stream.Stream<unknown, CdpError | ConnectionError>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  >;
}

export interface CdpSubscribeForSession {
  <A, R>(
    sessionId: number,
    method: string,
    schema: Schema.ConstraintDecoder<A, R>,
  ): Effect.Effect<
    Stream.Stream<A, CdpError | CdpEventError | ConnectionError, R>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  >;
  (
    sessionId: number,
    method: string,
  ): Effect.Effect<
    Stream.Stream<unknown, CdpError | ConnectionError>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  >;
}

type RuntimeRequestOptions<A, R> = CdpRequestOptions & {
  readonly schema?: Schema.ConstraintDecoder<A, R>;
};

interface RequestContext {
  readonly protocolClientId: string | number;
  readonly sessionId: number;
  readonly method: string;
  readonly requestId: number;
  readonly thread: CdpThread;
}

type SelectedCdpOutcome =
  | { readonly kind: "response"; readonly value: typeof CdpResponseProbe.Type }
  | { readonly kind: "sessionClosed" };

const requestImpl = Effect.fn("Cdp.request")(
  function*<A, R>(
    sessionId: number,
    method: string,
    options: RuntimeRequestOptions<A, R> = {},
  ): Effect.fn.Return<unknown, CdpError | ConnectionError, R | ProtocolConnection> {
    const target = yield* ProtocolConnection;
    const thread = options.thread ?? "page";
    const requestId = yield* nextRequestId(target.request);
    const context: RequestContext = {
      protocolClientId: target.protocolClientId,
      sessionId,
      method,
      requestId,
      thread,
    };
    yield* validateThread(context);

    const outcome = yield* target.request(
      makeRequest(context, options.params),
      selectResponseOrSessionClosed(sessionId, requestId),
      {
        correlationKey: `CDP:${requestId}`,
        ...(sessionId >= 0
          ? { broadcastMatch: message => isSessionRemovedFromSessionList(message, sessionId) }
          : {}),
      },
    );
    if (outcome.kind === "sessionClosed") {
      return yield* CdpError.make({
        ...context,
        reason: "SessionClosed",
        message: `CDP session ${sessionId} closed while waiting for response to ${method} (#${requestId})`,
      });
    }

    const response = yield* decodeResponse(outcome.value).pipe(
      Effect.mapError(cause =>
        CdpError.make({
          ...context,
          reason: "MalformedResponse",
          message: `CDP request ${method} (#${requestId}) received a malformed response`,
          cause,
        })
      ),
    );

    if ("error" in response) {
      return yield* CdpError.make({
        ...context,
        reason: "RemoteError",
        message: `CDP request ${method} (#${requestId}) error [${response.error.code}]: ${response.error.message}`,
        remoteCode: response.error.code,
        remoteMessage: response.error.message,
        ...("data" in response.error ? { remoteData: response.error.data } : {}),
      });
    }

    const inflatedResult = yield* Effect.tryPromise({
      try: () => decompressCDPResult(method, response.result),
      catch: cause =>
        CdpError.make({
          ...context,
          reason: "MalformedResponse",
          message: `CDP request ${method} (#${requestId}) failed to decompress response`,
          cause,
        }),
    });

    const result = options.schema === undefined
      ? inflatedResult
      : yield* Schema.decodeUnknownEffect(options.schema)(inflatedResult).pipe(
        Effect.mapError(cause =>
          CdpError.make({
            ...context,
            reason: "InvalidResult",
            message: `CDP request ${method} (#${requestId}) returned an invalid result: ${cause.message}`,
            cause,
          })
        ),
      );

    return result;
  },
);

/** Sends a CDP request through the locally provided protocol connection. */
export const request = requestImpl as CdpRequest;

/**
 * Sends a CDP command and completes after the local connection accepts the write.
 *
 * This does not observe a remote CDP result or error. Use `request` when the
 * remote outcome is needed.
 */
export const send = Effect.fn("Cdp.send")(
  function*(
    sessionId: number,
    method: string,
    options: CdpRequestOptions = {},
  ): Effect.fn.Return<void, CdpError | ConnectionError, ProtocolConnection> {
    const target = yield* ProtocolConnection;
    const thread = options.thread ?? "page";
    const requestId = yield* nextRequestId(target.request);
    const context: RequestContext = {
      protocolClientId: target.protocolClientId,
      sessionId,
      method,
      requestId,
      thread,
    };
    yield* validateThread(context);
    yield* target.send(makeRequest(context, options.params));
  },
);

function isSubscribeOptions<A, R>(
  value: Schema.ConstraintDecoder<A, R> | CdpSubscribeOptions<A, R> | undefined,
): value is CdpSubscribeOptions<A, R> {
  return value !== undefined && typeof value === "object" && !Schema.isSchema(value);
}

const subscribeImpl = Effect.fn("Cdp.subscribe")(
  function*<A, R>(
    method: string,
    schemaOrOptions?: Schema.ConstraintDecoder<A, R> | CdpSubscribeOptions<A, R>,
  ): Effect.fn.Return<
    Stream.Stream<unknown, CdpError | CdpEventError | ConnectionError, R>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  > {
    const sessionId = isSubscribeOptions(schemaOrOptions) ? schemaOrOptions.sessionId : undefined;
    const schema = isSubscribeOptions(schemaOrOptions) ? schemaOrOptions.schema : schemaOrOptions;

    const target = yield* ProtocolConnection;
    const messages = yield* target.subscribe;

    const checkedMessages: Stream.Stream<unknown, CdpError | ConnectionError> = sessionId !== undefined
        && sessionId >= 0
      ? messages.pipe(
        Stream.mapEffect(message =>
          isSessionRemovedFromSessionList(message, sessionId)
            ? Effect.fail(
              CdpError.make({
                reason: "SessionClosed",
                method,
                requestId: 0,
                protocolClientId: target.protocolClientId,
                sessionId,
                thread: "page",
                message: `CDP session ${sessionId} closed while subscribed to ${method}`,
              }),
            )
            : Effect.succeed(message)
        ),
      )
      : messages;

    const params = checkedMessages.pipe(
      Stream.filterMap(message => {
        const decoded = decodeEventParams(message, method, sessionId);
        return Option.isSome(decoded) ? Result.succeed(decoded.value) : Result.failVoid;
      }),
    );

    if (schema === undefined) {
      return params;
    }

    return params.pipe(
      Stream.mapEffect(value =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(cause =>
            CdpEventError.make({
              method,
              protocolClientId: target.protocolClientId,
              message: `CDP event ${method} received invalid params: ${cause.message}`,
              cause,
            })
          ),
        )
      ),
    );
  },
);

/** Subscribes to one CDP event method on the locally provided connection. */
export const subscribe = subscribeImpl as CdpSubscribe;

const subscribeForSessionImpl = Effect.fn("Cdp.subscribeForSession")(
  function*<A, R>(
    sessionId: number,
    method: string,
    schema?: Schema.ConstraintDecoder<A, R>,
  ): Effect.fn.Return<
    Stream.Stream<unknown, CdpError | CdpEventError | ConnectionError, R>,
    ConnectionError,
    ProtocolConnection | Scope.Scope
  > {
    return yield* subscribeImpl(
      method,
      schema === undefined ? { sessionId } : { sessionId, schema },
    );
  },
);

/** Subscribes to one CDP event method isolated to a specific LynxView session id. */
export const subscribeForSession = subscribeForSessionImpl as CdpSubscribeForSession;

function makeRequest(
  context: RequestContext,
  params: unknown,
): unknown {
  return makeCustomizedEnvelope(context.protocolClientId, "CDP", {
    client_id: context.protocolClientId,
    session_id: context.sessionId,
    message: {
      id: context.requestId,
      method: context.method,
      ...(params === undefined ? {} : { params }),
      ...(context.thread === "main" ? { sessionId: "Main" } : {}),
    },
  });
}

function matchesSession(envelopeSessionId: unknown, targetSessionId: number | undefined): boolean {
  if (targetSessionId === undefined || targetSessionId < 0) {
    return true;
  }
  if (
    typeof envelopeSessionId === "number"
    && envelopeSessionId >= 0
    && envelopeSessionId !== targetSessionId
  ) {
    return false;
  }
  return true;
}

function selectResponseOrSessionClosed(sessionId: number, requestId: number) {
  return (message: unknown): Option.Option<SelectedCdpOutcome> => {
    if (isSessionRemovedFromSessionList(message, sessionId)) {
      return Option.some({ kind: "sessionClosed" });
    }
    const envelope = decodeEnvelope(message);
    if (Option.isNone(envelope)) {
      return Option.none();
    }
    if (!matchesSession(envelope.value.data.data.session_id, sessionId)) {
      return Option.none();
    }

    const response = decodeProbe(envelope.value.data.data.message);
    // A malformed nested message has no trustworthy id, so it cannot be
    // attributed to one of several concurrent requests.
    return Option.isSome(response) && response.value.id === requestId
      ? Option.some({ kind: "response", value: response.value })
      : Option.none();
  };
}

function decodeEventParams(
  message: unknown,
  method: string,
  sessionId: number | undefined,
): Option.Option<unknown> {
  const envelope = decodeEnvelope(message);
  if (Option.isNone(envelope)) {
    return Option.none();
  }
  if (!matchesSession(envelope.value.data.data.session_id, sessionId)) {
    return Option.none();
  }

  const event = decodeEvent(envelope.value.data.data.message);
  if (Option.isNone(event) || event.value.method !== method || Object.hasOwn(event.value, "id")) {
    return Option.none();
  }
  return Option.some(event.value.params);
}

function supportsMainThread(method: string): boolean {
  return MAIN_THREAD_DOMAINS.some(domain => method.startsWith(`${domain}.`));
}

function validateThread(context: RequestContext): Effect.Effect<void, CdpError> {
  if (context.thread !== "main" || supportsMainThread(context.method)) {
    return Effect.void;
  }
  return Effect.fail(
    CdpError.make({
      ...context,
      reason: "UnsupportedMainThreadMethod",
      message: `CDP method ${context.method} is not supported on the main thread`,
    }),
  );
}
