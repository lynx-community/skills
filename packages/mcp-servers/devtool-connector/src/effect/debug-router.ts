// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Effect, Option, Predicate, Schema, Semaphore } from "effect";
import {
  type ConnectionError,
  makeCustomizedEnvelope,
  makeRequestIdAllocator,
  ProtocolConnection,
  resolveConnectionLockKey,
  type ResponseSelector,
} from "./connection.ts";

const ProtocolClientId = Schema.Union([Schema.String, Schema.Int]);
const HeadlessSession = Schema.Struct({
  pid: Schema.optionalKey(Schema.Int),
  logFile: Schema.String,
});
const WireSession = Schema.Struct({
  session_id: Schema.Int,
  type: Schema.String,
  url: Schema.String,
  headless: Schema.optionalKey(HeadlessSession),
});
const RegisterResponse = Schema.Struct({
  event: Schema.Literal("Register"),
  data: Schema.Struct({
    id: ProtocolClientId,
    info: Schema.StructWithRest(
      Schema.Struct({ debugRouterId: Schema.String }),
      [Schema.Record(Schema.String, Schema.String)],
    ),
  }),
});
const SessionListResponse = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("SessionList"),
    id: Schema.optionalKey(Schema.Int),
    data: Schema.Array(WireSession),
  }),
});
const SwitchValue = Schema.Union([
  Schema.Boolean,
  Schema.Literals(["true", "false", "null"]),
]);
const GetGlobalSwitchResponse = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("GetGlobalSwitch"),
    id: Schema.optionalKey(Schema.Int),
    data: Schema.Struct({
      client_id: ProtocolClientId,
      session_id: Schema.Int,
      message: Schema.Union([
        SwitchValue,
        Schema.Struct({ global_value: SwitchValue }),
      ]),
    }),
  }),
});
const SetGlobalSwitchResponse = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("SetGlobalSwitch"),
    id: Schema.optionalKey(Schema.Int),
    data: Schema.Struct({
      client_id: ProtocolClientId,
      session_id: Schema.Int,
      message: Schema.String,
    }),
  }),
});

const decodeRegister = Schema.decodeUnknownEffect(RegisterResponse);
const decodeSessionList = Schema.decodeUnknownEffect(SessionListResponse);
const decodeSessionListOption = Schema.decodeUnknownOption(SessionListResponse);
const decodeGetGlobalSwitch = Schema.decodeUnknownEffect(GetGlobalSwitchResponse);
const decodeSetGlobalSwitch = Schema.decodeUnknownEffect(SetGlobalSwitchResponse);
const nextRequestId = makeRequestIdAllocator();
const identifyLocks = new WeakMap<object, Semaphore.Semaphore>();
const sessionListLocks = new WeakMap<object, Semaphore.Semaphore>();
const globalSwitchLocks = new WeakMap<object, Semaphore.Semaphore>();

export const AppInfo: typeof RegisterResponse.fields.data.fields.info = RegisterResponse.fields.data.fields.info;
export type AppInfo = typeof AppInfo.Type;

export const Session = Schema.Struct({
  sessionId: Schema.Int,
  type: Schema.String,
  url: Schema.String,
  headless: Schema.optionalKey(HeadlessSession),
});
export type Session = typeof Session.Type;

/** Existing protocol keys; support still depends on the target runtime. */
export const GlobalSwitchKey = Schema.Literals([
  "enable_devtool",
  "enable_logbox",
  "enable_debug_mode",
  "enable_dom_tree",
  "enable_quickjs_debug",
  "enable_quickjs_cache",
  "enable_v8",
  "enable_cdp_domain_dom",
  "enable_cdp_domain_css",
  "enable_cdp_domain_page",
  "enable_long_press_menu",
  "enable_highlight_touch",
  "enable_preview_screen_shot",
  "enable_pixel_copy",
  "enable_fsp_screenshot",
]);
export type GlobalSwitchKey = typeof GlobalSwitchKey.Type;

export const DebugRouterOperation = Schema.Literals([
  "identify",
  "listSessions",
  "openCard",
  "openPage",
  "getGlobalSwitch",
  "setGlobalSwitch",
]);
export type DebugRouterOperation = typeof DebugRouterOperation.Type;

export class DebugRouterError
  extends Schema.TaggedError<DebugRouterError, { readonly brand: unique symbol }>()("DebugRouterError", {
    reason: Schema.Literals(["MalformedResponse", "RemoteError", "UnsupportedSwitch"]),
    operation: DebugRouterOperation,
    protocolClientId: ProtocolClientId,
    requestId: Schema.optionalKey(Schema.Int),
    message: Schema.String,
    cause: Schema.Defect(),
  })
{}

interface OperationContext {
  readonly operation: DebugRouterOperation;
  readonly protocolClientId: string | number;
  readonly requestId?: number;
}

/**
 * Identifies the DebugRouter endpoint on the current connection.
 * Initialize/Register has no request id, so only one identify may be in flight.
 */
export const identify = Effect.fn("DebugRouter.identify")(
  function*(): Effect.fn.Return<AppInfo, DebugRouterError | ConnectionError, ProtocolConnection> {
    const target = yield* ProtocolConnection;
    const context: OperationContext = {
      operation: "identify",
      protocolClientId: target.protocolClientId,
    };
    const lock = yield* requestLock(identifyLocks, target.request);
    const response = yield* lock.withPermit(
      target.request(
        { event: "Initialize", data: target.protocolClientId },
        selectEvent("Register"),
        uncorrelatedRequest("identify"),
      ).pipe(decodeOrFail(decodeRegister, context)),
    );
    return response.data.info;
  },
);

/**
 * Lists the currently registered sessions on the DebugRouter endpoint.
 * SessionList operations are serialized because legacy responses have no id.
 */
export const listSessions = Effect.fn("DebugRouter.listSessions")(
  function*(): Effect.fn.Return<
    ReadonlyArray<Session>,
    DebugRouterError | ConnectionError,
    ProtocolConnection
  > {
    const target = yield* ProtocolConnection;
    const requestId = yield* nextRequestId(target.request);
    const context: OperationContext = {
      operation: "listSessions",
      protocolClientId: target.protocolClientId,
      requestId,
    };
    const lock = yield* sessionListLock(target.request);
    const response = yield* lock.withPermit(
      target.request(
        makeCustomizedEnvelope(
          target.protocolClientId,
          "ListSession",
          { client_id: target.protocolClientId },
          { id: requestId },
        ),
        selectCustomized("SessionList", requestId),
        uncorrelatedRequest("listSessions"),
      ).pipe(decodeOrFail(decodeSessionList, context)),
    );
    return response.data.data.map(toSession);
  },
);

/**
 * Sends a single `OpenCard` message and waits for the first non-empty `SessionList` broadcast.
 *
 * This low-level primitive does not modify global DebugRouter switches; callers that
 * need `enable_devtool` and `enable_quickjs_debug` enabled first (matching `Connector.openPage`)
 * should call {@link openPage}.
 *
 * `OpenCard` has no request id, so calls on the same connection are serialized.
 */
export const openCard = Effect.fn("DebugRouter.openCard")(
  function*(
    url: string,
  ): Effect.fn.Return<
    ReadonlyArray<Session>,
    DebugRouterError | ConnectionError,
    ProtocolConnection
  > {
    const target = yield* ProtocolConnection;
    const context: OperationContext = {
      operation: "openCard",
      protocolClientId: target.protocolClientId,
    };
    const lock = yield* sessionListLock(target.request);
    const response = yield* lock.withPermit(
      target.request(
        makeCustomizedEnvelope(target.protocolClientId, "OpenCard", {
          type: "url",
          url,
          client_id: target.protocolClientId,
        }),
        selectNonEmptySessionList,
        uncorrelatedRequest("openCard"),
      ).pipe(decodeOrFail(decodeSessionList, context)),
    );
    return response.data.data.map(toSession);
  },
);

/**
 * Sends fire-and-forget `SetGlobalSwitch` frames for `enable_devtool` and `enable_quickjs_debug`
 * and opens `url` via {@link openCard}, matching `Connector.openPage` workflow behavior.
 */
export const openPage = Effect.fn("DebugRouter.openPage")(
  function*(
    url: string,
  ): Effect.fn.Return<
    ReadonlyArray<Session>,
    DebugRouterError | ConnectionError,
    ProtocolConnection
  > {
    const target = yield* ProtocolConnection;
    for (const key of ["enable_devtool", "enable_quickjs_debug"] as const) {
      const requestId = yield* nextRequestId(target.request);
      yield* target.send(
        switchRequest(target.protocolClientId, "SetGlobalSwitch", key, requestId, true),
      );
    }
    return yield* openCard(url);
  },
);

/**
 * Reads one supported global DebugRouter switch.
 * Sends an outer request `id` to isolate foreign broadcast replies while still accepting
 * legacy replies that omit `id`. Legacy `"null"` / `{ global_value: "null" }` replies
 * fail with `DebugRouterError(reason: "UnsupportedSwitch")`; malformed values fail with `MalformedResponse`.
 */
export const getGlobalSwitch = Effect.fn("DebugRouter.getGlobalSwitch")(
  function*(
    key: GlobalSwitchKey,
  ): Effect.fn.Return<boolean, DebugRouterError | ConnectionError, ProtocolConnection> {
    const target = yield* ProtocolConnection;
    const requestId = yield* nextRequestId(target.request);
    const context: OperationContext = {
      operation: "getGlobalSwitch",
      protocolClientId: target.protocolClientId,
      requestId,
    };
    const lock = yield* globalSwitchLock(target.request);
    const response = yield* lock.withPermit(
      target.request(
        switchRequest(target.protocolClientId, "GetGlobalSwitch", key, requestId),
        selectCustomized("GetGlobalSwitch", requestId),
        uncorrelatedRequest("getGlobalSwitch"),
      ).pipe(decodeOrFail(decodeGetGlobalSwitch, context)),
    );
    const message = response.data.data.message;
    const value = typeof message === "object" ? message.global_value : message;
    if (value === "null") {
      return yield* DebugRouterError.make({
        reason: "UnsupportedSwitch",
        operation: context.operation,
        protocolClientId: context.protocolClientId,
        requestId,
        message: `DebugRouter switch ${key} is unsupported ("null")`,
        cause: response,
      });
    }
    return value === true || value === "true";
  },
);

/**
 * Reads one global DebugRouter switch, treating legacy `"null"` / `{ global_value: "null" }`
 * (`UnsupportedSwitch`) responses as `false` while preserving `MalformedResponse` and transport errors.
 */
export const getGlobalSwitchOrFalse = Effect.fn("DebugRouter.getGlobalSwitchOrFalse")(
  function*(
    key: GlobalSwitchKey,
  ): Effect.fn.Return<boolean, DebugRouterError | ConnectionError, ProtocolConnection> {
    return yield* getGlobalSwitch(key).pipe(
      Effect.catchIf(
        (error): error is DebugRouterError =>
          Schema.is(DebugRouterError)(error) && error.reason === "UnsupportedSwitch",
        () => Effect.succeed(false),
      ),
    );
  },
);

/**
 * Updates one supported global DebugRouter switch.
 * Sends an outer request `id` to isolate foreign broadcast replies while still accepting
 * legacy replies that omit `id`, and fails with `RemoteError` when the runtime returns `"null"`.
 */
export const setGlobalSwitch = Effect.fn("DebugRouter.setGlobalSwitch")(
  function*(
    key: GlobalSwitchKey,
    value: boolean,
  ): Effect.fn.Return<void, DebugRouterError | ConnectionError, ProtocolConnection> {
    const target = yield* ProtocolConnection;
    const requestId = yield* nextRequestId(target.request);
    const context: OperationContext = {
      operation: "setGlobalSwitch",
      protocolClientId: target.protocolClientId,
      requestId,
    };
    const lock = yield* globalSwitchLock(target.request);
    yield* lock.withPermit(
      target.request(
        switchRequest(target.protocolClientId, "SetGlobalSwitch", key, requestId, value),
        selectCustomized("SetGlobalSwitch", requestId),
        uncorrelatedRequest("setGlobalSwitch"),
      ).pipe(
        decodeOrFail(decodeSetGlobalSwitch, context),
        Effect.filterOrFail(
          response => response.data.data.message !== "null",
          response =>
            DebugRouterError.make({
              reason: "RemoteError",
              operation: context.operation,
              protocolClientId: context.protocolClientId,
              requestId,
              message: `DebugRouter rejected global switch ${key}`,
              cause: response,
            }),
        ),
      ),
    );
  },
);

function switchRequest(
  protocolClientId: string | number,
  type: "GetGlobalSwitch" | "SetGlobalSwitch",
  key: GlobalSwitchKey,
  requestId: number,
  value?: boolean,
): unknown {
  return makeCustomizedEnvelope(
    protocolClientId,
    type,
    {
      client_id: protocolClientId,
      session_id: -1,
      message: {
        global_key: key,
        ...(value === undefined ? {} : { global_value: value }),
      },
    },
    { id: requestId },
  );
}

function selectEvent(event: string): ResponseSelector<unknown> {
  return message =>
    Predicate.isObject(message) && message["event"] === event
      ? Option.some(message)
      : Option.none();
}

function selectCustomized(type: string, requestId?: number): ResponseSelector<unknown> {
  return message => {
    if (
      !Predicate.isObject(message) || message["event"] !== "Customized"
      || !Predicate.isObject(message["data"])
    ) {
      return Option.none();
    }
    const data = message["data"];
    if (data["type"] !== type) {
      return Option.none();
    }
    if (requestId !== undefined && data["id"] !== undefined && data["id"] !== requestId) {
      return Option.none();
    }
    return Option.some(message);
  };
}

function selectNonEmptySessionList(message: unknown): Option.Option<unknown> {
  const decoded = decodeSessionListOption(message);
  if (Option.isSome(decoded) && decoded.value.data.data.length === 0) {
    return Option.none();
  }
  return selectCustomized("SessionList")(message);
}

function decodeOrFail<A, R>(
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError, R>,
  context: OperationContext,
) {
  return <E>(effect: Effect.Effect<unknown, E>): Effect.Effect<A, E | DebugRouterError, R> =>
    effect.pipe(
      Effect.flatMap(decode),
      Effect.mapError(error =>
        Schema.isSchemaError(error)
          ? DebugRouterError.make({
            reason: "MalformedResponse",
            operation: context.operation,
            protocolClientId: context.protocolClientId,
            ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
            message: `DebugRouter ${context.operation} received a malformed response`,
            cause: error,
          })
          : error
      ),
    );
}

function requestLock(
  locks: WeakMap<object, Semaphore.Semaphore>,
  request: object,
): Effect.Effect<Semaphore.Semaphore> {
  return Effect.sync(() => {
    const key = resolveConnectionLockKey(request);
    let lock = locks.get(key);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      locks.set(key, lock);
    }
    return lock;
  });
}

function uncorrelatedRequest(operation: DebugRouterOperation) {
  return {
    closeOnInterruptAfterSend: `DebugRouter ${operation} was interrupted after its message was sent`,
  };
}

function sessionListLock(request: object): Effect.Effect<Semaphore.Semaphore> {
  return requestLock(sessionListLocks, request);
}

function globalSwitchLock(request: object): Effect.Effect<Semaphore.Semaphore> {
  return requestLock(globalSwitchLocks, request);
}

function toSession(session: typeof WireSession.Type): Session {
  return {
    sessionId: session.session_id,
    type: session.type === "" ? "lynx" : session.type,
    url: session.url,
    ...(session.headless === undefined ? {} : { headless: session.headless }),
  };
}
