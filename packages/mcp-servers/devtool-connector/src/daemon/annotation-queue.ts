// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { addAbortListener } from "node:events";
import { Worker } from "node:worker_threads";
import PQueue from "p-queue";
import {
  type AnnotatedScreenshot,
  type AnnotateScreenshotOptions,
  type AnnotationOutput,
  prepareAnnotation,
  ScreenshotAnnotationError,
} from "../command/screenshot-annotation.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS } from "../command/timeout.ts";

// Keep one WASM heap per daemon and bound the total number of retained frames.
const MAX_JOBS = 4;

export class AnnotationWorker {
  readonly #queue = new PQueue({ concurrency: 1 });
  readonly #shutdown = new AbortController();
  #worker: Worker | undefined;
  #stopping: Promise<number> | undefined;
  #reject: ((error: unknown) => void) | undefined;

  readonly annotate = async (options: AnnotateScreenshotOptions, signal: AbortSignal): Promise<AnnotatedScreenshot> => {
    signal.throwIfAborted();
    this.#shutdown.signal.throwIfAborted();
    if (this.#queue.size + this.#queue.pending >= MAX_JOBS) {
      throw new Error("Screenshot worker is busy. Retry after a pending screenshot completes.");
    }
    const deadline = AbortSignal.any([signal, this.#shutdown.signal, AbortSignal.timeout(DEFAULT_COMMAND_TIMEOUT_MS)]);
    return this.#queue.add(() => this.#run(options, deadline), { signal: deadline });
  };

  async #run(options: AnnotateScreenshotOptions, signal: AbortSignal): Promise<AnnotatedScreenshot> {
    if (this.#stopping) {
      await this.#stopping;
      this.#stopping = undefined;
    }
    signal.throwIfAborted();
    const worker = this.#worker ??= this.#start();
    const task = prepareAnnotation(options);
    const { promise, resolve, reject } = Promise.withResolvers<AnnotationOutput | { error: string }>();
    this.#reject = reject;
    // A synchronous WASM call cannot receive a cancellation message.
    const listener = addAbortListener(signal, () => this.#stop(signal.reason));
    worker.once("message", resolve);
    try {
      worker.postMessage(task, [task.jpeg]);
      const result = await promise;
      if ("error" in result) throw new ScreenshotAnnotationError(result.error);
      return { ...result, jpeg: Buffer.from(result.jpeg) };
    } finally {
      worker.off("message", resolve);
      listener[Symbol.dispose]();
      this.#reject = undefined;
    }
  }

  #start(): Worker {
    const worker = new Worker(new URL("./annotation-worker.ts", import.meta.url));
    worker.on("error", error => {
      if (this.#worker === worker) this.#stop(error);
    });
    worker.on("exit", code => {
      if (this.#worker === worker) this.#stop(new Error(`Screenshot worker exited with code ${code}.`));
    });
    return worker;
  }

  #stop(error: unknown): void {
    this.#reject?.(error);
    if (this.#worker) this.#stopping = this.#worker.terminate();
    this.#worker = undefined;
  }

  async close(): Promise<void> {
    const reason = new Error("Screenshot worker is closed.");
    this.#shutdown.abort(reason);
    await this.#queue.onIdle();
    this.#stop(reason);
    await this.#stopping;
  }
}
