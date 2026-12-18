// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector } from '@lynx-js/devtool-connector';
import {
  captureHeapSnapshotToFile as legacyCaptureHeapSnapshotToFile,
  captureScreenshotFrame as legacyCaptureScreenshotFrame,
  collectConsoleMessages as legacyCollectConsoleMessages,
  listGlobalSwitches as legacyListGlobalSwitches,
} from '@lynx-js/devtool-connector/_internal/command';

export function runLegacyListGlobalSwitches(
  connector: Connector,
  clientId: string,
  options?: { readonly signal?: AbortSignal; },
): Promise<
  Array<
    {
      readonly key: string;
      readonly value?: boolean | null | undefined;
      readonly error?: string | undefined;
    }
  >
> {
  return legacyListGlobalSwitches(connector, clientId, options);
}

export function runLegacyCaptureScreenshotFrame(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options?: { readonly fullscreen?: boolean; readonly signal?: AbortSignal; },
): Promise<{ readonly data: string; }> {
  return legacyCaptureScreenshotFrame(connector, clientId, sessionId, options);
}

export function runLegacyCollectConsoleMessages(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options?: {
    readonly idleMs?: number;
    readonly maxMs?: number;
    readonly offset?: number;
    readonly limit?: number;
    readonly levels?: ReadonlyArray<'log' | 'info' | 'warning' | 'error'>;
    readonly includeStackTraces?: boolean;
    readonly preserveStackTraces?: boolean;
    readonly threads?: ReadonlyArray<'background' | 'main'>;
    readonly trackPageEnable?: boolean;
    readonly sendResourceTree?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<Array<Record<string, unknown>>> {
  return legacyCollectConsoleMessages(
    connector,
    clientId,
    sessionId,
    options as never,
  ) as unknown as Promise<Array<Record<string, unknown>>>;
}

export function runLegacyCaptureHeapSnapshotToFile(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options?: {
    readonly thread?: 'background' | 'main';
    readonly output?: string;
    readonly signal?: AbortSignal;
  },
): Promise<string> {
  return legacyCaptureHeapSnapshotToFile(
    connector,
    clientId,
    sessionId,
    options,
  );
}
