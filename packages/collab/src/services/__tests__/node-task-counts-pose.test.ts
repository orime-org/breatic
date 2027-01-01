// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A pose image landing on its node (inner#1827, design 5.6): its figures are written beside its content, and any other
 * picture that lands takes them away, so the panel and the words sent with the picture never describe another one.
 */

import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import type { NodeTaskResult, PoseScene } from "@breatic/shared";
import { applyNodeTaskCounts } from "@collab/services/node-task-counts.js";

const DONE = { running: 0, done: 1, failed: 0, expired: 0 };
const POSE: PoseScene = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: "dog", facing: "right", preset: "stand", build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };

/** A doc holding one image node, and the node's data. */
function docWithNode(): { doc: Y.Doc; data: Y.Map<unknown> } {
  const doc = new Y.Doc();
  const node = new Y.Map<unknown>();
  const data = new Y.Map<unknown>();
  node.set("type", "image");
  node.set("data", data);
  doc.getMap("nodesMap").set("n1", node);
  return { doc, data };
}

/** A picture that lands, with its figures when it is a pose image. */
function picture(name: string, pose?: PoseScene): NodeTaskResult {
  return { content: `https://example.invalid/${name}.png`, coverUrl: null, width: 1024, height: 1024, duration: null, mimeType: "image/png", size: 1, ...(pose && { pose }) };
}

describe("a pose image lands", () => {
  it("writes the figures beside its content", () => {
    const { doc, data } = docWithNode();
    applyNodeTaskCounts(doc, { nodeId: "n1", counts: DONE, result: picture("pose", POSE) }, { version: "1700-1", countsVersion: undefined });
    expect(data.get("content")).toBe("https://example.invalid/pose.png");
    expect(data.get("pose")).toEqual(POSE);
  });

  it("takes the figures away when another picture lands, and leaves them when only counts arrive", () => {
    const { doc, data } = docWithNode();
    let held = applyNodeTaskCounts(doc, { nodeId: "n1", counts: DONE, result: picture("pose", POSE) }, { version: "1700-1", countsVersion: undefined });
    held = applyNodeTaskCounts(doc, { nodeId: "n1", counts: { ...DONE, running: 1 } }, { version: "1700-2", countsVersion: held });
    expect(data.get("pose")).toEqual(POSE);
    applyNodeTaskCounts(doc, { nodeId: "n1", counts: { ...DONE, done: 2 }, result: picture("other") }, { version: "1700-3", countsVersion: held });
    expect(data.has("pose")).toBe(false);
  });
});
