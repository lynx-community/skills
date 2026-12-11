// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { TransformStream } from "node:stream/web";
import type { ClientTarget } from "../client-id.ts";
import {
  type AppResponseMessage,
  type CustomizedResponse,
  type CustomizedResponseMessageMap,
  isCustomizedResponseWithType,
  type Response,
} from "../types.ts";

/**
 * @deprecated Use {@link Connector.openClientSession} instead.
 */
export class CustomizedClientIdTransformStream extends TransformStream {
  constructor(clientId: ClientTarget) {
    super({
      transform(chunk, controller) {
        if (chunk.event === "Customized") {
          controller.enqueue({
            ...chunk,
            data: {
              ...chunk?.data,
              data: {
                ...chunk?.data?.data,
                client_id: clientId,
              },
              sender: clientId,
            },
          });
        } else {
          controller.enqueue(chunk);
        }
      },
    });
  }
}

/**
 * @deprecated Use {@link Connector.openClientSession} instead.
 */
export class CustomizedRequestTransformStream<T = unknown> extends TransformStream<T, unknown> {
  constructor(options: {
    type: string;
    sessionId?: number | ((chunk: T) => number);
    messageBuilder: (chunk: T) => unknown;
  }) {
    const { type, sessionId = -1, messageBuilder } = options;
    super({
      transform(chunk, controller) {
        const sid = typeof sessionId === "function" ? sessionId(chunk) : sessionId;
        controller.enqueue({
          event: "Customized",
          data: {
            type,
            data: {
              session_id: sid,
              message: messageBuilder(chunk),
            },
          },
        });
      },
    });
  }
}

/**
 * @deprecated Use {@link Connector.openClientSession} instead.
 */
export class CustomizedResponseTransformStream<
  T extends string,
  Output = T extends keyof CustomizedResponseMessageMap ? CustomizedResponseMessageMap[T] : unknown,
  Input extends Response | CustomizedResponse = Response | CustomizedResponse,
> extends TransformStream<Input, Output> {
  constructor(type: T, id?: number, sessionId?: number) {
    super({
      transform(response, controller) {
        if (!isCustomizedResponseWithType(response, type)) {
          return;
        }
        const responseSessionId = (response.data.data as { session_id?: unknown }).session_id;
        if (
          sessionId !== undefined
          && sessionId >= 0
          && typeof responseSessionId === "number"
          && responseSessionId >= 0
          && responseSessionId !== sessionId
        ) {
          return;
        }

        try {
          const message = JSON.parse(response.data.data.message) as Output & { id?: number };
          if (id === undefined || message?.id === id) {
            controller.enqueue(message);
          }
        } catch (err) {
          controller.error(
            new Error(`Failed to parse response for type ${type}`, {
              cause: err,
            }),
          );
        }
      },
    });
  }
}

/**
 * Common response parser that handles JSON parsing and error checking in the payload.
 *
 * @deprecated Use {@link Connector.openClientSession} instead.
 */
export class ResponseParserTransformStream<Input, Output> extends TransformStream<Input, Output> {
  constructor(options: {
    parseResult: (input: Input) => Output;
    checkError: (input: Input) => Error | null;
  }) {
    const { parseResult, checkError } = options;
    super({
      transform(chunk, controller) {
        const error = checkError(chunk);
        if (error) {
          controller.error(error);
          return;
        }

        try {
          controller.enqueue(parseResult(chunk));
        } catch (err) {
          controller.error(err);
        }
      },
    });
  }
}

/**
 * @deprecated Use {@link Connector.sendAppMessage} or {@link Connector.openClientSession} instead.
 */
export class AppResponseTransformStream<Output> extends ResponseParserTransformStream<AppResponseMessage, Output> {
  constructor(method: string) {
    super({
      checkError: (message) => {
        try {
          const result = JSON.parse(message.result) as { code: number | string; message: string };
          if (/** Android */ result.code !== 0 && /** iOS */ result.code !== "0") {
            return new Error(`App request ${method} error: ${result.message}`, { cause: message });
          }
          return null;
        } catch (err) {
          return new Error("Failed to parse App response message", { cause: err });
        }
      },
      parseResult: (message) => {
        return JSON.parse(message.result) as Output;
      },
    });
  }
}

/**
 * @deprecated Use {@link Connector.setGlobalSwitch}, {@link Connector.getGlobalSwitch}, or {@link Connector.openClientSession} instead.
 */
export class GlobalSwitchRequestTransformStream extends CustomizedRequestTransformStream<{
  key: string;
  value?: boolean;
}> {
  constructor(type: "SetGlobalSwitch" | "GetGlobalSwitch") {
    super({
      type,
      sessionId: -1,
      messageBuilder: ({ key, value }) => ({ global_key: key, global_value: value }),
    });
  }
}
