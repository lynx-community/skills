// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Context, Effect, type Fiber, Layer, Logger, LogLevel, Option, References, Tracer } from "effect";
import { createDebug } from "obug";

export interface DebugLoggerOptions {
  readonly useColors?: boolean;
  readonly log?: (...args: Array<unknown>) => void;
}

export interface LogRecord {
  readonly level: LogLevel.LogLevel;
  readonly message: unknown;
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly logSpans: ReadonlyArray<string>;
  readonly spanName: string | undefined;
}

export interface Observability {
  readonly spans: Array<Tracer.NativeSpan>;
  readonly logs: Array<LogRecord>;
  readonly tracer: Tracer.Tracer;
  readonly logger: Logger.Logger<unknown, void>;
}

function getCurrentSpanName(fiber: Fiber.Fiber<unknown, unknown>): string | undefined {
  const span = Context.getOption(fiber.context, Tracer.ParentSpan);
  if (Option.isSome(span) && span.value._tag === "Span") {
    return span.value.name;
  }
  return undefined;
}

/** Creates in-memory tracer and logger implementations for observable tests. */
export function makeObservability(): Observability {
  const spans: Array<Tracer.NativeSpan> = [];
  const logs: Array<LogRecord> = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const logger = Logger.make<unknown, void>(options => {
    logs.push({
      level: options.logLevel,
      message: options.message,
      annotations: { ...options.fiber.getRef(References.CurrentLogAnnotations) },
      logSpans: options.fiber.getRef(References.CurrentLogSpans).map(([name]) => name),
      spanName: getCurrentSpanName(options.fiber),
    });
  });
  return { spans, logs, tracer, logger };
}

/** Installs the in-memory trace and log sinks around an Effect under test. */
export function observe<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  observability: Observability,
): Effect.Effect<A, E, R> {
  const layer = Layer.mergeAll(
    Layer.succeed(Tracer.Tracer, observability.tracer),
    Layer.succeed(References.MinimumLogLevel, "Trace"),
    Logger.layer([observability.logger, Logger.tracerLogger]),
  );
  // @effect-diagnostics-next-line strictEffectProvide:off
  return effect.pipe(Effect.provide(layer));
}

function safeFormatValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value === "number" || typeof value === "boolean" || typeof value === "bigint" || value === null
    || value === undefined
  ) {
    return String(value);
  }
  if (typeof value === "symbol") {
    return value.toString();
  }
  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined) {
      return serialized;
    }
  } catch {
    // Fall through to safe String coercion.
  }
  try {
    return String(value);
  } catch {
    return "[Unprintable]";
  }
}

function formatMessage(message: unknown): string {
  if (Array.isArray(message)) {
    return message.map(safeFormatValue).join(" ");
  }
  return safeFormatValue(message);
}

function formatAnnotations(annotations: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(annotations);
  if (entries.length === 0) {
    return "";
  }
  return entries.map(([key, value]) => `${key}=${safeFormatValue(value)}`).join(" ");
}

/**
 * Bridges Effect's Logger (Debug level and above, including structured annotations
 * and current span name) to `obug` while preserving tracer span events, so Effect
 * modules integrate with `DEBUG=devtool-mcp-server:*`.
 */
export function debugLoggerLayer(
  namespace = "devtool-mcp-server:connector",
  options?: DebugLoggerOptions,
): Layer.Layer<never> {
  const debug = createDebug(namespace, options);
  const logger = Logger.make<unknown, void>(({ logLevel, message, fiber }) => {
    if (!debug.enabled || !LogLevel.isGreaterThanOrEqualTo(logLevel, "Debug")) {
      return;
    }
    const spanName = getCurrentSpanName(fiber);
    const spanPart = spanName !== undefined ? ` [${spanName}]` : "";
    const annotationsPart = formatAnnotations(fiber.getRef(References.CurrentLogAnnotations));
    const suffix = annotationsPart.length > 0 ? ` ${annotationsPart}` : "";
    debug("[%s]%s %s%s", logLevel, spanPart, formatMessage(message), suffix);
  });
  return Layer.mergeAll(
    Layer.succeed(References.MinimumLogLevel, "Debug"),
    Logger.layer([logger, Logger.tracerLogger]),
  );
}
