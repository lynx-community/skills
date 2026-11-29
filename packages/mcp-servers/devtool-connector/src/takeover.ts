// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDebug } from "obug";

const debug = createDebug("devtool-mcp-server:takeover");

export async function takeoverDebugRouterLock(): Promise<void> {
  const debugRouterDir = path.join(os.homedir(), ".DebugRouterConnector");
  const debugRouterLockDir = path.join(debugRouterDir, "lockfile");
  const debugRouterLatestFile = path.join(debugRouterDir, "LatestDriverProcess");
  try {
    await fs.mkdir(debugRouterDir, { recursive: true });

    await fs.rm(debugRouterLockDir, { recursive: true, force: true });

    await fs.mkdir(debugRouterLockDir, { recursive: true });

    await fs.writeFile(debugRouterLatestFile, `${process.pid}`, "utf-8");
    debug(`wrote PID=${process.pid}`);
  } catch (err) {
    debug("skipped due to filesystem error %O", err);
  } finally {
    try {
      await fs.rm(debugRouterLockDir, { recursive: true, force: true });
    } catch (_cleanupError) {
      debug("failed to remove lock directory %O", _cleanupError);
    }
  }
}
