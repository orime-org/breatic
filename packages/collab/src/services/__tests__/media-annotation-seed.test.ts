// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2222 design §3.1: an image, video or audio node saved before annotations existed gets an
 * empty `annotationThreads` map when collab loads its canvas document, before any client syncs, so
 * two people writing the first thread on it never race to create the map (#1880). A node that has
 * one keeps it; other kinds get none. It runs under a per-document lock and reads the stored state
 * again under the lock, the way `template-style-upgrade.ts` does.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY } from "@breatic/shared";

import { ON_LOAD_UPGRADE_ORIGIN } from "@collab/services/change-tracking.js";
import type { ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

vi.mock("@breatic/core", () => ({ env: { ENV: "test" } }));

/** The module under test. */
interface SeedModule {
  seedMediaAnnotationThreadsOnLoad: (load: ConversionOnLoad) => Promise<number>;
}

let seedModule: Partial<SeedModule> = {};
beforeAll(async () => {
  const path = "@collab/services/media-annotation-seed.js";
  seedModule = (await import(/* @vite-ignore */ path).catch((err: unknown) => {
    if (/Cannot find (module|package)|Failed to load url/.test(String(err))) return {};
    throw err;
  })) as Partial<SeedModule>;
});

/**
 * The upgrade under test.
 * @param load - The document and what it needs.
 * @returns How many nodes it gave a map.
 */
const seed = (load: ConversionOnLoad): Promise<number> => (seedModule.seedMediaAnnotationThreadsOnLoad as SeedModule["seedMediaAnnotationThreadsOnLoad"])(load);

const NAME = "project-p/canvas-s";

/**
 * A canvas document holding nodes as they were stored before annotations.
 * @param nodes - Each node's id, kind and whether it already has a map.
 * @returns The document.
 */
function canvasWith(nodes: { id: string; type: string; seeded?: boolean }[]): Y.Doc {
  const doc = new Y.Doc();
  const map = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  doc.transact(() => {
    for (const { id, type, seeded } of nodes) {
      const node = new Y.Map<unknown>();
      map.set(id, node);
      node.set("id", id);
      node.set("type", type);
      const data = new Y.Map<unknown>();
      node.set("data", data);
      data.set("name", id);
      if (seeded === true) {
        const threads = new Y.Map<unknown>();
        data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
        threads.set("t1", new Y.Map<unknown>());
      }
    }
  });
  return doc;
}

/**
 * The thread map of a node.
 * @param doc - The document.
 * @param id - The node.
 * @returns The map, or undefined.
 */
function threadsOf(doc: Y.Doc, id: string): Y.Map<unknown> | undefined {
  const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(id)?.get("data") as Y.Map<unknown> | undefined;
  const threads = data?.get(MEDIA_ANNOTATION_THREADS_KEY);
  return threads instanceof Y.Map ? threads : undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("seedMediaAnnotationThreadsOnLoad", () => {
  it("gives every old image, video and audio node an empty map and nothing else one", async () => {
    const doc = canvasWith([{ id: "i", type: "image" }, { id: "v", type: "video" }, { id: "a", type: "audio" }, { id: "t", type: "text" }, { id: "n", type: "annotation" }, { id: "g", type: "group" }]);
    expect(await seed({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => null })).toBe(3);
    expect(["i", "v", "a", "t", "n", "g"].filter((id) => threadsOf(doc, id) !== undefined)).toEqual(["i", "v", "a"]);
    expect(threadsOf(doc, "v")?.size).toBe(0);
  });

  it("leaves a node that has a map alone, threads and all", async () => {
    const doc = canvasWith([{ id: "i", type: "image", seeded: true }]);
    const takeLock = vi.fn(async () => true);
    expect(await seed({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);
    expect(threadsOf(doc, "i")?.has("t1")).toBe(true);
    expect(takeLock).not.toHaveBeenCalled();
  });

  it("does nothing while another instance holds the lock", async () => {
    const doc = canvasWith([{ id: "i", type: "image" }]);
    expect(await seed({ documentName: NAME, document: doc, takeLock: async () => false, readStored: async () => null })).toBe(0);
    expect(threadsOf(doc, "i")).toBeUndefined();
  });

  it("takes one lock per document, named after it", async () => {
    const doc = canvasWith([{ id: "i", type: "image" }]);
    const takeLock = vi.fn(async (_key: string) => true);
    await seed({ documentName: NAME, document: doc, takeLock, readStored: async () => null });
    expect(takeLock).toHaveBeenCalledTimes(1);
    expect(takeLock.mock.calls[0]?.[0]).toBe(`test:collab:lock:media-annotation-seed:${NAME}`);
  });

  it("reads the stored state again under the lock and keeps a map another instance already wrote", async () => {
    const doc = canvasWith([{ id: "i", type: "image" }]);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const data = other.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get("i")?.get("data") as Y.Map<unknown>;
    other.transact(() => {
      const threads = new Y.Map<unknown>();
      data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
      threads.set("t1", new Y.Map<unknown>());
    });
    const stored = Y.encodeStateAsUpdate(other);
    expect(await seed({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => stored })).toBe(0);
    expect(threadsOf(doc, "i")?.has("t1")).toBe(true);
  });

  it("writes with the on-load upgrade origin, so the canvas undo stack never sees it", async () => {
    const doc = canvasWith([{ id: "i", type: "image" }]);
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tr: Y.Transaction) => {
      origins.push(tr.origin);
    });
    await seed({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => null });
    expect(origins).toEqual([ON_LOAD_UPGRADE_ORIGIN]);
  });
});
