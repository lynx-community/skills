// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Effect, Option, Predicate, Schema } from "effect";
import {
  type ConnectionError,
  makeCustomizedEnvelope,
  makeRequestIdAllocator,
  ProtocolConnection,
} from "./connection.ts";

const ProtocolClientId = Schema.Union([Schema.String, Schema.Int]);
const AppEnvelope = Schema.Struct({
  event: Schema.Literal("Customized"),
  data: Schema.Struct({
    type: Schema.Literal("App"),
    data: Schema.Struct({
      message: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
    }),
  }),
});
const AppResponseProbe = Schema.Struct({
  id: Schema.Int,
  result: Schema.optionalKey(Schema.Unknown),
});
const AppResponseMessage = Schema.Struct({
  id: Schema.Int,
  result: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
});
const AppResult = Schema.Struct({
  code: Schema.Union([Schema.Int, Schema.String]),
  message: Schema.optionalKey(Schema.String),
});

const decodeEnvelope = Schema.decodeUnknownOption(AppEnvelope);
const decodeProbeFromString = Schema.decodeUnknownOption(Schema.fromJsonString(AppResponseProbe));
const decodeProbeFromObject = Schema.decodeUnknownOption(AppResponseProbe);
const decodeResponse = Schema.decodeUnknownEffect(AppResponseMessage);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeAppResult = Schema.decodeUnknownEffect(AppResult);
const nextRequestId = makeRequestIdAllocator();

export interface AppRequestOptions {
  readonly params?: Readonly<Record<string, unknown>>;
}

export class AppError extends Schema.TaggedError<AppError, { readonly brand: unique symbol }>()("AppError", {
  reason: Schema.Literals(["MalformedResponse", "InvalidResult", "RemoteError"]),
  method: Schema.String,
  requestId: Schema.Int,
  protocolClientId: ProtocolClientId,
  message: Schema.String,
  remoteCode: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
  remoteMessage: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export interface AppRequest {
  <A, R>(
    method: string,
    options: AppRequestOptions & { readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<A, AppError | ConnectionError, R | ProtocolConnection>;
  (
    method: string,
    options?: AppRequestOptions,
  ): Effect.Effect<unknown, AppError | ConnectionError, ProtocolConnection>;
}

type RuntimeRequestOptions<A, R> = AppRequestOptions & {
  readonly schema?: Schema.ConstraintDecoder<A, R>;
};

interface RequestContext {
  readonly method: string;
  readonly requestId: number;
  readonly protocolClientId: string | number;
}

const requestImpl = Effect.fn("App.request")(
  function*<A, R>(
    method: string,
    options: RuntimeRequestOptions<A, R> = {},
  ): Effect.fn.Return<unknown, AppError | ConnectionError, R | ProtocolConnection> {
    const connection = yield* ProtocolConnection;
    const requestId = yield* nextRequestId(connection.request);
    const context: RequestContext = {
      method,
      requestId,
      protocolClientId: connection.protocolClientId,
    };
    const rawResponse = yield* connection.request(
      makeCustomizedEnvelope(connection.protocolClientId, "App", {
        client_id: connection.protocolClientId,
        session_id: -1,
        message: { id: requestId, method, params: options.params === undefined ? {} : { ...options.params } },
      }),
      selectResponse(requestId),
      { correlationKey: `App:${requestId}` },
    );
    const response = yield* decodeResponse(rawResponse).pipe(
      Effect.mapError(cause => malformedResponse(context, cause)),
    );
    const result = typeof response.result === "string"
      ? yield* decodeJson(response.result).pipe(
        Effect.mapError(cause => malformedResponse(context, cause)),
      )
      : response.result;
    const status = yield* decodeAppResult(result).pipe(
      Effect.mapError(cause => malformedResponse(context, cause)),
    );

    if (status.code !== 0 && status.code !== "0") {
      const remoteMessage = status.message ?? "unknown error";
      return yield* AppError.make({
        ...context,
        reason: "RemoteError",
        message: `App request ${method} error: ${remoteMessage}`,
        remoteCode: status.code,
        ...(status.message === undefined ? {} : { remoteMessage: status.message }),
      });
    }

    if (options.schema === undefined) {
      return result;
    }
    return yield* Schema.decodeUnknownEffect(options.schema)(result).pipe(
      Effect.mapError(cause =>
        AppError.make({
          ...context,
          reason: "InvalidResult",
          message: `App request ${method} (#${requestId}) returned an invalid result: ${cause.message}`,
          cause,
        })
      ),
    );
  },
);

/** Sends an App request through the locally provided protocol connection. */
export const request = requestImpl as AppRequest;

function decodeProbe(message: unknown): Option.Option<typeof AppResponseProbe.Type> {
  if (typeof message === "string") {
    return decodeProbeFromString(message);
  }
  if (Predicate.isObject(message)) {
    return decodeProbeFromObject(message);
  }
  return Option.none();
}

function selectResponse(requestId: number) {
  return (message: unknown): Option.Option<typeof AppResponseProbe.Type> => {
    const envelope = decodeEnvelope(message);
    if (Option.isNone(envelope)) {
      return Option.none();
    }
    const response = decodeProbe(envelope.value.data.data.message);
    return Option.isSome(response) && response.value.id === requestId
      ? response
      : Option.none();
  };
}

function malformedResponse(context: RequestContext, cause: unknown): AppError {
  return AppError.make({
    ...context,
    reason: "MalformedResponse",
    message: `App request ${context.method} (#${requestIdFromContext(context)}) received a malformed response`,
    cause,
  });
}

function requestIdFromContext(context: RequestContext): number {
  return context.requestId;
}
