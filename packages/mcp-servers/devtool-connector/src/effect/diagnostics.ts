// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Schema } from "effect";

export const DevtoolErrorCode = Schema.Literals([
  "DEVTOOL_INVALID_PARAMS",
  "DEVTOOL_UNSUPPORTED_OPTION",
  "DEVTOOL_NO_CLIENTS",
  "DEVTOOL_TARGET_NOT_FOUND",
  "DEVTOOL_NO_SESSIONS",
  "DEVTOOL_SESSION_CLOSED",
  "DEVTOOL_DAEMON_UNAVAILABLE",
  "DEVTOOL_CONNECT_TIMEOUT",
  "DEVTOOL_HANDSHAKE_TIMEOUT",
  "DEVTOOL_PORT_DISPOSAL_FAILED",
  "DEVTOOL_CONNECTION_LOST",
  "DEVTOOL_PROTOCOL_TIMEOUT",
  "DEVTOOL_PROTOCOL_MALFORMED",
  "DEVTOOL_UNSUPPORTED_THREAD",
  "DEVTOOL_CDP_REMOTE_ERROR",
  "DEVTOOL_APP_REMOTE_ERROR",
  "DEVTOOL_SNAPSHOT_REF_STALE",
  "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "DEVTOOL_CANCELLED",
]);
export type DevtoolErrorCode = typeof DevtoolErrorCode.Type;

export const ErrorOutcome = Schema.Literals([
  "not_sent",
  "sent_unknown",
  "remote_rejected",
  "cancelled",
]);
export type ErrorOutcome = typeof ErrorOutcome.Type;

export const DevtoolErrorCategory = Schema.Literals([
  "validation",
  "target",
  "transport",
  "protocol",
  "cdp",
  "app",
  "ref",
  "cancelled",
]);
export type DevtoolErrorCategory = typeof DevtoolErrorCategory.Type;

export interface DevtoolErrorSpec {
  readonly code: DevtoolErrorCode;
  readonly category: DevtoolErrorCategory;
  readonly summary: string;
  readonly recoverable: boolean;
  readonly retryable: boolean;
  readonly defaultOutcome: ErrorOutcome;
  readonly defaultNextActions: readonly string[];
  readonly docAnchor: string;
}

export const ERROR_CATALOG: Readonly<Record<DevtoolErrorCode, DevtoolErrorSpec>> = {
  DEVTOOL_INVALID_PARAMS: {
    code: "DEVTOOL_INVALID_PARAMS",
    category: "validation",
    summary: "Invalid command parameters, port range, JSON payload, or target format.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Fix the invalid parameter value, JSON syntax, URL, or port number before retrying.",
    ],
    docAnchor: "#devtool_invalid_params",
  },
  DEVTOOL_UNSUPPORTED_OPTION: {
    code: "DEVTOOL_UNSUPPORTED_OPTION",
    category: "validation",
    summary: "An option or flag combination is not supported for this workflow.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Remove `--no-daemon` when using snapshot or `@eN` ref commands so the daemon can retain snapshot state.",
    ],
    docAnchor: "#devtool_unsupported_option",
  },
  DEVTOOL_NO_CLIENTS: {
    code: "DEVTOOL_NO_CLIENTS",
    category: "target",
    summary: "No Lynx DevTool client responded during device discovery.",
    recoverable: true,
    retryable: true,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Ensure the target device, simulator, or desktop host app is running with DevTool enabled.",
      "Run `agent-lynx wait-for-client` if the app is still launching.",
      "Run `DEBUG='devtool-mcp-server:connector*' agent-lynx list-clients` to inspect transport discovery.",
    ],
    docAnchor: "#devtool_no_clients",
  },
  DEVTOOL_TARGET_NOT_FOUND: {
    code: "DEVTOOL_TARGET_NOT_FOUND",
    category: "target",
    summary: "The requested clientId, transport, or target could not be resolved.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Run `agent-lynx list-clients` to obtain a fresh `clientId` (the app may have restarted).",
    ],
    docAnchor: "#devtool_target_not_found",
  },
  DEVTOOL_NO_SESSIONS: {
    code: "DEVTOOL_NO_SESSIONS",
    category: "target",
    summary: "The client is connected, but no active LynxView session is open.",
    recoverable: true,
    retryable: true,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Open or enter a Lynx page on the client (for example `agent-lynx open <url>`).",
      "Run `agent-lynx list-sessions` to verify active sessions.",
    ],
    docAnchor: "#devtool_no_sessions",
  },
  DEVTOOL_SESSION_CLOSED: {
    code: "DEVTOOL_SESSION_CLOSED",
    category: "cdp",
    summary: "The target LynxView session closed or navigated away before completion.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "sent_unknown",
    defaultNextActions: [
      "Run `agent-lynx list-sessions` to select the current `sessionId` after page navigation or reload.",
    ],
    docAnchor: "#devtool_session_closed",
  },
  DEVTOOL_DAEMON_UNAVAILABLE: {
    code: "DEVTOOL_DAEMON_UNAVAILABLE",
    category: "transport",
    summary: "The local DevTool daemon or connection pool is unavailable or closed.",
    recoverable: true,
    retryable: true,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Run `agent-lynx daemon status` or `agent-lynx daemon restart`.",
      "Pass `--no-daemon` for stateless commands if the daemon cannot bind locally.",
    ],
    docAnchor: "#devtool_daemon_unavailable",
  },
  DEVTOOL_CONNECT_TIMEOUT: {
    code: "DEVTOOL_CONNECT_TIMEOUT",
    category: "transport",
    summary: "Timed out or failed while opening a transport connection to the device port.",
    recoverable: true,
    retryable: true,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Verify the device USB/ADB/HDC connection and confirm the host app is still running.",
      "Run `agent-lynx list-clients` to refresh active device ports.",
    ],
    docAnchor: "#devtool_connect_timeout",
  },
  DEVTOOL_HANDSHAKE_TIMEOUT: {
    code: "DEVTOOL_HANDSHAKE_TIMEOUT",
    category: "protocol",
    summary: "Transport connected, but the endpoint did not complete the DebugRouter Register handshake.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Confirm the app build integrates Lynx DevTool and that no other debugger is holding the port.",
      "Run `agent-lynx list-clients` to verify whether the port responds with `Register`.",
    ],
    docAnchor: "#devtool_handshake_timeout",
  },
  DEVTOOL_PORT_DISPOSAL_FAILED: {
    code: "DEVTOOL_PORT_DISPOSAL_FAILED",
    category: "transport",
    summary: "Previous connection disposal failed; re-dialing is blocked to protect exclusive ports.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Run `agent-lynx daemon stop && agent-lynx daemon start` to reset pooled transport handles before reconnecting.",
    ],
    docAnchor: "#devtool_port_disposal_failed",
  },
  DEVTOOL_CONNECTION_LOST: {
    code: "DEVTOOL_CONNECTION_LOST",
    category: "transport",
    summary: "The underlying device connection closed or failed during communication.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "sent_unknown",
    defaultNextActions: [
      "If the command was mutating (such as `open`), run `agent-lynx list-sessions` first to check whether it already took effect.",
      "Run `agent-lynx list-clients` to confirm the client is still online before retrying.",
    ],
    docAnchor: "#devtool_connection_lost",
  },
  DEVTOOL_PROTOCOL_TIMEOUT: {
    code: "DEVTOOL_PROTOCOL_TIMEOUT",
    category: "protocol",
    summary: "The request was sent, but no matching protocol response arrived before the deadline.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "sent_unknown",
    defaultNextActions: [
      "Check current client/session state with `agent-lynx list-sessions` before re-sending mutating commands such as `open`.",
      "Verify the runtime is not paused on a debugger breakpoint or hung.",
    ],
    docAnchor: "#devtool_protocol_timeout",
  },
  DEVTOOL_PROTOCOL_MALFORMED: {
    code: "DEVTOOL_PROTOCOL_MALFORMED",
    category: "protocol",
    summary: "Received a malformed Peertalk, DebugRouter, CDP, or App protocol payload.",
    recoverable: false,
    retryable: false,
    defaultOutcome: "sent_unknown",
    defaultNextActions: [
      "Re-run with `DEBUG='devtool-mcp-server:connector'` to inspect the raw response payload and verify SDK compatibility.",
    ],
    docAnchor: "#devtool_protocol_malformed",
  },
  DEVTOOL_UNSUPPORTED_THREAD: {
    code: "DEVTOOL_UNSUPPORTED_THREAD",
    category: "cdp",
    summary: "The requested CDP method is not supported on the Lynx main (Lepus) thread.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Omit `--main-thread` / `isMainThread` to target the background thread, or use a supported main-thread domain (`Debugger`, `Runtime`, `HeapProfiler`, `Profiler`).",
    ],
    docAnchor: "#devtool_unsupported_thread",
  },
  DEVTOOL_CDP_REMOTE_ERROR: {
    code: "DEVTOOL_CDP_REMOTE_ERROR",
    category: "cdp",
    summary: "The Lynx CDP runtime rejected the command with an error response.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "remote_rejected",
    defaultNextActions: [
      "Refresh stale DOM node IDs via `DOM.getDocument` or `agent-lynx snapshot`, and verify the CDP method name and parameters.",
    ],
    docAnchor: "#devtool_cdp_remote_error",
  },
  DEVTOOL_APP_REMOTE_ERROR: {
    code: "DEVTOOL_APP_REMOTE_ERROR",
    category: "app",
    summary: "The host application or DebugRouter rejected the command.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "remote_rejected",
    defaultNextActions: [
      "Verify that the host application supports this App method or DebugRouter switch and check the request parameters.",
    ],
    docAnchor: "#devtool_app_remote_error",
  },
  DEVTOOL_SNAPSHOT_REF_STALE: {
    code: "DEVTOOL_SNAPSHOT_REF_STALE",
    category: "ref",
    summary: "No UI snapshot is cached or the `@eN` / component reference is stale or missing.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Run `agent-lynx snapshot` (or `reactlynx tree` for component refs) to capture fresh references before retrying.",
    ],
    docAnchor: "#devtool_snapshot_ref_stale",
  },
  DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED: {
    code: "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
    category: "ref",
    summary: "The target element is offscreen, covered, hidden, disabled, or not editable.",
    recoverable: true,
    retryable: false,
    defaultOutcome: "not_sent",
    defaultNextActions: [
      "Scroll the element into view with `agent-lynx scroll`, dismiss covering overlays, or target an enabled editable input.",
    ],
    docAnchor: "#devtool_snapshot_interaction_blocked",
  },
  DEVTOOL_CANCELLED: {
    code: "DEVTOOL_CANCELLED",
    category: "cancelled",
    summary: "The operation was cancelled by caller signal or fiber interruption.",
    recoverable: true,
    retryable: true,
    defaultOutcome: "cancelled",
    defaultNextActions: [
      "If cancellation occurred while a mutating command was in flight, inspect current state before repeating it.",
    ],
    docAnchor: "#devtool_cancelled",
  },
};

export class ProtocolTimeoutError extends Schema.TaggedError<ProtocolTimeoutError, { readonly brand: unique symbol }>()(
  "ProtocolTimeoutError",
  {
    operation: Schema.String,
    clientId: Schema.optionalKey(Schema.String),
    protocolClientId: Schema.optionalKey(Schema.Union([Schema.String, Schema.Int])),
    timeoutMs: Schema.Finite,
    outcome: Schema.Literals(["not_sent", "sent_unknown"]),
    message: Schema.String,
  },
) {}

export interface DiagnosticContext {
  readonly action?: string;
  readonly clientId?: string;
  readonly sessionId?: number;
  readonly method?: string;
  readonly mutating?: boolean;
}

export interface DevtoolDiagnostic {
  readonly code: DevtoolErrorCode;
  readonly category: DevtoolErrorCategory;
  readonly message: string;
  readonly reason?: string;
  readonly recoverable: boolean;
  readonly retryable: boolean;
  readonly outcome: ErrorOutcome;
  readonly nextActions: readonly string[];
  readonly clientId?: string;
  readonly sessionId?: number;
  readonly method?: string;
  readonly remoteCode?: number | string;
}

const REASON_TO_CODE: Readonly<Record<string, DevtoolErrorCode>> = {
  "bad-params": "DEVTOOL_INVALID_PARAMS",
  "unknown-action": "DEVTOOL_INVALID_PARAMS",
  "unsupported-option": "DEVTOOL_UNSUPPORTED_OPTION",
  "unsupported-target": "DEVTOOL_UNSUPPORTED_OPTION",
  "no-clients": "DEVTOOL_NO_CLIENTS",
  "target-not-found": "DEVTOOL_TARGET_NOT_FOUND",
  "no-sessions": "DEVTOOL_NO_SESSIONS",
  "session-closed": "DEVTOOL_SESSION_CLOSED",
  "daemon-unavailable": "DEVTOOL_DAEMON_UNAVAILABLE",
  "http-error": "DEVTOOL_DAEMON_UNAVAILABLE",
  "connect-timeout": "DEVTOOL_CONNECT_TIMEOUT",
  "handshake-timeout": "DEVTOOL_HANDSHAKE_TIMEOUT",
  "disposal-failed": "DEVTOOL_PORT_DISPOSAL_FAILED",
  "connection-lost": "DEVTOOL_CONNECTION_LOST",
  "empty-stream": "DEVTOOL_CONNECTION_LOST",
  "timeout": "DEVTOOL_PROTOCOL_TIMEOUT",
  "reactlynx-no-response": "DEVTOOL_PROTOCOL_TIMEOUT",
  "invalid-response": "DEVTOOL_PROTOCOL_MALFORMED",
  "invalid-screenshot": "DEVTOOL_PROTOCOL_MALFORMED",
  "no-snapshot": "DEVTOOL_SNAPSHOT_REF_STALE",
  "ref-not-found": "DEVTOOL_SNAPSHOT_REF_STALE",
  "stale-ref": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-empty-tree": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-no-match": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-ref-not-found": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-stale-component": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-component-not-found": "DEVTOOL_SNAPSHOT_REF_STALE",
  "reactlynx-element-not-found": "DEVTOOL_SNAPSHOT_REF_STALE",
  "not-visible": "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "covered": "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "offscreen": "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "disabled": "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "not-editable": "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED",
  "aborted": "DEVTOOL_CANCELLED",
};

export function inferErrorCodeFromReason(
  reason: string | undefined,
  message?: string,
): DevtoolErrorCode | undefined {
  if (reason === "target-not-found" && message !== undefined) {
    if (/No available clients found/iu.test(message)) {
      return "DEVTOOL_NO_CLIENTS";
    }
    if (/No available sessions found/iu.test(message)) {
      return "DEVTOOL_NO_SESSIONS";
    }
  }
  if (reason !== undefined && Object.hasOwn(REASON_TO_CODE, reason)) {
    return REASON_TO_CODE[reason];
  }
  return undefined;
}

interface DiagnosticOverrides {
  readonly reason?: string | undefined;
  readonly recoverable?: boolean | undefined;
  readonly retryable?: boolean | undefined;
  readonly outcome?: ErrorOutcome | undefined;
  readonly nextActions?: readonly string[] | undefined;
  readonly clientId?: string | undefined;
  readonly sessionId?: number | undefined;
  readonly method?: string | undefined;
  readonly remoteCode?: number | string | undefined;
}

const MAX_DIAGNOSTIC_DEPTH = 8;

function extractDiagnosticOverrides(record: Record<string, unknown>): DiagnosticOverrides {
  const reason = typeof record["reason"] === "string" ? record["reason"] : undefined;
  const recoverable = typeof record["recoverable"] === "boolean" ? record["recoverable"] : undefined;
  const retryable = typeof record["retryable"] === "boolean" ? record["retryable"] : undefined;
  const outcome = record["outcome"] === "not_sent"
      || record["outcome"] === "sent_unknown"
      || record["outcome"] === "remote_rejected"
      || record["outcome"] === "cancelled"
    ? record["outcome"]
    : undefined;
  const nextActions = Array.isArray(record["nextActions"])
    ? record["nextActions"].filter((item): item is string => typeof item === "string")
    : undefined;
  const clientId = typeof record["clientId"] === "string" ? record["clientId"] : undefined;
  const sessionId = typeof record["sessionId"] === "number" ? record["sessionId"] : undefined;
  const method = typeof record["method"] === "string" ? record["method"] : undefined;
  const remoteCode = typeof record["remoteCode"] === "number" || typeof record["remoteCode"] === "string"
    ? record["remoteCode"]
    : undefined;
  return {
    reason,
    recoverable,
    retryable,
    outcome,
    nextActions,
    clientId,
    sessionId,
    method,
    remoteCode,
  };
}

function buildDiagnostic(
  code: DevtoolErrorCode,
  message: string,
  overrides: DiagnosticOverrides = {},
): DevtoolDiagnostic {
  const spec = ERROR_CATALOG[code];
  const nextActions = overrides.nextActions !== undefined
    ? [...overrides.nextActions]
    : [...spec.defaultNextActions];
  return {
    code,
    category: spec.category,
    message,
    ...(overrides.reason === undefined ? {} : { reason: overrides.reason }),
    recoverable: overrides.recoverable ?? spec.recoverable,
    retryable: overrides.retryable ?? spec.retryable,
    outcome: overrides.outcome ?? spec.defaultOutcome,
    nextActions,
    ...(overrides.clientId === undefined ? {} : { clientId: overrides.clientId }),
    ...(overrides.sessionId === undefined ? {} : { sessionId: overrides.sessionId }),
    ...(overrides.method === undefined ? {} : { method: overrides.method }),
    ...(overrides.remoteCode === undefined ? {} : { remoteCode: overrides.remoteCode }),
  };
}

function isAbortLike(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "AbortError") return true;
  const tag = "_tag" in error && typeof error._tag === "string" ? error._tag : "";
  return tag === "Interrupt";
}

/**
 * Converts any Effect TaggedError, ActionCore CommandFailure/CommandError, or runtime Error
 * into a serializable `DevtoolDiagnostic` with a stable `DevtoolErrorCode` and `nextActions`.
 */
export function toDevtoolDiagnostic(
  error: unknown,
  context: DiagnosticContext = {},
): DevtoolDiagnostic {
  return toDevtoolDiagnosticInternal(error, context, new WeakSet<object>(), 0);
}

function toDevtoolDiagnosticInternal(
  error: unknown,
  context: DiagnosticContext,
  visited: WeakSet<object>,
  depth: number,
): DevtoolDiagnostic {
  if (isAbortLike(error)) {
    const message = error instanceof Error && error.message.length > 0
      ? error.message
      : "Operation cancelled";
    return buildDiagnostic("DEVTOOL_CANCELLED", message, {
      reason: "aborted",
      clientId: context.clientId,
      sessionId: context.sessionId,
      method: context.method,
    });
  }

  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    const message = typeof record["message"] === "string" && record["message"].length > 0
      ? record["message"]
      : String(error);
    const overrides = extractDiagnosticOverrides(record);
    const reason = overrides.reason;
    const clientId = overrides.clientId ?? context.clientId;
    const sessionId = overrides.sessionId ?? context.sessionId;
    const method = overrides.method ?? context.method;
    const remoteCode = overrides.remoteCode;

    if (depth >= MAX_DIAGNOSTIC_DEPTH || visited.has(error)) {
      return classifyPlainErrorMessage(message, reason, {
        ...overrides,
        clientId,
        sessionId,
        method,
        remoteCode,
        mutating: context.mutating,
      });
    }
    visited.add(error);

    // Unwrap CommandFailure `{ ok: false, action, error: CommandError }`
    if (
      "ok" in error && error.ok === false
      && "error" in error && typeof error.error === "object" && error.error !== null
    ) {
      const action = "action" in error && typeof error.action === "string" ? error.action : context.action;
      return toDevtoolDiagnosticInternal(
        error.error,
        action === undefined ? context : { ...context, action },
        visited,
        depth + 1,
      );
    }

    // Unwrap wrapper TaggedErrors (`McpToolError` / `CliCommandError`) if they already carry a diagnostic,
    // rebuilding a fresh allowlisted object so untrusted fields never leak.
    if ("diagnostic" in error && typeof error.diagnostic === "object" && error.diagnostic !== null) {
      const diagRecord = error.diagnostic as Record<string, unknown>;
      const diagCode = typeof diagRecord["code"] === "string" && Object.hasOwn(ERROR_CATALOG, diagRecord["code"])
        ? (diagRecord["code"] as DevtoolErrorCode)
        : undefined;
      if (diagCode !== undefined) {
        const diagMessage = typeof diagRecord["message"] === "string" && diagRecord["message"].length > 0
          ? diagRecord["message"]
          : typeof record["message"] === "string" && record["message"].length > 0
          ? record["message"]
          : ERROR_CATALOG[diagCode].summary;
        const diagOverrides = extractDiagnosticOverrides(diagRecord);
        return buildDiagnostic(diagCode, diagMessage, {
          ...diagOverrides,
          clientId: diagOverrides.clientId ?? clientId,
          sessionId: diagOverrides.sessionId ?? sessionId,
          method: diagOverrides.method ?? method,
        });
      }
    }

    // Preserve already-computed diagnostics on wrapper errors (`McpToolError` / `CliCommandError`)
    // or any error object carrying a valid `ERROR_CATALOG` code without recursing into `cause`.
    const recordCode = typeof record["code"] === "string" && Object.hasOwn(ERROR_CATALOG, record["code"])
      ? (record["code"] as DevtoolErrorCode)
      : undefined;
    if (recordCode !== undefined) {
      return buildDiagnostic(recordCode, message, {
        ...overrides,
        clientId,
        sessionId,
        method,
        remoteCode,
      });
    }

    const tag = typeof record["_tag"] === "string" ? record["_tag"] : undefined;

    if (tag !== undefined) {
      switch (tag) {
        case "ProtocolTimeoutError": {
          const outcome = record["outcome"] === "not_sent" ? "not_sent" : "sent_unknown";
          const retryable = outcome === "not_sent";
          return buildDiagnostic("DEVTOOL_PROTOCOL_TIMEOUT", message, {
            reason: "ProtocolTimeout",
            retryable,
            outcome,
            clientId,
            sessionId,
            method,
          });
        }
        case "TimeoutError":
          return buildDiagnostic("DEVTOOL_PROTOCOL_TIMEOUT", message, {
            reason: "TimeoutError",
            outcome: context.mutating === false ? "not_sent" : "sent_unknown",
            retryable: context.mutating === false,
            clientId,
            sessionId,
            method,
          });
        case "PeertalkError":
          return buildDiagnostic("DEVTOOL_PROTOCOL_MALFORMED", message, {
            reason: reason ?? "PeertalkError",
            clientId,
            sessionId,
            method,
          });
        case "ConnectionClosed":
          return buildDiagnostic("DEVTOOL_CONNECTION_LOST", message, {
            reason: "ConnectionClosed",
            outcome: context.mutating === false ? "not_sent" : "sent_unknown",
            retryable: context.mutating === false,
            clientId,
            sessionId,
            method,
          });
        case "ConnectionTransportError":
          return buildDiagnostic("DEVTOOL_CONNECTION_LOST", message, {
            reason: typeof record["operation"] === "string"
              ? `Transport_${record["operation"]}`
              : "ConnectionTransportError",
            outcome: context.mutating === false ? "not_sent" : "sent_unknown",
            retryable: context.mutating === false,
            clientId,
            sessionId,
            method,
          });
        case "LegacyTransportConnectError": {
          const innerCause = record["cause"];
          if (
            typeof innerCause === "object"
            && innerCause !== null
            && (innerCause as Record<string, unknown>)["_tag"] === "EffectTransportError"
            && (innerCause as Record<string, unknown>)["reason"] === "InvalidTarget"
          ) {
            return buildDiagnostic("DEVTOOL_INVALID_PARAMS", message, {
              reason: "InvalidTarget",
              clientId,
              sessionId,
              method,
            });
          }
          return buildDiagnostic("DEVTOOL_CONNECT_TIMEOUT", message, {
            reason: reason ?? "ConnectFailed",
            outcome: "not_sent",
            clientId,
            sessionId,
            method,
          });
        }
        case "EffectTransportError":
          if (reason === "InvalidTarget") {
            return buildDiagnostic("DEVTOOL_INVALID_PARAMS", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "ConnectTimeout" || reason === "ConnectFailed") {
            return buildDiagnostic("DEVTOOL_CONNECT_TIMEOUT", message, {
              reason,
              outcome: "not_sent",
              clientId,
              sessionId,
              method,
            });
          }
          return buildDiagnostic("DEVTOOL_CONNECTION_LOST", message, {
            reason: reason ?? "EffectTransportError",
            outcome: context.mutating === false ? "not_sent" : "sent_unknown",
            retryable: context.mutating === false,
            clientId,
            sessionId,
            method,
          });
        case "ConnectionPoolError":
          if (reason === "Closed") {
            return buildDiagnostic("DEVTOOL_DAEMON_UNAVAILABLE", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "SetupTimeout") {
            return buildDiagnostic("DEVTOOL_CONNECT_TIMEOUT", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "RegisterTimeout") {
            return buildDiagnostic("DEVTOOL_HANDSHAKE_TIMEOUT", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "DisposalFailed") {
            return buildDiagnostic("DEVTOOL_PORT_DISPOSAL_FAILED", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "ConnectFailed") {
            const innerCause = record["cause"];
            if (
              typeof innerCause === "object"
              && innerCause !== null
              && (innerCause as Record<string, unknown>)["_tag"] === "EffectTransportError"
              && (innerCause as Record<string, unknown>)["reason"] === "InvalidTarget"
            ) {
              return buildDiagnostic("DEVTOOL_INVALID_PARAMS", message, {
                reason: "InvalidTarget",
                clientId,
                sessionId,
                method,
              });
            }
          }
          break;
        case "EffectConnectorError":
          if (reason === "InvalidArgument") {
            return buildDiagnostic("DEVTOOL_INVALID_PARAMS", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "InvalidClientId" || reason === "TransportNotFound") {
            return buildDiagnostic("DEVTOOL_TARGET_NOT_FOUND", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "DiscoveryFailed" && record["cause"] !== undefined) {
            return toDevtoolDiagnosticInternal(
              record["cause"],
              {
                ...context,
                ...(clientId === undefined ? {} : { clientId }),
              },
              visited,
              depth + 1,
            );
          }
          return buildDiagnostic("DEVTOOL_CONNECT_TIMEOUT", message, {
            reason: reason ?? "DiscoveryFailed",
            clientId,
            sessionId,
            method,
          });
        case "DebugRouterError":
          if (reason === "MalformedResponse") {
            return buildDiagnostic("DEVTOOL_PROTOCOL_MALFORMED", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          return buildDiagnostic("DEVTOOL_APP_REMOTE_ERROR", message, {
            reason: reason ?? "RemoteError",
            clientId,
            sessionId,
            method,
          });
        case "CdpError":
          if (reason === "SessionClosed") {
            return buildDiagnostic("DEVTOOL_SESSION_CLOSED", message, {
              reason,
              outcome: context.mutating === false ? "not_sent" : "sent_unknown",
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "UnsupportedMainThreadMethod") {
            return buildDiagnostic("DEVTOOL_UNSUPPORTED_THREAD", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "RemoteError") {
            return buildDiagnostic("DEVTOOL_CDP_REMOTE_ERROR", message, {
              reason,
              clientId,
              sessionId,
              method,
              remoteCode,
            });
          }
          return buildDiagnostic("DEVTOOL_PROTOCOL_MALFORMED", message, {
            reason: reason ?? "MalformedResponse",
            clientId,
            sessionId,
            method,
          });
        case "CdpEventError":
          return buildDiagnostic("DEVTOOL_PROTOCOL_MALFORMED", message, {
            reason: "CdpEventError",
            clientId,
            sessionId,
            method,
          });
        case "AppError":
          if (reason === "RemoteError") {
            return buildDiagnostic("DEVTOOL_APP_REMOTE_ERROR", message, {
              reason,
              clientId,
              sessionId,
              method,
              remoteCode,
            });
          }
          return buildDiagnostic("DEVTOOL_PROTOCOL_MALFORMED", message, {
            reason: reason ?? "MalformedResponse",
            clientId,
            sessionId,
            method,
          });
        case "McpToolError":
        case "CliCommandError": {
          if (reason === "Cancelled") {
            return buildDiagnostic("DEVTOOL_CANCELLED", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "InvalidArguments" || reason === "InvalidParams" || reason === "InvalidArgument") {
            return buildDiagnostic("DEVTOOL_INVALID_PARAMS", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "ClientNotFound") {
            return buildDiagnostic("DEVTOOL_NO_CLIENTS", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (reason === "SessionNotFound") {
            return buildDiagnostic("DEVTOOL_NO_SESSIONS", message, {
              reason,
              clientId,
              sessionId,
              method,
            });
          }
          if (record["cause"] !== undefined) {
            const inner = toDevtoolDiagnosticInternal(
              record["cause"],
              {
                ...context,
                ...(clientId === undefined ? {} : { clientId }),
                ...(sessionId === undefined ? {} : { sessionId }),
                ...(method === undefined ? {} : { method }),
              },
              visited,
              depth + 1,
            );
            return buildDiagnostic(inner.code, message, {
              reason: inner.reason,
              recoverable: inner.recoverable,
              retryable: inner.retryable,
              outcome: inner.outcome,
              nextActions: inner.nextActions,
              clientId: inner.clientId,
              sessionId: inner.sessionId,
              method: inner.method,
              remoteCode: inner.remoteCode,
            });
          }
          break;
        }
        default:
          break;
      }
    }

    // ActionCore / CLI CommandError object (`{ message, reason?, recoverable?, nextActions? }`)
    const inferredCode = inferErrorCodeFromReason(reason, message);
    if (inferredCode !== undefined) {
      return buildDiagnostic(inferredCode, message, {
        ...overrides,
        clientId,
        sessionId,
        method,
        remoteCode,
      });
    }

    // Heuristic classification for legacy Connector / Node Error messages, preserving explicit overrides
    return classifyPlainErrorMessage(message, reason, {
      ...overrides,
      clientId,
      sessionId,
      method,
      remoteCode,
      mutating: context.mutating,
    });
  }

  return classifyPlainErrorMessage(String(error), undefined, {
    clientId: context.clientId,
    sessionId: context.sessionId,
    method: context.method,
    mutating: context.mutating,
  });
}

function classifyPlainErrorMessage(
  message: string,
  reason: string | undefined,
  meta: DiagnosticOverrides & {
    readonly mutating?: boolean | undefined;
  },
): DevtoolDiagnostic {
  const { mutating, ...overrides } = meta;
  if (/not supported for main thread/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_UNSUPPORTED_THREAD", message, { ...overrides, reason });
  }
  if (/No available clients found/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_NO_CLIENTS", message, { ...overrides, reason });
  }
  if (/No available sessions found/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_NO_SESSIONS", message, { ...overrides, reason });
  }
  if (/Invalid ClientId|Transport not found/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_TARGET_NOT_FOUND", message, { ...overrides, reason });
  }
  if (/CDPSession .* is already closed|ended cleanly \(EOF\) while waiting/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_SESSION_CLOSED", message, {
      ...overrides,
      reason,
      outcome: overrides.outcome ?? (mutating === false ? "not_sent" : "sent_unknown"),
    });
  }
  if (/CDP request .* error/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_CDP_REMOTE_ERROR", message, { ...overrides, reason });
  }
  if (/App request .* error/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_APP_REMOTE_ERROR", message, { ...overrides, reason });
  }
  if (/Timed out connecting|ECONNREFUSED|Failed to connect/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_CONNECT_TIMEOUT", message, { ...overrides, reason });
  }
  if (/Timed out waiting|Timeout waiting|No response received/iu.test(message)) {
    return buildDiagnostic("DEVTOOL_PROTOCOL_TIMEOUT", message, {
      ...overrides,
      reason,
      outcome: overrides.outcome ?? (mutating === false ? "not_sent" : "sent_unknown"),
      retryable: overrides.retryable ?? (mutating === false),
    });
  }
  return buildDiagnostic("DEVTOOL_CONNECTION_LOST", message, {
    ...overrides,
    reason,
    outcome: overrides.outcome ?? (mutating === false ? "not_sent" : "sent_unknown"),
    retryable: overrides.retryable ?? (mutating === false),
  });
}

/**
 * Formats a `DevtoolDiagnostic` into human- and agent-readable text including
 * the error code and actionable next steps.
 */
export function formatDiagnosticText(
  diagnostic: DevtoolDiagnostic,
  options: { readonly includeCodePrefix?: boolean } = {},
): string {
  const headline = options.includeCodePrefix === true
    ? `[${diagnostic.code}] ${diagnostic.message}`
    : `${diagnostic.message}\n\nError code: ${diagnostic.code}`;
  if (diagnostic.nextActions.length === 0) {
    return headline;
  }
  const steps = diagnostic.nextActions.map(step => `- ${step}`).join("\n");
  return `${headline}\nNext steps:\n${steps}`;
}
