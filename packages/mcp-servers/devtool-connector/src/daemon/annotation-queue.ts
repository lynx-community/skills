// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { addAbortListener } from "node:events";
import { Worker } from "node:worker_threads";
import {
  type AnnotatedScreenshot,
  type AnnotateScreenshotOptions,
  type AnnotationOutput,
  prepareAnnotation,
  ScreenshotAnnotationError,
} from "../command/screenshot-annotation.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS } from "../command/timeout.ts";

interface Job {
  options: AnnotateScreenshotOptions;
  resolve: (output: AnnotatedScreenshot) => void;
  reject: (reason: unknown) => void;
}

// Keep one WASM heap per daemon. Bound both retained frames and time spent waiting.
const MAX_JOBS = 4;

export class AnnotationWorker {
  readonly #queue: Job[] = [];
  #current: Job | undefined;
  #worker: Worker | undefined;
  #stopping: Promise<void> | undefined;
  #closed = false;

  readonly annotate = async (options: AnnotateScreenshotOptions, signal: AbortSignal): Promise<AnnotatedScreenshot> => {
    signal.throwIfAborted();
    if (this.#closed) throw new Error("Screenshot worker is closed.");
    if (this.#queue.length + (this.#current ? 1 : 0) >= MAX_JOBS) {
      throw new Error("Screenshot worker is busy. Retry after a pending screenshot completes.");
    }
    const { promise, resolve, reject } = Promise.withResolvers<AnnotatedScreenshot>();
    const job = { options, resolve, reject };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_COMMAND_TIMEOUT_MS)]);
    const listener = addAbortListener(deadline, () => {
      if (this.#current === job) {
        // A synchronous WASM call cannot receive a cancellation message.
        this.#stop(deadline.reason);
      } else {
        const index = this.#queue.indexOf(job);
        if (index !== -1) this.#queue.splice(index, 1);
        reject(deadline.reason);
      }
    });
    this.#queue.push(job);
    this.#pump();
    try {
      return await promise;
    } finally {
      listener[Symbol.dispose]();
    }
  };

  async close(): Promise<void> {
    this.#closed = true;
    const error = new Error("Screenshot worker is closed.");
    for (const job of this.#queue.splice(0)) job.reject(error);
    this.#stop(error);
    await this.#stopping;
  }

  #pump(): void {
    if (this.#closed || this.#current || this.#stopping) return;
    const job = this.#queue.shift();
    if (!job) return;
    this.#current = job;
    try {
      const worker = this.#worker ??= this.#start();
      const task = prepareAnnotation(job.options);
      worker.postMessage(task, [task.jpeg]);
    } catch (error) {
      this.#stop(error);
    }
  }

  #start(): Worker {
    const worker = new Worker(new URL("./annotation-worker.ts", import.meta.url));
    worker.on("message", (message: AnnotationOutput | { error: string }) => {
      if (this.#worker !== worker || !this.#current) return;
      const job = this.#current;
      this.#current = undefined;
      if ("error" in message) job.reject(new ScreenshotAnnotationError(message.error));
      else job.resolve({ ...message, jpeg: Buffer.from(message.jpeg) });
      this.#pump();
    });
    worker.on("error", error => {
      if (this.#worker === worker) this.#stop(error);
    });
    worker.on("exit", code => {
      if (this.#worker === worker) this.#stop(new Error(`Screenshot worker exited with code ${code}.`));
    });
    return worker;
  }

  #stop(error: unknown): void {
    this.#current?.reject(error);
    this.#current = undefined;
    const worker = this.#worker;
    if (!worker) {
      this.#pump();
      return;
    }
    this.#worker = undefined;
    this.#stopping = worker.terminate().then(() => {
      this.#stopping = undefined;
      this.#pump();
    });
  }
}
