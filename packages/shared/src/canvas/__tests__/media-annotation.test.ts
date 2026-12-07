// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  MEDIA_ANNOTATION_NODE_TYPES,
  MEDIA_ANNOTATION_THREADS_KEY,
  isMediaAnnotationNodeType,
  readMediaAnnotationAnchor,
  type MediaAnnotationAnchor,
} from "@shared/canvas/media-annotation.js";

const MEDIA = "https://cdn.example/a.png";

/**
 * Thread metadata holding an anchor, as the store writes it.
 * @param anchor - The anchor.
 * @returns The metadata.
 */
const meta = (anchor: unknown): unknown => ({ mediaAnchor: anchor });

const base: MediaAnnotationAnchor = { media: MEDIA, time: null, frame: null, pin: null, marks: [] };
const rect = { id: "m1", kind: "rect", color: "#dc3e42", size: 4, x: 0.1, y: 0.2, w: 0.3, h: 0.1 } as const;

describe("media annotation constants", () => {
  it("names the node data key and the three media node types", () => {
    expect(MEDIA_ANNOTATION_THREADS_KEY).toBe("annotationThreads");
    expect([...MEDIA_ANNOTATION_NODE_TYPES]).toEqual(["image", "video", "audio"]);
    expect(isMediaAnnotationNodeType("video")).toBe(true);
    expect(isMediaAnnotationNodeType("text")).toBe(false);
    expect(isMediaAnnotationNodeType("annotation")).toBe(false);
  });
});

describe("readMediaAnnotationAnchor", () => {
  it("reads an image pin and an image drawing", () => {
    expect(readMediaAnnotationAnchor(meta({ ...base, pin: { x: 0.5, y: 0.5 } }), "image")).toEqual({ ...base, pin: { x: 0.5, y: 0.5 } });
    expect(readMediaAnnotationAnchor(meta({ ...base, marks: [rect] }), "image")?.marks).toEqual([rect]);
  });

  it("reads a whole-media note on every kind", () => {
    for (const kind of MEDIA_ANNOTATION_NODE_TYPES) expect(readMediaAnnotationAnchor(meta(base), kind)).toEqual(base);
  });

  it("reads a video point, a range and a pin on its frame", () => {
    const point = { ...base, time: { start: 3.2, end: 3.2 } };
    const range = { ...base, time: { start: 12, end: 16.5 } };
    const pinned = { ...base, time: { start: 3.2, end: 3.2 }, frame: 3.2, pin: { x: 0.78, y: 0.2 } };
    expect(readMediaAnnotationAnchor(meta(point), "video")).toEqual(point);
    expect(readMediaAnnotationAnchor(meta(range), "video")).toEqual(range);
    expect(readMediaAnnotationAnchor(meta(pinned), "video")).toEqual(pinned);
  });

  it("reads an audio point and range", () => {
    expect(readMediaAnnotationAnchor(meta({ ...base, time: { start: 1.36, end: 1.36 } }), "audio")?.time).toEqual({ start: 1.36, end: 1.36 });
    expect(readMediaAnnotationAnchor(meta({ ...base, time: { start: 31, end: 44.5 } }), "audio")?.time).toEqual({ start: 31, end: 44.5 });
  });

  it("refuses what a kind cannot hold", () => {
    // An image has no time and no frame.
    expect(readMediaAnnotationAnchor(meta({ ...base, time: { start: 1, end: 1 } }), "image")).toBeNull();
    expect(readMediaAnnotationAnchor(meta({ ...base, frame: 1, pin: { x: 0, y: 0 } }), "image")).toBeNull();
    // Audio has no picture.
    expect(readMediaAnnotationAnchor(meta({ ...base, pin: { x: 0, y: 0 } }), "audio")).toBeNull();
    expect(readMediaAnnotationAnchor(meta({ ...base, marks: [rect] }), "audio")).toBeNull();
    expect(readMediaAnnotationAnchor(meta({ ...base, frame: 2 }), "audio")).toBeNull();
    // A video pin or drawing belongs to a frame, and a frame belongs to a pin or drawing.
    expect(readMediaAnnotationAnchor(meta({ ...base, pin: { x: 0, y: 0 } }), "video")).toBeNull();
    expect(readMediaAnnotationAnchor(meta({ ...base, marks: [rect] }), "video")).toBeNull();
    expect(readMediaAnnotationAnchor(meta({ ...base, frame: 2 }), "video")).toBeNull();
  });

  it("refuses malformed anchors", () => {
    const bad: unknown[] = [
      undefined,
      null,
      "x",
      { ...base, media: "" },
      { ...base, time: { start: 5, end: 4 } },
      { ...base, time: { start: -1, end: 1 } },
      { ...base, time: { start: 0, end: Number.POSITIVE_INFINITY } },
      { ...base, pin: { x: 1.2, y: 0 } },
      { ...base, pin: { x: 0, y: -0.1 } },
      { ...base, marks: [{ ...rect, kind: "star" }] },
      { ...base, marks: [{ ...rect, x: Number.NaN }] },
      { ...base, extra: 1 },
    ];
    for (const anchor of bad) expect(readMediaAnnotationAnchor(meta(anchor), "image")).toBeNull();
    expect(readMediaAnnotationAnchor(undefined, "image")).toBeNull();
    expect(readMediaAnnotationAnchor({}, "image")).toBeNull();
  });

  it("reads back every drawing kind the markup tools make", () => {
    const marks = [
      { id: "a", kind: "arrow", color: "#000", size: 4, x1: 0, y1: 0, x2: 1, y2: 1 },
      { id: "b", kind: "line", color: "#000", size: 4, x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.4 },
      rect,
      { id: "c", kind: "ellipse", color: "#000", size: 4, x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      { id: "d", kind: "pen", color: "#000", size: 4, points: [[0.1, 0.1], [0.2, 0.3]] },
      { id: "e", kind: "text", color: "#000", size: 20, x: 0.4, y: 0.4, text: "here" },
    ];
    expect(readMediaAnnotationAnchor(meta({ ...base, marks }), "image")?.marks).toEqual(marks);
  });

  it("keeps a valid video anchor intact through a round trip (property)", () => {
    const unit = fc.double({ min: 0, max: 1, noNaN: true });
    fc.assert(
      fc.property(fc.double({ min: 0, max: 3600, noNaN: true }), fc.double({ min: 0, max: 3600, noNaN: true }), unit, unit, (a, b, x, y) => {
        const start = Math.min(a, b);
        const end = Math.max(a, b);
        const anchor = { ...base, time: { start, end }, frame: start, pin: { x, y } };
        expect(readMediaAnnotationAnchor(JSON.parse(JSON.stringify(meta(anchor))), "video")).toEqual(anchor);
      }),
    );
  });
});
