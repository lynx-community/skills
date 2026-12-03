// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { addAbortListener } from "node:events";

/** Stop waiting on abort while continuing to observe an already-started operation. */
export async function withAbortSignal<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    void operation.catch(() => {});
    throw signal.reason;
  }

  let onAbort!: () => void;
  const result = new Promise<T>((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    void operation.then(resolve, reject);
  });
  using _ = addAbortListener(signal, onAbort);
  return await result;
}
