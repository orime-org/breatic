// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a late media read writes into a canvas document (inner#2379): the size,
 * length and cover that the nodes holding the file lack, and nothing a node
 * already has. Such a write is nobody's edit of the Project.
 */

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import { CANVAS_NODES_KEY, type AssetMediaFacts } from "@breatic/shared";
import { fillAssetMedia, isAssetMediaFill, markAssetMediaFill } from "@collab/services/asset-media.js";

const FILE = "https://cdn.example/video/1.mp4";
const FACTS: AssetMediaFacts = { coverUrl: "https://cdn.example/video/1_cover.png", width: 1920, height: 1080, duration: 12.5 };
const FILLED = { coverUrl: FACTS.coverUrl, mediaWidth: 1920, mediaHeight: 1080, duration: 12.5 };

/**
 * A canvas document holding nodes with the given data.
 * @param nodes - Node id to its data.
 * @returns The document.
 */
function canvas(nodes: Record<string, Record<string, unknown>>): Y.Doc {
  const doc = new Y.Doc();
  for (const [id, fields] of Object.entries(nodes)) {
    const node = new Y.Map<unknown>();
    node.set("type", "video");
    node.set("data", new Y.Map(Object.entries(fields)));
    doc.getMap(CANVAS_NODES_KEY).set(id, node);
  }
  return doc;
}

/**
 * A node's data as plain values.
 * @param doc - The document.
 * @param id - The node.
 * @returns The data.
 */
function dataOf(doc: Y.Doc, id: string): Record<string, unknown> {
  return ((doc.getMap(CANVAS_NODES_KEY).get(id) as Y.Map<unknown>).get("data") as Y.Map<unknown>).toJSON();
}

/**
 * A done cell of a run that made several results.
 * @param content - Its address.
 * @param width - Its width, null when unknown.
 * @returns The cell.
 */
function cell(content: string, width: number | null = null): unknown {
  return { status: "done", result: { content, coverUrl: null, width, height: null, duration: null, mimeType: "video/mp4", size: 5 } };
}

describe("filling a late read into a canvas", () => {
  it("fills every node holding the file and leaves nodes holding another one alone", () => {
    const doc = canvas({ a: { content: FILE }, b: { content: FILE, name: "copy" }, c: { content: "https://cdn.example/other.mp4" }, d: {} });

    fillAssetMedia(doc, { content: FILE, media: FACTS });

    expect(dataOf(doc, "a")).toEqual({ content: FILE, ...FILLED });
    expect(dataOf(doc, "b")).toEqual({ content: FILE, name: "copy", ...FILLED });
    expect(dataOf(doc, "c")).toEqual({ content: "https://cdn.example/other.mp4" });
    expect(dataOf(doc, "d")).toEqual({});
  });

  it("fills the matching cells of a run that made several results, whichever one the node shows", () => {
    const failed = { status: "failed", reason: "refused" };
    const doc = canvas({ a: { content: "https://cdn.example/other.mp4", results: [cell("https://cdn.example/other.mp4"), failed, cell(FILE, 640)] } });

    fillAssetMedia(doc, { content: FILE, media: FACTS });

    const results = dataOf(doc, "a").results as Array<{ result?: Record<string, unknown> }>;
    expect(results[0]).toEqual(cell("https://cdn.example/other.mp4"));
    expect(results[1]).toEqual(failed);
    expect(results[2]!.result).toMatchObject({ content: FILE, coverUrl: FACTS.coverUrl, width: 640, height: 1080, duration: 12.5, size: 5 });
    expect(dataOf(doc, "a")).not.toHaveProperty("mediaWidth");
  });

  it("fills the slots and the mini-tool inputs that took the file, on nodes holding something else", () => {
    const doc = canvas({ a: { sourceVideo: { url: FILE }, refAudio: { url: "https://cdn.example/voice.mp3" }, "miniToolDraft:video.lip-sync": { revision: "r1", inputs: [{ inputId: "i", url: FILE }] } } });

    fillAssetMedia(doc, { content: FILE, media: FACTS });

    expect(dataOf(doc, "a")).toEqual({
      sourceVideo: { url: FILE, cover: FACTS.coverUrl, duration: 12.5 },
      refAudio: { url: "https://cdn.example/voice.mp3" },
      "miniToolDraft:video.lip-sync": { revision: "r1", inputs: [{ inputId: "i", url: FILE, cover: FACTS.coverUrl, mediaInfo: { width: 1920, height: 1080, duration: 12.5 } }] },
    });
  });

  it("writes nothing the second time, nor when the read found nothing", () => {
    const doc = canvas({ a: { content: FILE, results: [cell(FILE)] } });
    fillAssetMedia(doc, { content: FILE, media: { coverUrl: null, width: null, height: null, duration: null } });
    expect(dataOf(doc, "a")).toEqual({ content: FILE, results: [cell(FILE)] });
    fillAssetMedia(doc, { content: FILE, media: FACTS });
    let updates = 0;
    doc.on("update", () => { updates += 1; });

    fillAssetMedia(doc, { content: FILE, media: FACTS });

    expect(updates).toBe(0);
  });

  it("never changes a value a node has, whatever it holds and however often the event comes", () => {
    const field = fc.option(fc.integer({ min: 1, max: 9 }), { nil: null });
    fc.assert(fc.property(
      fc.record({ coverUrl: fc.option(fc.constant("own.png"), { nil: null }), mediaWidth: field, mediaHeight: field, duration: field }, { requiredKeys: [] }),
      fc.integer({ min: 1, max: 3 }),
      (own, times) => {
        const doc = canvas({ a: { content: FILE, ...own } });
        for (let i = 0; i < times; i++) fillAssetMedia(doc, { content: FILE, media: FACTS });
        const after = dataOf(doc, "a");
        for (const [key, value] of Object.entries(FILLED)) {
          expect(after[key]).toBe((own as Record<string, unknown>)[key] ?? value);
        }
      },
    ));
  });
});

/**
 * Whether each update of a document counts as a fill.
 * @param doc - The document.
 * @param change - What changes it.
 * @returns The verdicts, one per update.
 */
function verdicts(doc: Y.Doc, change: () => void): boolean[] {
  const seen: boolean[] = [];
  doc.on("update", (_update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
    seen.push(isAssetMediaFill(transaction));
  });
  change();
  return seen;
}

describe("telling such a write from an edit", () => {
  it("knows the transaction marked as one, from inside the transaction it is part of", () => {
    const doc = canvas({ a: { content: FILE, sourceVideo: { url: FILE } } });
    expect(verdicts(doc, () => doc.transact(() => {
      markAssetMediaFill(doc);
      fillAssetMedia(doc, { content: FILE, media: FACTS });
    }))).toEqual([true]);
  });

  it("takes everything else for an edit, a user's pick into a slot included", () => {
    const doc = canvas({ a: { content: FILE } });
    const data = (doc.getMap(CANVAS_NODES_KEY).get("a") as Y.Map<unknown>).get("data") as Y.Map<unknown>;
    expect(verdicts(doc, () => {
      doc.transact(() => { markAssetMediaFill(doc); fillAssetMedia(doc, { content: FILE, media: FACTS }); });
      data.set("sourceVideo", { url: FILE, duration: 12.5 });
      data.set("duration", 3);
    })).toEqual([true, false, false]);
  });
});
