// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fail } from "../src/command/result.ts";
import { AppError } from "../src/effect/app.ts";
import { LegacyTransportConnectError } from "../src/effect/bridge.ts";
import { CdpError } from "../src/effect/cdp.ts";
import { ConnectionPoolError } from "../src/effect/connection-pool.ts";
import { ConnectionClosed, ConnectionTransportError } from "../src/effect/connection.ts";
import { EffectConnectorError } from "../src/effect/connector.ts";
import { DebugRouterError } from "../src/effect/debug-router.ts";
import {
  DevtoolErrorCode,
  ERROR_CATALOG,
  formatDiagnosticText,
  ProtocolTimeoutError,
  toDevtoolDiagnostic,
} from "../src/effect/diagnostics.ts";
import type {
  CommandAction,
  CommandData,
  CommandError,
  CommandFailure,
  CommandParams,
  CommandResult,
  CommandSuccess,
  ParsedScriptInfo,
} from "../src/effect/index.ts";
import { PeertalkError } from "../src/effect/peertalk.ts";
import { EffectTransportError } from "../src/effect/transport.ts";

test("ERROR_CATALOG defines complete specs and non-empty nextActions for all error codes", () => {
  const codes = DevtoolErrorCode.literals;
  assert.equal(codes.length, 19);
  for (const code of codes) {
    const spec = ERROR_CATALOG[code];
    assert.ok(spec, `Missing ERROR_CATALOG entry for ${code}`);
    assert.equal(spec.code, code);
    assert.ok(spec.summary.length > 0);
    assert.ok(spec.defaultNextActions.length > 0);
    assert.ok(spec.docAnchor.startsWith("#"));
  }
});

test("toDevtoolDiagnostic maps Effect TaggedErrors to distinct error codes and never leaks raw cause", () => {
  const secretCause = { internalSocketHandle: { fd: 99 } };

  const sessionClosed = toDevtoolDiagnostic(
    CdpError.make({
      reason: "SessionClosed",
      method: "DOM.getDocument",
      requestId: 3,
      protocolClientId: 8901,
      sessionId: 7,
      thread: "page",
      message: "Session 7 closed",
      cause: secretCause,
    }),
  );
  assert.equal(sessionClosed.code, "DEVTOOL_SESSION_CLOSED");
  assert.equal(sessionClosed.sessionId, 7);
  assert.equal(sessionClosed.retryable, false);
  assert.equal("cause" in sessionClosed, false);

  const unsupportedThread = toDevtoolDiagnostic(
    CdpError.make({
      reason: "UnsupportedMainThreadMethod",
      method: "DOM.getDocument",
      requestId: 1,
      protocolClientId: 8901,
      sessionId: 7,
      thread: "main",
      message: "Unsupported on main",
    }),
  );
  assert.equal(unsupportedThread.code, "DEVTOOL_UNSUPPORTED_THREAD");

  const cdpRemote = toDevtoolDiagnostic(
    CdpError.make({
      reason: "RemoteError",
      method: "DOM.getOuterHTML",
      requestId: 2,
      protocolClientId: 8901,
      sessionId: 7,
      thread: "page",
      remoteCode: -32000,
      message: "Could not find node",
    }),
  );
  assert.equal(cdpRemote.code, "DEVTOOL_CDP_REMOTE_ERROR");
  assert.equal(cdpRemote.remoteCode, -32000);
  assert.equal(cdpRemote.outcome, "remote_rejected");

  const appRemote = toDevtoolDiagnostic(
    AppError.make({
      reason: "RemoteError",
      method: "App.unknown",
      requestId: 4,
      protocolClientId: 8901,
      remoteCode: -1,
      message: "Unsupported App method",
    }),
  );
  assert.equal(appRemote.code, "DEVTOOL_APP_REMOTE_ERROR");
  assert.equal(appRemote.remoteCode, -1);

  const malformed = toDevtoolDiagnostic(
    PeertalkError.make({
      operation: "decode",
      reason: "InvalidJson",
      message: "Bad JSON",
    }),
  );
  assert.equal(malformed.code, "DEVTOOL_PROTOCOL_MALFORMED");
  assert.equal(malformed.recoverable, false);

  const protoTimeoutMutating = toDevtoolDiagnostic(
    ProtocolTimeoutError.make({
      operation: "openCard",
      clientId: "desktop:localhost:8901",
      timeoutMs: 10_000,
      outcome: "sent_unknown",
      message: "Timed out waiting for OpenCard SessionList",
    }),
  );
  assert.equal(protoTimeoutMutating.code, "DEVTOOL_PROTOCOL_TIMEOUT");
  assert.equal(protoTimeoutMutating.outcome, "sent_unknown");
  assert.equal(protoTimeoutMutating.retryable, false);

  const protoTimeoutRead = toDevtoolDiagnostic(
    ProtocolTimeoutError.make({
      operation: "listSessions",
      clientId: "desktop:localhost:8901",
      timeoutMs: 10_000,
      outcome: "not_sent",
      message: "Timed out waiting for SessionList",
    }),
  );
  assert.equal(protoTimeoutRead.code, "DEVTOOL_PROTOCOL_TIMEOUT");
  assert.equal(protoTimeoutRead.outcome, "not_sent");
  assert.equal(protoTimeoutRead.retryable, true);

  const connectTimeout = toDevtoolDiagnostic(
    LegacyTransportConnectError.make({
      transportId: "desktop",
      deviceId: "localhost",
      port: 8901,
      reason: "ConnectTimeout",
      message: "Dial timed out",
    }),
  );
  assert.equal(connectTimeout.code, "DEVTOOL_CONNECT_TIMEOUT");
  assert.equal(connectTimeout.outcome, "not_sent");

  const connLost = toDevtoolDiagnostic(
    ConnectionTransportError.make({
      operation: "read",
      message: "ECONNRESET",
      cause: secretCause,
    }),
    { mutating: true },
  );
  assert.equal(connLost.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal(connLost.outcome, "sent_unknown");
  assert.equal(connLost.retryable, false);

  const connClosedRead = toDevtoolDiagnostic(
    ConnectionClosed.make({ message: "EOF" }),
    { mutating: false },
  );
  assert.equal(connClosedRead.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal(connClosedRead.outcome, "not_sent");
  assert.equal(connClosedRead.retryable, true);

  const unsupportedSwitch = toDevtoolDiagnostic(
    DebugRouterError.make({
      reason: "UnsupportedSwitch",
      operation: "getGlobalSwitch",
      protocolClientId: 8901,
      message: "Switch unsupported",
      cause: null,
    }),
  );
  assert.equal(unsupportedSwitch.code, "DEVTOOL_APP_REMOTE_ERROR");

  assert.equal(
    toDevtoolDiagnostic(
      ConnectionPoolError.make({ key: "k", reason: "Closed", message: "Pool closed" }),
    ).code,
    "DEVTOOL_DAEMON_UNAVAILABLE",
  );
  assert.equal(
    toDevtoolDiagnostic(
      ConnectionPoolError.make({ key: "k", reason: "SetupTimeout", message: "Dial timed out" }),
    ).code,
    "DEVTOOL_CONNECT_TIMEOUT",
  );
  assert.equal(
    toDevtoolDiagnostic(
      ConnectionPoolError.make({ key: "k", reason: "RegisterTimeout", message: "No Register" }),
    ).code,
    "DEVTOOL_HANDSHAKE_TIMEOUT",
  );
  assert.equal(
    toDevtoolDiagnostic(
      ConnectionPoolError.make({ key: "k", reason: "DisposalFailed", message: "Socket stuck" }),
    ).code,
    "DEVTOOL_PORT_DISPOSAL_FAILED",
  );
  assert.equal(
    toDevtoolDiagnostic(
      EffectConnectorError.make({ reason: "InvalidClientId", message: "Bad clientId" }),
    ).code,
    "DEVTOOL_TARGET_NOT_FOUND",
  );
  assert.equal(
    toDevtoolDiagnostic(
      EffectConnectorError.make({
        reason: "DiscoveryFailed",
        message: "Discovery failed",
        cause: ConnectionPoolError.make({ key: "k", reason: "RegisterTimeout", message: "No Register" }),
      }),
    ).code,
    "DEVTOOL_HANDSHAKE_TIMEOUT",
  );
  assert.equal(
    toDevtoolDiagnostic(
      EffectTransportError.make({
        reason: "InvalidTarget",
        transportId: "desktop",
        deviceId: "localhost",
        port: "NaN",
        message: "Bad port",
      }),
    ).code,
    "DEVTOOL_INVALID_PARAMS",
  );
  assert.equal(
    toDevtoolDiagnostic(
      EffectTransportError.make({
        reason: "ConnectTimeout",
        transportId: "desktop",
        deviceId: "localhost",
        port: 8901,
        message: "TCP timeout",
      }),
    ).code,
    "DEVTOOL_CONNECT_TIMEOUT",
  );
});

test("fail() automatically enriches ActionCore CommandFailure with error code, outcome, and nextActions", () => {
  const stale = fail("tap", "Element @e4 was replaced.", { reason: "stale-ref" });
  assert.equal(stale.error.code, "DEVTOOL_SNAPSHOT_REF_STALE");
  assert.equal(stale.error.recoverable, true);
  assert.equal(stale.error.retryable, false);
  assert.equal(stale.error.outcome, "not_sent");
  assert.ok(stale.error.nextActions.length > 0);

  const offscreen = fail("tap", "Element @e2 is offscreen.", {
    reason: "offscreen",
    nextActions: ["Run `agent-lynx scroll down`."],
  });
  assert.equal(offscreen.error.code, "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED");
  assert.deepEqual(offscreen.error.nextActions, ["Run `agent-lynx scroll down`."]);

  const diag = toDevtoolDiagnostic(offscreen);
  assert.equal(diag.code, "DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED");
  assert.deepEqual(diag.nextActions, ["Run `agent-lynx scroll down`."]);

  const formatted = formatDiagnosticText(diag, { includeCodePrefix: true });
  assert.match(formatted, /^\[DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED\] Element @e2 is offscreen\./u);
  assert.match(formatted, /Next steps:\n- Run `agent-lynx scroll down`\./u);
});

test("conservative mutating/post-send outcomes for connection lost, session closed, and malformed protocol", () => {
  assert.equal(ERROR_CATALOG.DEVTOOL_CONNECTION_LOST.retryable, false);
  assert.equal(ERROR_CATALOG.DEVTOOL_CONNECTION_LOST.defaultOutcome, "sent_unknown");
  assert.equal(ERROR_CATALOG.DEVTOOL_SESSION_CLOSED.defaultOutcome, "sent_unknown");
  assert.equal(ERROR_CATALOG.DEVTOOL_SESSION_CLOSED.retryable, false);
  assert.equal(ERROR_CATALOG.DEVTOOL_PROTOCOL_MALFORMED.defaultOutcome, "sent_unknown");
  assert.equal(ERROR_CATALOG.DEVTOOL_PROTOCOL_MALFORMED.retryable, false);

  const connClosedDefault = toDevtoolDiagnostic(ConnectionClosed.make({ message: "EOF" }));
  assert.equal(connClosedDefault.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal(connClosedDefault.outcome, "sent_unknown");
  assert.equal(connClosedDefault.retryable, false);

  const connTransportDefault = toDevtoolDiagnostic(
    ConnectionTransportError.make({ operation: "read", message: "EPIPE", cause: null }),
  );
  assert.equal(connTransportDefault.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal(connTransportDefault.outcome, "sent_unknown");
  assert.equal(connTransportDefault.retryable, false);

  const connTransportRead = toDevtoolDiagnostic(
    ConnectionTransportError.make({ operation: "read", message: "ECONNRESET", cause: null }),
    { mutating: false },
  );
  assert.equal(connTransportRead.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal(connTransportRead.outcome, "not_sent");
  assert.equal(connTransportRead.retryable, true);

  const sessionClosedDefault = toDevtoolDiagnostic(
    CdpError.make({
      reason: "SessionClosed",
      method: "Runtime.evaluate",
      requestId: 1,
      protocolClientId: 8901,
      sessionId: 7,
      thread: "page",
      message: "Session closed",
    }),
  );
  assert.equal(sessionClosedDefault.code, "DEVTOOL_SESSION_CLOSED");
  assert.equal(sessionClosedDefault.outcome, "sent_unknown");
  assert.equal(sessionClosedDefault.retryable, false);

  const sessionClosedRead = toDevtoolDiagnostic(
    CdpError.make({
      reason: "SessionClosed",
      method: "DOM.getDocument",
      requestId: 2,
      protocolClientId: 8901,
      sessionId: 7,
      thread: "page",
      message: "Session closed",
    }),
    { mutating: false },
  );
  assert.equal(sessionClosedRead.code, "DEVTOOL_SESSION_CLOSED");
  assert.equal(sessionClosedRead.outcome, "not_sent");
  assert.equal(sessionClosedRead.retryable, false);

  const malformed = toDevtoolDiagnostic(
    PeertalkError.make({ operation: "decode", reason: "InvalidJson", message: "Bad JSON" }),
  );
  assert.equal(malformed.code, "DEVTOOL_PROTOCOL_MALFORMED");
  assert.equal(malformed.outcome, "sent_unknown");
  assert.equal(malformed.retryable, false);
});

test("wrapper errors carrying a valid code preserve their computed fields without recursing into cause", () => {
  const mcpWrapper = {
    _tag: "McpToolError",
    code: "DEVTOOL_PROTOCOL_TIMEOUT",
    message: "open_card timed out",
    reason: "ProtocolTimeout",
    recoverable: false,
    retryable: false,
    outcome: "sent_unknown",
    nextActions: ["Check active sessions first."],
    cause: ConnectionClosed.make({ message: "EOF" }),
  };

  const diag = toDevtoolDiagnostic(mcpWrapper, { clientId: "desktop:localhost:8901" });
  assert.equal(diag.code, "DEVTOOL_PROTOCOL_TIMEOUT");
  assert.equal(diag.message, "open_card timed out");
  assert.equal(diag.recoverable, false);
  assert.equal(diag.retryable, false);
  assert.equal(diag.outcome, "sent_unknown");
  assert.deepEqual(diag.nextActions, ["Check active sessions first."]);
  assert.equal(diag.clientId, "desktop:localhost:8901");
  assert.equal("cause" in diag, false);
});

test("cycle safety prevents stack overflow in toDevtoolDiagnostic and fail()", () => {
  const cyclicError = new Error("cyclic error");
  (cyclicError as { cause?: unknown }).cause = cyclicError;

  const diagFromError = toDevtoolDiagnostic(cyclicError);
  assert.equal(diagFromError.message, "cyclic error");

  const failure = fail("tap", "Tap failed", { cause: cyclicError });
  assert.equal(failure.error.cause, "cyclic error");

  const cyclicFailure: Record<string, unknown> = { ok: false, action: "tap", error: null };
  cyclicFailure["error"] = cyclicFailure;
  const diagFromFailure = toDevtoolDiagnostic(cyclicFailure);
  assert.equal(diagFromFailure.code, "DEVTOOL_CONNECTION_LOST");

  const cyclicWrapper: Record<string, unknown> = {
    _tag: "McpToolError",
    message: "cyclic wrapper",
    cause: null,
  };
  cyclicWrapper["cause"] = cyclicWrapper;
  const diagFromWrapper = toDevtoolDiagnostic(cyclicWrapper);
  assert.equal(diagFromWrapper.message, "cyclic wrapper");
});

test("strict allowlist serialization strips untrusted fields from diagnostic and non-Error cause", () => {
  const rawDiag = {
    code: "DEVTOOL_CONNECTION_LOST" as const,
    category: "transport" as const,
    message: "Disconnected",
    recoverable: true,
    retryable: false,
    outcome: "sent_unknown" as const,
    nextActions: ["Reconnect"],
    cause: { fd: 99 },
    extraSecret: 1,
  };
  const sanitized = toDevtoolDiagnostic({ diagnostic: rawDiag });
  assert.notEqual(sanitized, rawDiag);
  assert.equal(sanitized.code, "DEVTOOL_CONNECTION_LOST");
  assert.equal("cause" in sanitized, false);
  assert.equal("extraSecret" in sanitized, false);

  const secretFailure = fail("tap", "Failed", {
    cause: { internalSocketHandle: { fd: 99 } },
  });
  assert.equal(secretFailure.error.cause, undefined);
  assert.equal("cause" in secretFailure.error, false);

  const errorFailure = fail("tap", "Failed", { cause: new Error("socket closed") });
  assert.equal(errorFailure.error.cause, "socket closed");

  const stringFailure = fail("tap", "Failed", { cause: "raw string cause" });
  assert.equal(stringFailure.error.cause, "raw string cause");
});

test("preserves explicit empty nextActions and custom recovery fields on unknown reasons", () => {
  const emptyFail = fail("tap", "Stale ref", { reason: "stale-ref", nextActions: [] });
  assert.deepEqual(emptyFail.error.nextActions, []);

  const emptyDiag = toDevtoolDiagnostic({
    code: "DEVTOOL_SNAPSHOT_REF_STALE",
    message: "Stale ref",
    nextActions: [],
  });
  assert.deepEqual(emptyDiag.nextActions, []);

  const customDiag = toDevtoolDiagnostic({
    message: "Failed",
    reason: "custom",
    recoverable: false,
    retryable: true,
    outcome: "remote_rejected",
    nextActions: ["Use the device UI"],
  });
  assert.equal(customDiag.reason, "custom");
  assert.equal(customDiag.recoverable, false);
  assert.equal(customDiag.retryable, true);
  assert.equal(customDiag.outcome, "remote_rejected");
  assert.deepEqual(customDiag.nextActions, ["Use the device UI"]);
});

test("public command contract types are re-exported from src/effect/index.ts", () => {
  type _ContractTypesCheck = [
    CommandAction,
    CommandData,
    CommandError,
    CommandFailure,
    CommandParams,
    CommandResult,
    CommandSuccess<unknown>,
    ParsedScriptInfo,
  ];
  const sample: CommandFailure = fail("tap", "Failed");
  assert.equal(sample.ok, false);
});

test("every DevtoolErrorCode, docAnchor, retryable, and defaultOutcome in ERROR_CATALOG matches error-codes.md", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const docPath = path.resolve(here, "../../../skills/lynx-devtool/references/troubleshooting/error-codes.md");
  const content = await fs.readFile(docPath, "utf8");
  for (const code of DevtoolErrorCode.literals) {
    const spec = ERROR_CATALOG[code];
    assert.equal(spec.docAnchor, `#${code.toLowerCase()}`);
    const rowPattern = new RegExp(
      `\\|\\s*\`${code}\`\\s*\\|\\s*\`${spec.category}\`\\s*\\|\\s*\`${spec.retryable}\`\\s*\\|\\s*\`${spec.defaultOutcome}\`\\s*\\|`,
      "u",
    );
    assert.match(content, rowPattern, `${docPath} row mismatch for ${code}`);
  }
});
