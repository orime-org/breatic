// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A run that made several results lands them all on its node (inner#2037,
 * design 2.2 and 4.1).
 *
 * The event that reaches `done` carries every cell of the run in `results`,
 * each either a done result or a failure with its reason, and `result` is the
 * first done cell, as today. Collab writes the cells into `data.results`, picks
 * the first done cell as `data.selectedResult`, puts that cell's content and
 * media on the node, and clears the split mark of the previous run. A run of
 * one result carries `result` alone and takes away what an earlier run of
 * several left. The newer-event guard holds for the cells as for the content.
 */

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import type { NodeResultCell, NodeTaskResult } from "@breatic/shared";
import { applyNodeTaskCounts } from "@collab/services/node-task-counts.js";

const DONE = { running: 0, done: 1, failed: 0, expired: 0 };

/**
 * A doc holding one node, shaped as the canvas stores it.
 * @param nodeId - The node id.
 * @param type - The node's modality.
 * @returns The doc and the node's data map.
 */
function docWithNode(nodeId: string, type = "image"): { doc: Y.Doc; data: Y.Map<unknown> } {
  const doc = new Y.Doc();
  const node = new Y.Map<unknown>();
  const data = new Y.Map<unknown>();
  node.set("type", type);
  node.set("data", data);
  doc.getMap("nodesMap").set(nodeId, node);
  return { doc, data };
}

/**
 * One done result with the given content.
 * @param content - The result's address.
 * @returns The result.
 */
function media(content: string): NodeTaskResult {
  return { content, coverUrl: null, width: 1024, height: 768, duration: null, mimeType: "image/png", size: 2048 };
}

/**
 * A done cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  return { status: "done", result: media(content) };
}

/**
 * A failed cell.
 * @param reason - Why it failed.
 * @returns The cell.
 */
function failed(reason: string): NodeResultCell {
  return { status: "failed", reason };
}

/**
 * The event a run of several results settles with: `result` is its first done cell.
 * @param nodeId - The node.
 * @param results - The run's cells.
 * @returns The event as applyNodeTaskCounts reads it.
 */
function severalEvent(nodeId: string, results: NodeResultCell[]): Parameters<typeof applyNodeTaskCounts>[1] {
  const first = results.find((cell) => cell.status === "done");
  return {
    nodeId,
    counts: DONE,
    ...(first?.status === "done" && { result: first.result }),
    results,
  } as Parameters<typeof applyNodeTaskCounts>[1];
}

describe("a run of several results lands every cell on the node", () => {
  it("writes the cells, selects the first one and shows its content and media", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const results = [done("https://example.invalid/a.png"), done("https://example.invalid/b.png")];

    applyNodeTaskCounts(doc, severalEvent(nodeId, results), { version: "1700-1", countsVersion: undefined });

    expect(data.get("results")).toEqual(results);
    expect(data.get("selectedResult")).toBe(0);
    expect(data.get("content")).toBe("https://example.invalid/a.png");
    expect(data.get("mediaWidth")).toBe(1024);
    expect(data.get("mediaHeight")).toBe(768);
  });

  it("selects the first done cell when the cells before it failed", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const results = [
      failed("The model refused the prompt."),
      failed("Timed out."),
      done("https://example.invalid/c.png"),
      done("https://example.invalid/d.png"),
    ];

    applyNodeTaskCounts(doc, severalEvent(nodeId, results), { version: "1700-1", countsVersion: undefined });

    expect(data.get("selectedResult")).toBe(2);
    expect(data.get("content")).toBe("https://example.invalid/c.png");
    expect(data.get("results")).toEqual(results);
  });

  it("clears the split mark the previous run left", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    data.set("results", [done("https://example.invalid/old-a.png"), done("https://example.invalid/old-b.png")]);
    data.set("selectedResult", 1);
    data.set("resultsSplit", true);
    const results = [done("https://example.invalid/new-a.png"), done("https://example.invalid/new-b.png")];

    applyNodeTaskCounts(doc, severalEvent(nodeId, results), { version: "1700-1", countsVersion: undefined });

    expect(data.has("resultsSplit")).toBe(false);
    expect(data.get("results")).toEqual(results);
    expect(data.get("selectedResult")).toBe(0);
  });

  it("writes the cells and the content in one transaction", () => {
    const nodeId = crypto.randomUUID();
    const { doc } = docWithNode(nodeId);
    let transactions = 0;
    doc.on("afterTransaction", () => {
      transactions += 1;
    });

    applyNodeTaskCounts(
      doc,
      severalEvent(nodeId, [done("https://example.invalid/a.png"), done("https://example.invalid/b.png")]),
      { version: "1700-1", countsVersion: undefined },
    );

    const data = (doc.getMap("nodesMap").get(nodeId) as Y.Map<unknown>).get("data") as Y.Map<unknown>;
    expect(transactions).toBe(1);
    expect(data.get("results")).toHaveLength(2);
  });
});

describe("a run of one result takes away what a run of several left", () => {
  it("clears the cells, the selection and the split mark", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    applyNodeTaskCounts(
      doc,
      severalEvent(nodeId, [done("https://example.invalid/a.png"), done("https://example.invalid/b.png")]),
      { version: "1700-1", countsVersion: undefined },
    );
    data.set("selectedResult", 1);
    data.set("resultsSplit", true);
    expect(data.get("results")).toHaveLength(2);

    applyNodeTaskCounts(
      doc,
      { nodeId, counts: { ...DONE, done: 2 }, result: media("https://example.invalid/single.png") },
      { version: "1700-2", countsVersion: "1700-1" },
    );

    expect(data.get("content")).toBe("https://example.invalid/single.png");
    expect(data.has("results")).toBe(false);
    expect(data.has("selectedResult")).toBe(false);
    expect(data.has("resultsSplit")).toBe(false);
  });
});

describe("a run whose every cell failed", () => {
  it("leaves the earlier run's cells, selection and content alone", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const earlier = [done("https://example.invalid/a.png"), done("https://example.invalid/b.png")];
    const held = applyNodeTaskCounts(doc, severalEvent(nodeId, earlier), { version: "1700-1", countsVersion: undefined });
    data.set("selectedResult", 1);

    // The failure transition carries counts only, neither result nor results.
    applyNodeTaskCounts(
      doc,
      { nodeId, counts: { running: 0, done: 1, failed: 1, expired: 0 } },
      { version: "1700-2", countsVersion: held },
    );

    expect(data.get("results")).toEqual(earlier);
    expect(data.get("selectedResult")).toBe(1);
    expect(data.get("content")).toBe("https://example.invalid/a.png");
    expect(data.get("taskCounts")).toEqual({ running: 0, done: 1, failed: 1, expired: 0 });
  });
});

describe("the newer-event guard holds for the cells", () => {
  it("keeps the newer run's cells when an older run's event arrives after it", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const newer = [done("https://example.invalid/new-a.png"), done("https://example.invalid/new-b.png")];
    const older = [done("https://example.invalid/old-a.png"), done("https://example.invalid/old-b.png")];

    const held = applyNodeTaskCounts(doc, severalEvent(nodeId, newer), { version: "1700-7", countsVersion: undefined });
    applyNodeTaskCounts(doc, severalEvent(nodeId, older), { version: "1700-4", countsVersion: held });

    expect(data.get("results")).toEqual(newer);
    expect(data.get("content")).toBe("https://example.invalid/new-a.png");
    expect(data.get("selectedResult")).toBe(0);
  });
});

/** Any cell: done with a unique address, or failed with a reason. */
const cellArb = fc.oneof(
  fc.webUrl().map((url) => ({ status: "done" as const, url })),
  fc.string({ minLength: 1, maxLength: 40 }).map((reason) => ({ status: "failed" as const, reason })),
);

/** A run of 2 or 4 cells with at least one done cell, each done cell's address made unique by its index. */
const runArb = fc
  .oneof(fc.array(cellArb, { minLength: 2, maxLength: 2 }), fc.array(cellArb, { minLength: 4, maxLength: 4 }))
  .filter((cells) => cells.some((cell) => cell.status === "done"))
  .map((cells): NodeResultCell[] =>
    cells.map((cell, index) =>
      cell.status === "done" ? done(`${cell.url}#cell-${String(index)}`) : failed(cell.reason),
    ),
  );

describe("property: any run with a done cell (critical path, Yjs)", () => {
  it("selects the first done cell, shows its content, and lands the same document when applied twice", () => {
    fc.assert(
      fc.property(runArb, (results) => {
        const nodeId = "n1";
        const { doc, data } = docWithNode(nodeId);
        const event = severalEvent(nodeId, results);
        const firstDone = results.findIndex((cell) => cell.status === "done");
        const cell = results[firstDone];

        const held = applyNodeTaskCounts(doc, event, { version: "1700-1", countsVersion: undefined });
        const once = data.toJSON();
        applyNodeTaskCounts(doc, event, { version: "1700-1", countsVersion: held });

        expect(data.get("selectedResult")).toBe(firstDone);
        expect(cell?.status === "done" && data.get("content") === cell.result.content).toBe(true);
        expect(data.get("results")).toEqual(results);
        expect(data.toJSON()).toEqual(once);
      }),
    );
  });
});
