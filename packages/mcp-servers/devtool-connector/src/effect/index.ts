// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
export { collectParsedScripts, fail, ok } from "../command/index.ts";
export type {
  Box,
  CommandAction,
  CommandClient,
  CommandData,
  CommandError,
  CommandFailure,
  CommandMap,
  CommandParams,
  CommandResult,
  CommandSuccess,
  OriginalNodeSourceInfo,
  ParsedScriptInfo,
  Point,
  RefFlags,
  RemapStatus,
  SessionTarget,
  SnapshotAfterResult,
  SnapshotData,
  SnapshotRef,
  SnapshotRefreshError,
  SnapshotResult,
  StreamCommandAction,
  StreamCommandEvent,
  StreamCommandMap,
  StreamCommandParams,
  WaitProgressData,
} from "../command/index.ts";
export * as App from "./app.ts";
export { AppError, type AppRequest, type AppRequestOptions } from "./app.ts";
export {
  connectLegacyTransport,
  type ConnectLegacyTransportOptions,
  LegacyTransportConnectError,
  provideLegacyProtocolConnection,
  type ProvideLegacyProtocolConnectionOptions,
  toLegacyConnection,
  type ToLegacyConnectionOptions,
} from "./bridge.ts";
export * as Cdp from "./cdp.ts";
export {
  CdpError,
  CdpEventError,
  type CdpRequest,
  type CdpRequestOptions,
  type CdpSubscribe,
  type CdpSubscribeForSession,
  type CdpSubscribeOptions,
  type CdpThread,
} from "./cdp.ts";
export {
  type CommandTimeoutOptions,
  type CommandWorkflowError,
  listClientsCommand,
  listSessionsCommand,
  openCommand,
  waitForClientCommandStream,
  waitForClientStreamFromDiscovery,
} from "./command.ts";
export {
  ConnectionPool,
  type ConnectionPoolEntrySnapshot,
  ConnectionPoolError,
  type ConnectionPoolErrorReason,
  type ConnectionPoolOptions,
  type ConnectionPoolService,
  type ConnectionPoolTarget,
  makeConnectionPool,
  type PooledConnection,
  type PooledConnectionSubscriber,
} from "./connection-pool.ts";
export {
  connect,
  type Connection,
  ConnectionClosed,
  type ConnectionError,
  ConnectionTransportError,
  connectMessages,
  type ConnectMessagesOptions,
  type ConnectOptions,
  makeCustomizedEnvelope,
  type MakeCustomizedOptions,
  makeRequestIdAllocator,
  MAX_PROTOCOL_REQUEST_ID,
  type MessageConnection,
  type OutboundCustomizedMessage,
  type ProtocolClientId,
  ProtocolConnection,
  type RawConnection,
  type RequestOptions,
  resolveConnectionLockKey,
  type ResponseSelector,
  shareConnectionLockKey,
  useSharedRequestIdSequence,
} from "./connection.ts";
export {
  type BoundApp,
  type BoundAppRequest,
  type BoundCdp,
  type BoundCdpRequest,
  type BoundCdpSubscribe,
  type BoundCdpSubscribeForSession,
  type BoundDebugRouter,
  type BoundScreenshot,
  type DiscoveredEffectClient,
  type DiscoveredEffectClientList,
  type EffectClient,
  type EffectClientRunError,
  type EffectClientTarget,
  EffectConnector,
  EffectConnectorError,
  type EffectConnectorOptions,
  type EffectConnectorService,
  layerFromTransports,
  type LayerFromTransportsOptions,
  layerScopedTransports,
  makeEffectConnector,
} from "./connector.ts";
export * as DebugRouter from "./debug-router.ts";
export { AppInfo, DebugRouterError, type DebugRouterOperation, GlobalSwitchKey, Session } from "./debug-router.ts";
export {
  type DevtoolDiagnostic,
  DevtoolErrorCategory,
  DevtoolErrorCode,
  type DevtoolErrorSpec,
  type DiagnosticContext,
  ERROR_CATALOG,
  ErrorOutcome,
  formatDiagnosticText,
  inferErrorCodeFromReason,
  ProtocolTimeoutError,
  toDevtoolDiagnostic,
} from "./diagnostics.ts";
export {
  debugLoggerLayer,
  type DebugLoggerOptions,
  type LogRecord,
  makeObservability,
  type Observability,
  observe,
} from "./observability.ts";
export * as Peertalk from "./peertalk.ts";
export {
  decode,
  decodeSchema,
  encode,
  encodeChannel,
  encodeSchema,
  type PeertalkCodecOptions,
  PeertalkError,
} from "./peertalk.ts";
export * as Screenshot from "./screenshot.ts";
export { CapturedScreenshot, type CaptureOptions, ScreencastFrameMetadata } from "./screenshot.ts";
export { decodeFrame, type FrameConnection, makeFrameConnection } from "./testing.ts";
export {
  connectTcpRaw,
  type ConnectTcpRawOptions,
  connectWebSocketMessages,
  type ConnectWebSocketMessagesOptions,
  type DesktopEffectTransportOptions,
  type EffectTargetConnectOptions,
  type EffectTargetTransport,
  EffectTransportError,
  layerConnectorFromEffectTransports,
  makeDesktopEffectTransport,
  toLegacyTargetTransport,
} from "./transport.ts";
