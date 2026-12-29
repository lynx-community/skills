// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, WritableStream } from "node:stream/web";
import { test, type TestContext } from "node:test";
import { Connector } from "../src/index.ts";
import type { TargetTransport, TransportConnectOptions } from "../src/transport/transport.ts";

for (const scenario of ["silent", "mixed", "blocked write"] as const) {
  test(
    `direct discovery respects the deadline and disposes every probe (${scenario})`,
    { timeout: 2_000 },
    async (t: TestContext) => {
      const deadline = new DOMException("discovery deadline", "TimeoutError");
      const controller = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 5_000 ? controller.signal : timeout(ms));
      const ports = scenario === "mixed" ? [8901, 8902] : [8901];
      const initialized: number[] = [];
      const disposed: number[] = [];
      const locked: number[] = [];
      const transport: TargetTransport = {
        id: "probe",
        async close() {},
        async listAvailableTargets() {
          return ports.map(port => ({ deviceId: "device", port }));
        },
        async connect<I, O>({ port }: TransportConnectOptions) {
          // A successful dial can detach the signal. Only discovery can end this wait.
          const pending = Promise.withResolvers<void>();
          const readable = new ReadableStream<O>({
            start(stream) {
              if (scenario === "mixed") stream.enqueue({ event: "Customized" } as O);
              if (port === 8902) {
                stream.enqueue({ event: "Register", data: { info: { App: "healthy" } } } as O);
              }
            },
          });
          const writable = new WritableStream<I>({
            write() {
              initialized.push(Number(port));
              return scenario === "blocked write" ? pending.promise : undefined;
            },
          });
          return {
            readable,
            writable,
            async [Symbol.asyncDispose]() {
              if (readable.locked || writable.locked) locked.push(Number(port));
              disposed.push(Number(port));
              pending.resolve();
            },
          };
        },
      };

      const listing = new Connector([transport]).listClients();
      await new Promise<void>(resolve => setImmediate(resolve));
      t.assert.deepStrictEqual(initialized.sort(), ports);
      t.assert.deepStrictEqual(disposed, scenario === "mixed" ? [8902] : []);
      controller.abort(deadline);
      if (scenario === "mixed") {
        const clients = await listing;
        t.assert.deepStrictEqual(clients.map(client => client.info.App), ["healthy"]);
      } else {
        await t.assert.rejects(listing, error => error === deadline);
      }
      t.assert.deepStrictEqual(disposed.sort(), ports);
      t.assert.deepStrictEqual(locked, []);
    },
  );
}
