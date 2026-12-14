// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { parentPort } from "node:worker_threads";
import { type AnnotationTask, renderAnnotation, ScreenshotAnnotationError } from "../command/screenshot-annotation.ts";

const port = parentPort;
if (!port) throw new Error("Screenshot annotation requires a worker thread.");

port.on("message", async (task: AnnotationTask) => {
  try {
    const output = await renderAnnotation(task);
    port.postMessage(output, [output.jpeg]);
  } catch (error) {
    if (!(error instanceof ScreenshotAnnotationError)) throw error;
    port.postMessage({ error: error.message });
  }
});
