// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import decode, { init as initDecoder } from "@jsquash/jpeg/decode.js";
import encode, { init as initEncoder } from "@jsquash/jpeg/encode.js";

// Node 26 loads the sources directly. Rslib compiles import.source for
// Node 22 and emits both WASM files alongside the published bundle.
await Promise.all([
  import.source("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm").then(initDecoder),
  import.source("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm").then(initEncoder),
]);

export { decode, encode };
