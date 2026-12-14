// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import * as jpeg from "jpeg-js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Worker } from "node:worker_threads";
import { annotateScreenshot, ScreenshotAnnotationError } from "../src/command/screenshot-annotation.ts";
import {
  buildRefs,
  type DomNode,
  SNAPSHOT_REF_ANNOTATION_ROLE,
  type SnapshotRef,
  type SnapshotRefAnnotationRole,
} from "../src/command/snapshot.ts";
import { AnnotationWorker } from "../src/daemon/annotation-queue.ts";

function quad(x: number, y: number, width: number, height: number): number[] {
  return [x, y, x + width, y, x + width, y + height, x, y + height];
}

function makeJpeg(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 4, 255);
  return jpeg.encode({ width, height, data }, 95).data;
}

function makeRef(
  ref: string,
  box: { x: number; y: number; width: number; height: number },
  visible = true,
  role: SnapshotRefAnnotationRole = "action",
): SnapshotRef {
  return {
    ref,
    tag: "button",
    text: `Button ${ref}`,
    nodeId: Number.parseInt(ref.slice(2), 10),
    center: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    box,
    flags: {
      interactive: true,
      visible,
      offscreen: !visible,
      scrollable: false,
      disabled: false,
      editable: false,
    },
    attributes: {},
    [SNAPSHOT_REF_ANNOTATION_ROLE]: role,
  };
}

function pixel(image: ReturnType<typeof jpeg.decode>, x: number, y: number): [number, number, number] {
  const offset = (y * image.width + x) * 4;
  return [image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!];
}

test("annotateScreenshot preserves RGB colors in a simulator JPEG with RGB component IDs", async () => {
  // An 8x8 frame captured from a solid #f8f6f0 LynxView.
  const frame = { x: 0, y: 0, width: 8, height: 8 };
  const rgbJpeg = Buffer.from(
    "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB"
      + "/8AAEQgACAAIA1IRAEcRAEIRAP/EABQAAQAAAAAAAAAAAAAAAAAAAAr/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADANSAEcAQgAAPwB4B2BwD//Z",
    "base64",
  );

  // Keep the scan and frame component IDs in sync. Only APP14 identifies
  // the numeric-ID variant as RGB. Only SOF identifies the untagged one.
  const numeric = Buffer.from(rgbJpeg);
  const sof = numeric.indexOf(Buffer.from([0xFF, 0xC0]));
  const sos = numeric.indexOf(Buffer.from([0xFF, 0xDA]));
  for (let i = 0; i < 3; i++) {
    numeric[sof + 10 + i * 3] = i + 1;
    numeric[sos + 5 + i * 2] = i + 1;
  }
  const untagged = Buffer.concat([rgbJpeg.subarray(0, 2), rgbJpeg.subarray(18)]);
  for (const input of [rgbJpeg, numeric, untagged]) {
    const result = await annotateScreenshot({ jpeg: input, frame, viewport: frame, refs: [] });
    const [red, green, blue] = pixel(jpeg.decode(result.jpeg), 4, 4);
    assert.ok(Math.abs(red - 248) < 5 && Math.abs(green - 246) < 5 && Math.abs(blue - 240) < 5);
  }
});

test("annotateScreenshot keeps the default color conversion for YCbCr JPEGs", async () => {
  const frame = { x: 0, y: 0, width: 80, height: 80 };
  const data = Buffer.alloc(80 * 80 * 4, Buffer.from([32, 128, 224, 255]));
  const result = await annotateScreenshot({
    jpeg: jpeg.encode({ width: 80, height: 80, data }, 95).data,
    frame,
    viewport: frame,
    refs: [makeRef("@e1", { x: 10, y: 15, width: 20, height: 20 })],
  });
  const [red, green, blue] = pixel(jpeg.decode(result.jpeg), 70, 70);
  assert.ok(Math.abs(red - 32) < 5 && Math.abs(green - 128) < 5 && Math.abs(blue - 224) < 5);
});

test("annotateScreenshot falls back to viewport clipping without scroll metadata", async () => {
  const result = await annotateScreenshot({
    jpeg: makeJpeg(200, 400),
    frame: { x: 10, y: 20, width: 100, height: 200 },
    viewport: { x: 15, y: 20, width: 95, height: 200 },
    refs: [
      makeRef("@e1", { x: 20, y: 40, width: 30, height: 40 }),
      makeRef("@e2", { x: 5, y: 100, width: 20, height: 30 }),
      makeRef("@e3", { x: 20, y: 500, width: 30, height: 40 }, false),
    ],
  });

  assert.equal(result.jpeg[0], 0xFF);
  assert.equal(result.jpeg[1], 0xD8);
  assert.equal(result.width, 200);
  assert.equal(result.height, 400);
  assert.deepEqual(
    result.annotations.map(annotation => ({
      ref: annotation.ref,
      number: annotation.number,
      box: annotation.box,
    })),
    [
      { ref: "@e1", number: 1, box: { x: 20, y: 40, width: 60, height: 80 } },
      { ref: "@e2", number: 2, box: { x: 10, y: 160, width: 20, height: 60 } },
    ],
  );

  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  const [red, green, blue] = pixel(decoded, 50, 40);
  assert.ok(red > 150, `annotation border must remain red after JPEG encoding: ${red},${green},${blue}`);
  assert.ok(red > green + 60);
  assert.ok(red > blue + 30);
});

test("annotateScreenshot maps inset DOM viewport coordinates through the full screencast frame", async () => {
  const result = await annotateScreenshot({
    jpeg: makeJpeg(414, 875),
    frame: { x: 0, y: 0, width: 414, height: 875 },
    viewport: { x: 0, y: 36, width: 414, height: 839 },
    refs: [makeRef("@e1", { x: 169, y: 47, width: 75, height: 27 })],
  });

  assert.deepEqual(result.annotations[0]?.box, { x: 169, y: 47, width: 75, height: 27 });
});

test("annotateScreenshot paints nested scroll clips at 2x while preserving snapshot geometry", async () => {
  const root: DomNode = {
    nodeId: 1,
    localName: "scroll-view",
    box_model: { content: quad(20, 20, 15, 40) },
    children: [
      {
        nodeId: 2,
        localName: "scroll-view",
        box_model: { content: quad(25, 25, 20, 20) },
        children: [
          {
            nodeId: 3,
            localName: "view",
            attributes: ["bindtap", "partial"],
            box_model: { content: quad(18, 30, 20, 10) },
          },
          {
            nodeId: 4,
            localName: "view",
            attributes: ["bindtap", "fully-clipped"],
            box_model: { content: quad(36, 30, 5, 5) },
          },
        ],
      },
    ],
  };
  const viewport = { x: 10, y: 10, width: 80, height: 80 };
  const refs = buildRefs(root, viewport).filter(ref => ref.tag === "view");
  const [partial, fullyClipped] = refs;
  assert.ok(partial && fullyClipped);

  assert.deepEqual(partial.box, { x: 18, y: 30, width: 20, height: 10 });
  assert.deepEqual(partial.center, { x: 30, y: 35 });
  assert.equal(partial.flags.visible, true);
  assert.equal(fullyClipped.flags.visible, false);

  const result = await annotateScreenshot({
    jpeg: makeJpeg(200, 200),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport,
    refs,
  });

  assert.deepEqual(result.annotations.map(({ ref, box }) => ({ ref, box })), [
    { ref: partial.ref, box: { x: 50, y: 60, width: 20, height: 20 } },
  ]);
  assert.deepEqual(partial.box, { x: 18, y: 30, width: 20, height: 10 });
  assert.deepEqual(partial.center, { x: 30, y: 35 });

  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  const annotationBox = result.annotations[0]!.box;
  const borderY = annotationBox.y + Math.floor(annotationBox.height / 2);
  const [clippedRed, clippedGreen, clippedBlue] = pixel(decoded, annotationBox.x, borderY);
  assert.ok(clippedRed > clippedGreen + 50 && clippedRed > clippedBlue + 30);
  const [outsideRed, outsideGreen, outsideBlue] = pixel(decoded, Math.round(partial.box.x * 2), borderY);
  assert.ok(
    outsideRed > 230 && outsideGreen > 230 && outsideBlue > 230,
    "pixels in the scroll-clipped part of the original ref box must remain clear",
  );
});

test("annotateScreenshot preserves distinct parent-child actions after scroll clipping", async () => {
  const root: DomNode = {
    nodeId: 1,
    localName: "scroll-view",
    attributes: ["bindtap", "parent-action"],
    box_model: { content: quad(40, 20, 10, 40) },
    children: [
      {
        nodeId: 2,
        localName: "view",
        attributes: ["bindtap", "child-action"],
        box_model: { content: quad(-20, 20, 80, 40) },
      },
    ],
  };
  const viewport = { x: 0, y: 0, width: 100, height: 100 };
  const refs = buildRefs(root, viewport);
  const [parent, child] = refs;
  assert.ok(parent && child);
  assert.equal(child.parentRef, parent.ref);
  assert.notDeepEqual(parent.box, child.box);

  const result = await annotateScreenshot({
    jpeg: makeJpeg(100, 100),
    frame: viewport,
    viewport,
    refs,
  });

  assert.deepEqual(result.annotations.map(annotation => annotation.ref), [parent.ref, child.ref]);
  assert.deepEqual(result.annotations[0]?.box, result.annotations[1]?.box);
  assert.deepEqual(result.annotations[0]?.box, { x: 40, y: 20, width: 10, height: 40 });
});

test("annotateScreenshot outlines a large scroll container clipped below 65 percent", async () => {
  const root: DomNode = {
    nodeId: 1,
    localName: "scroll-view",
    box_model: { content: quad(0, 0, 60, 100) },
    children: [
      {
        nodeId: 2,
        localName: "scroll-view",
        box_model: { content: quad(0, 0, 100, 100) },
      },
    ],
  };
  const viewport = { x: 0, y: 0, width: 100, height: 100 };
  const [, innerScroll] = buildRefs(root, viewport);
  assert.ok(innerScroll);

  const result = await annotateScreenshot({
    jpeg: makeJpeg(200, 200),
    frame: viewport,
    viewport,
    refs: [innerScroll],
  });

  assert.deepEqual(result.annotations.map(annotation => annotation.box), [
    { x: 0, y: 0, width: 120, height: 200 },
  ]);
  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  const borderBox = result.annotations[0]!.box;
  const [red, green, blue] = pixel(decoded, borderBox.x + 1, Math.floor(borderBox.height / 2));
  assert.ok(red > green + 50 && red > blue + 30, "a visible border should replace the badge-only rendering");
});

test("annotateScreenshot skips non-interactive, hidden, malformed, and non-overlapping refs", async () => {
  const nonInteractive = makeRef("@e2", { x: 10, y: 10, width: 20, height: 20 });
  nonInteractive.flags.interactive = false;
  const malformed = makeRef("node", { x: 10, y: 10, width: 20, height: 20 });
  const result = await annotateScreenshot({
    jpeg: makeJpeg(100, 100),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport: { x: 0, y: 0, width: 100, height: 100 },
    refs: [
      makeRef("@e1", { x: 10, y: 10, width: 20, height: 20 }, false),
      nonInteractive,
      malformed,
      makeRef("@e3", { x: 200, y: 200, width: 20, height: 20 }),
      makeRef("@e4", { x: 10, y: 10, width: 20, height: 20 }, true, "generic"),
    ],
  });

  assert.deepEqual(result.annotations, []);
  assert.equal(result.width, 100);
  assert.equal(result.height, 100);
});

test("annotateScreenshot removes generic and duplicate parent-child boxes", async () => {
  const parent = makeRef("@e2", { x: 10, y: 10, width: 60, height: 30 });
  const duplicateChild = makeRef("@e3", { x: 10, y: 10, width: 60, height: 30 });
  duplicateChild.parentRef = parent.ref;
  const nestedAction = makeRef("@e4", { x: 50, y: 15, width: 15, height: 15 });
  nestedAction.parentRef = parent.ref;
  const generic = makeRef("@e1", { x: 0, y: 0, width: 100, height: 100 }, true, "generic");
  const scroll = makeRef("@e5", { x: 0, y: 0, width: 100, height: 100 }, true, "scrollable");
  scroll.flags.scrollable = true;

  const result = await annotateScreenshot({
    jpeg: makeJpeg(100, 100),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport: { x: 0, y: 0, width: 100, height: 100 },
    refs: [generic, parent, duplicateChild, nestedAction, scroll],
  });

  assert.deepEqual(result.annotations.map(annotation => annotation.ref), ["@e2", "@e4", "@e5"]);
});

test("annotateScreenshot uses distinct colors for meaningful overlapping targets", async () => {
  const result = await annotateScreenshot({
    jpeg: makeJpeg(100, 100),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport: { x: 0, y: 0, width: 100, height: 100 },
    refs: [
      makeRef("@e1", { x: 10, y: 10, width: 80, height: 80 }),
      makeRef("@e2", { x: 30, y: 30, width: 40, height: 40 }),
    ],
  });
  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  const [firstRed, firstGreen] = pixel(decoded, 10, 50);
  const [secondRed, secondGreen, secondBlue] = pixel(decoded, 30, 50);

  assert.ok(firstRed > firstGreen + 60, "the first target should use the default magenta border");
  assert.ok(secondBlue > secondRed + 80, "the overlapping target should switch to a blue border");
  assert.ok(secondBlue > secondGreen + 30);
});

test("annotateScreenshot renders viewport-sized scroll containers as badge-only", async () => {
  const scroll = makeRef("@e1", { x: 0, y: 0, width: 100, height: 100 }, true, "scrollable");
  scroll.flags.scrollable = true;
  const result = await annotateScreenshot({
    jpeg: makeJpeg(300, 300),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport: { x: 0, y: 0, width: 100, height: 100 },
    refs: [scroll],
  });
  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  const [red, green, blue] = pixel(decoded, 1, 150);

  assert.ok(Math.abs(red - green) < 20 && Math.abs(red - blue) < 20, "the full viewport must not get a border");
  assert.deepEqual(result.annotations.map(annotation => annotation.ref), ["@e1"]);
});

test("annotateScreenshot caps high-DPR label size", async () => {
  const result = await annotateScreenshot({
    jpeg: makeJpeg(300, 300),
    frame: { x: 0, y: 0, width: 100, height: 100 },
    viewport: { x: 0, y: 0, width: 100, height: 100 },
    refs: [makeRef("@e1", { x: 30, y: 50, width: 40, height: 20 })],
  });
  const decoded = jpeg.decode(result.jpeg, { useTArray: true, formatAsRGBA: true });
  let firstColoredRow = Number.POSITIVE_INFINITY;
  for (let y = 0; y < 150; y += 1) {
    for (let x = 0; x < decoded.width; x += 1) {
      const [red, green, blue] = pixel(decoded, x, y);
      if (red > 150 && red > green + 50 && red > blue + 20) {
        firstColoredRow = Math.min(firstColoredRow, y);
      }
    }
  }

  assert.ok(firstColoredRow >= 116, `the capped label should start near y=122, got y=${firstColoredRow}`);
});

test("annotateScreenshot rejects invalid viewport and image input", async () => {
  await assert.rejects(
    () =>
      annotateScreenshot({
        jpeg: makeJpeg(10, 10),
        frame: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { x: 0, y: 0, width: 0, height: 10 },
        refs: [],
      }),
    ScreenshotAnnotationError,
  );
  await assert.rejects(
    () =>
      annotateScreenshot({
        jpeg: Buffer.from("not a jpeg"),
        frame: { x: 0, y: 0, width: 10, height: 10 },
        viewport: { x: 0, y: 0, width: 10, height: 10 },
        refs: [],
      }),
    /not a decodable JPEG/u,
  );
  await assert.rejects(
    () =>
      annotateScreenshot({
        jpeg: makeJpeg(100, 200),
        frame: { x: 0, y: 0, width: 100, height: 100 },
        viewport: { x: 0, y: 0, width: 100, height: 100 },
        refs: [],
      }),
    /does not match the captured JPEG aspect ratio/u,
  );
});

test("the annotation worker preserves scroll clips, action roles and the caller's input across jobs", async t => {
  const queue = new AnnotationWorker();
  t.after(() => queue.close());
  const viewport = { x: 0, y: 0, width: 100, height: 100 };
  const refs = buildRefs({
    nodeId: 1,
    localName: "scroll-view",
    box_model: { content: quad(20, 20, 40, 40) },
    children: [
      { nodeId: 2, localName: "view", attributes: ["bindtap", "tap"], box_model: { content: quad(10, 25, 30, 20) } },
      { nodeId: 3, localName: "view", box_model: { content: quad(30, 30, 10, 10) } },
    ],
  }, viewport);
  const input = { jpeg: makeJpeg(100, 100), refs, viewport, frame: viewport };
  const expected = await annotateScreenshot(input);
  assert.deepEqual(expected.annotations.find(item => item.ref === "@e2")?.box, { x: 20, y: 25, width: 20, height: 20 });
  const workers: Worker[] = [];
  const record = (worker: Worker) => workers.push(worker);
  process.on("worker", record);
  t.after(() => {
    process.off("worker", record);
  });
  const signal = new AbortController().signal;
  const first = queue.annotate(input, signal);
  const bad = queue.annotate({ ...input, jpeg: Buffer.from("bad") }, signal);
  const last = queue.annotate(input, signal);
  await assert.rejects(bad, ScreenshotAnnotationError);
  assert.deepEqual(await first, expected);
  assert.deepEqual(await last, expected);
  assert.equal(workers.length, 1);
  assert.ok(input.jpeg.length);
});

test("aborting a queued or running annotation only cancels that job and frees capacity", async t => {
  const queue = new AnnotationWorker();
  t.after(() => queue.close());
  const viewport = { x: 0, y: 0, width: 20, height: 20 };
  const input = { jpeg: makeJpeg(20, 20), refs: [], frame: viewport, viewport };
  const running = new AbortController();
  const waiting = new AbortController();
  const signal = new AbortController().signal;
  const first = queue.annotate(input, running.signal);
  const second = queue.annotate(input, waiting.signal);
  const next = queue.annotate(input, signal);
  const last = queue.annotate(input, signal);
  await assert.rejects(queue.annotate(input, signal), /busy/);
  waiting.abort(new Error("cancel queued"));
  running.abort(new Error("cancel running"));
  await assert.rejects(first, /cancel running/);
  await assert.rejects(second, /cancel queued/);
  await assert.rejects(queue.annotate(input, waiting.signal), /cancel queued/);
  assert.deepEqual(await next, await last);
});

test("worker exit rejects the current annotation, replaces the worker and drains on close", async t => {
  const queue = new AnnotationWorker();
  t.after(() => queue.close());
  const frame = { x: 0, y: 0, width: 20, height: 20 };
  const input = { jpeg: makeJpeg(20, 20), refs: [], frame, viewport: frame };
  const signal = new AbortController().signal;
  process.once("worker", worker => {
    void worker.terminate();
  });
  const first = queue.annotate(input, signal);
  const second = queue.annotate(input, signal);
  await assert.rejects(first, /exited/);
  const recovered = await second;
  assert.equal(recovered.width, 20);
  const pending = [queue.annotate(input, signal), queue.annotate(input, signal)];
  const cleanup = queue.close();
  await Promise.all(pending.map(job => assert.rejects(job, /closed/)));
  await cleanup;
  await assert.rejects(queue.annotate(input, signal), /closed/);
});

test("cancelling a queued annotation frees its slot before the running job completes", async t => {
  const queue = new AnnotationWorker();
  t.after(() => queue.close());
  const frame = { x: 0, y: 0, width: 20, height: 20 };
  const input = { jpeg: makeJpeg(20, 20), refs: [], frame, viewport: frame };
  const signal = new AbortController().signal;
  const waiting = new AbortController();
  const first = queue.annotate(input, signal);
  const cancelled = queue.annotate(input, waiting.signal);
  const second = queue.annotate(input, signal);
  const third = queue.annotate(input, signal);
  waiting.abort(new Error("cancel queued"));
  await assert.rejects(cancelled, /cancel queued/);
  const replacement = queue.annotate(input, signal);
  const images = await Promise.all([first, second, third, replacement]);
  for (const image of images) assert.equal(image.width, 20);
});

test("queued annotations recover from two consecutive worker exits", { timeout: 5000 }, async t => {
  const queue = new AnnotationWorker();
  let started = 0;
  const terminate = (worker: Worker) => {
    if (++started <= 2) void worker.terminate();
  };
  process.on("worker", terminate);
  t.after(() => {
    process.off("worker", terminate);
    return queue.close();
  });
  const frame = { x: 0, y: 0, width: 20, height: 20 };
  const input = { jpeg: makeJpeg(20, 20), refs: [], frame, viewport: frame };
  const signal = new AbortController().signal;
  const first = assert.rejects(queue.annotate(input, signal), /exited/);
  const second = assert.rejects(queue.annotate(input, signal), /exited/);
  const last = queue.annotate(input, signal);
  const [, , image] = await Promise.all([first, second, last]);
  assert.equal(image.width, 20);
});
