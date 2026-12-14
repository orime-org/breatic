// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Seedance 2.5 draft landing on its node (inner#2410, design 5.3 and 6).
 *
 * A result that is a draft carries `draft = { taskId, resultIndex, createdAt, duration, aspectRatio, videoSeconds }`.
 * When a result lands, collab writes `data.draft` from the result the node now shows, and deletes it when that result
 * is no draft: the node's badge and its "make the final" strip read that one field. The cells of a run of several
 * keep each result's own draft. The invariant (design 6.5): whenever `data.draft` is present, the node's content is
 * exactly the draft result it names, and whenever the shown result is a draft, `data.draft` names it.
 */

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import type { NodeResultCell, NodeTaskResult } from "@breatic/shared";
import { applyNodeTaskCounts } from "@collab/services/node-task-counts.js";

const DONE = { running: 0, done: 1, failed: 0, expired: 0 };

/** What a draft result carries about itself (design 5.3); never its reference. */
interface DraftInfo {
  taskId: string;
  resultIndex: number;
  createdAt: number;
  duration: number;
  aspectRatio: string;
  videoSeconds: number;
}

/**
 * A doc holding one video node, shaped as the canvas stores it.
 * @param nodeId - The node id.
 * @returns The doc and the node's data map.
 */
function docWithNode(nodeId: string): { doc: Y.Doc; data: Y.Map<unknown> } {
  const doc = new Y.Doc();
  const node = new Y.Map<unknown>();
  const data = new Y.Map<unknown>();
  node.set("type", "video");
  node.set("data", data);
  doc.getMap("nodesMap").set(nodeId, node);
  return { doc, data };
}

/**
 * The draft info of one result.
 * @param taskId - The draft task.
 * @param resultIndex - Its place in the run.
 * @returns The info.
 */
function info(taskId: string, resultIndex: number): DraftInfo {
  return { taskId, resultIndex, createdAt: 1_765_000_000_000, duration: 8, aspectRatio: "9:16", videoSeconds: 0 };
}

/**
 * One done video result, a draft when `draft` is given.
 * @param content - The result's address.
 * @param draft - Its draft info, if it is a draft.
 * @returns The result.
 */
function video(content: string, draft?: DraftInfo): NodeTaskResult {
  const result = { content, coverUrl: `${content}.jpg`, width: 854, height: 480, duration: 8, mimeType: "video/mp4", size: 2048 };
  return (draft === undefined ? result : { ...result, draft }) as NodeTaskResult;
}

/**
 * The event a run of several results settles with: `result` is its first done cell.
 * @param nodeId - The node.
 * @param results - The run's cells.
 * @returns The event as applyNodeTaskCounts reads it.
 */
function severalEvent(nodeId: string, results: NodeResultCell[]): Parameters<typeof applyNodeTaskCounts>[1] {
  const first = results.find((cell) => cell.status === "done");
  return { nodeId, counts: DONE, ...(first?.status === "done" && { result: first.result }), results };
}

describe("a single draft result lands", () => {
  it("writes data.draft from the result, beside its content", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const draft = info("task-a", 0);

    applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/a.mp4", draft) }, { version: "1700-1", countsVersion: undefined });

    expect(data.get("content")).toBe("https://example.invalid/a.mp4");
    expect(data.get("draft")).toEqual(draft);
  });

  it("replaces the draft an earlier draft left with the new one", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const held = applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/a.mp4", info("task-a", 0)) }, { version: "1700-1", countsVersion: undefined });

    applyNodeTaskCounts(doc, { nodeId, counts: { ...DONE, done: 2 }, result: video("https://example.invalid/b.mp4", info("task-b", 0)) }, { version: "1700-2", countsVersion: held });

    expect(data.get("content")).toBe("https://example.invalid/b.mp4");
    expect(data.get("draft")).toEqual(info("task-b", 0));
  });
});

describe("a result that is no draft lands", () => {
  it("deletes the data.draft the previous draft left (the final, or any other result, takes its place)", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    data.set("content", "https://example.invalid/draft.mp4");
    data.set("draft", info("task-a", 0));

    applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/final.mp4") }, { version: "1700-1", countsVersion: undefined });

    expect(data.get("content")).toBe("https://example.invalid/final.mp4");
    expect(data.has("draft")).toBe(false);
  });

  it("leaves data.draft alone when the event carries counts only", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const held = applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/a.mp4", info("task-a", 0)) }, { version: "1700-1", countsVersion: undefined });

    applyNodeTaskCounts(doc, { nodeId, counts: { running: 1, done: 1, failed: 0, expired: 0 } }, { version: "1700-2", countsVersion: held });

    expect(data.get("draft")).toEqual(info("task-a", 0));
  });

  it("leaves a newer draft alone when an older plain result arrives after it", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const held = applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/new.mp4", info("task-new", 0)) }, { version: "1700-9", countsVersion: undefined });

    applyNodeTaskCounts(doc, { nodeId, counts: DONE, result: video("https://example.invalid/old.mp4") }, { version: "1700-3", countsVersion: held });

    expect(data.get("content")).toBe("https://example.invalid/new.mp4");
    expect(data.get("draft")).toEqual(info("task-new", 0));
  });
});

describe("a run of several draft results lands", () => {
  it("keeps each cell's own draft and writes data.draft from the cell the node shows", () => {
    const nodeId = crypto.randomUUID();
    const { doc, data } = docWithNode(nodeId);
    const results: NodeResultCell[] = [
      { status: "failed", reason: "The model refused the prompt." },
      { status: "done", result: video("https://example.invalid/b.mp4", info("task-r", 1)) },
      { status: "done", result: video("https://example.invalid/c.mp4", info("task-r", 2)) },
    ];

    applyNodeTaskCounts(doc, severalEvent(nodeId, results), { version: "1700-1", countsVersion: undefined });

    expect(data.get("selectedResult")).toBe(1);
    expect(data.get("results")).toEqual(results);
    expect((data.get("results") as NodeResultCell[]).map((cell) => (cell.status === "done" ? (cell.result as { draft?: DraftInfo }).draft : null)))
      .toEqual([null, info("task-r", 1), info("task-r", 2)]);
    expect(data.get("content")).toBe("https://example.invalid/b.mp4");
    expect(data.get("draft")).toEqual(info("task-r", 1));
  });

  it("writes data.draft and the cells in the same one transaction", () => {
    const nodeId = crypto.randomUUID();
    const { doc } = docWithNode(nodeId);
    const seen: unknown[] = [];
    doc.on("afterTransaction", () => {
      const data = (doc.getMap("nodesMap").get(nodeId) as Y.Map<unknown>).get("data") as Y.Map<unknown>;
      seen.push([data.get("content"), data.get("draft")]);
    });

    applyNodeTaskCounts(
      doc,
      severalEvent(nodeId, [
        { status: "done", result: video("https://example.invalid/a.mp4", info("task-r", 0)) },
        { status: "done", result: video("https://example.invalid/b.mp4", info("task-r", 1)) },
      ]),
      { version: "1700-1", countsVersion: undefined },
    );

    expect(seen).toEqual([["https://example.invalid/a.mp4", info("task-r", 0)]]);
  });
});

/** One landing in a random sequence: a run of one or of two results, each a draft or not, at a version. */
interface Landing {
  version: number;
  cells: Array<{ ok: boolean; draft: boolean }>;
}

const landingArb: fc.Arbitrary<Landing> = fc.record({
  version: fc.integer({ min: 1, max: 40 }),
  cells: fc.oneof(
    fc.array(fc.record({ ok: fc.constant(true), draft: fc.boolean() }), { minLength: 1, maxLength: 1 }),
    fc.array(fc.record({ ok: fc.boolean(), draft: fc.boolean() }), { minLength: 2, maxLength: 4 }),
  ),
});

describe("property: data.draft names exactly the draft the node shows (critical path, Yjs, design 6.5)", () => {
  it("holds after every landing of any sequence, in any version order", () => {
    fc.assert(
      fc.property(fc.array(landingArb, { minLength: 1, maxLength: 8 }), (landings) => {
        const nodeId = "n1";
        const { doc, data } = docWithNode(nodeId);
        /** The content of every draft ever sent, by `taskId:resultIndex`. */
        const draftContent = new Map<string, string>();
        /** Whether each content address that landed is a draft, by address. */
        const isDraft = new Map<string, DraftInfo | undefined>();
        let held: string | undefined;
        landings.forEach((landing, run) => {
          const taskId = `task-${String(run)}`;
          const cells: NodeResultCell[] = landing.cells.map((cell, index) => {
            if (!cell.ok) return { status: "failed", reason: "Timed out." };
            const content = `https://example.invalid/${taskId}/${String(index)}.mp4`;
            const draft = cell.draft ? info(taskId, index) : undefined;
            if (draft !== undefined) draftContent.set(`${taskId}:${String(index)}`, content);
            isDraft.set(content, draft);
            return { status: "done", result: video(content, draft) };
          });
          if (!cells.some((cell) => cell.status === "done")) return;
          const event = cells.length === 1 && cells[0]?.status === "done"
            ? { nodeId, counts: DONE, result: cells[0].result }
            : severalEvent(nodeId, cells);
          held = applyNodeTaskCounts(doc, event, { version: `1700-${String(landing.version)}`, countsVersion: held });

          const content = data.get("content") as string | undefined;
          const draft = data.get("draft") as DraftInfo | undefined;
          if (draft !== undefined) {
            expect(content).toBe(draftContent.get(`${draft.taskId}:${String(draft.resultIndex)}`));
          }
          if (content !== undefined) {
            expect(draft).toEqual(isDraft.get(content));
          }
        });
      }),
    );
  });
});
