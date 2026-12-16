// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * lazySeedMeta unit tests (B.2 — meta + first Space content doc are one
 * thing, seeded together; the content doc name follows the Space type).
 *
 * Mock surface:
 *   - @collab/services/yjs-documents.repo — `seedInitialState` /
 *     `fetchDocData` are vi.fn() stubs so we can assert WHICH docs are
 *     seeded and in WHAT order without a real PG.
 *   - @breatic/core — partial mock: real encoders (encodeInitialMetaState
 *     / encodeInitialSpaceContent / defaultSpaceName) stay, only the
 *     DB read `loadSeedFacts` is stubbed to drive the chosen type and to say
 *     whether the Project is a copy still being copied (inner#1706), whose
 *     load is refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as Y from "yjs";

const {
  loadSeedFactsMock,
  seedInitialStateMock,
  fetchDocDataMock,
  activityInsertMock,
} = vi.hoisted(() => ({
  loadSeedFactsMock: vi.fn(),
  seedInitialStateMock: vi.fn(),
  fetchDocDataMock: vi.fn(),
  activityInsertMock: vi.fn(),
}));

vi.mock("@collab/services/yjs-documents.repo.js", () => ({
  seedInitialState: seedInitialStateMock,
  fetchDocData: fetchDocDataMock,
}));

vi.mock(
  "@breatic/core",
  async (importActual: () => Promise<Record<string, unknown>>) => ({
    ...(await importActual()),
    loadSeedFacts: loadSeedFactsMock,
    // The seed writes the initial space:created activity row (PG) and
    // logs on failure - both need stubs (no DB / config under test).
    projectActivitiesRepo: { insert: activityInsertMock },
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  }),
);

import { DuplicateInProgressError, lazySeedMeta } from "../services/lazy-seed.js";
import {
  canvasSpaceDocName,
  deriveId,
  documentBodyFragment,
  projectMetaDocName,
  spaceContentDocName,
} from "@breatic/shared";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  loadSeedFactsMock.mockResolvedValue({ kind: "canvas", copying: false });
  seedInitialStateMock.mockResolvedValue(true);
});

describe("lazySeedMeta", () => {
  it("refuses the load of a copy still being copied and seeds nothing", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "canvas", copying: true });

    await expect(lazySeedMeta(projectMetaDocName(PID))).rejects.toBeInstanceOf(DuplicateInProgressError);

    expect(loadSeedFactsMock).toHaveBeenCalledWith(PID);
    expect(seedInitialStateMock).not.toHaveBeenCalled();
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("returns null for a non-meta doc (only meta docs lazy-seed here)", async () => {
    expect(await lazySeedMeta(canvasSpaceDocName(PID, SID))).toBeNull();
    expect(seedInitialStateMock).not.toHaveBeenCalled();
  });

  it("seeds the first Space's content doc AND meta, content doc FIRST", async () => {
    const metaName = projectMetaDocName(PID);
    const bytes = await lazySeedMeta(metaName);
    expect(bytes).toBeInstanceOf(Uint8Array);

    expect(loadSeedFactsMock).toHaveBeenCalledWith(PID);

    const spaceId = deriveId(PID);
    const contentName = spaceContentDocName(PID, spaceId, "canvas");
    const seededNames = seedInitialStateMock.mock.calls.map((c) => c[0] as string);
    expect(seededNames).toContain(contentName);
    expect(seededNames).toContain(metaName);
    // A Space must never be visible in meta before its content doc exists
    // (the same invariant duplicateByProjectPrefix upholds).
    expect(seededNames.indexOf(contentName)).toBeLessThan(
      seededNames.indexOf(metaName),
    );
  });

  it("uses the chosen type for BOTH the meta entry and the content doc name", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "document", copying: false });
    const metaName = projectMetaDocName(PID);
    const bytes = (await lazySeedMeta(metaName)) as Uint8Array;

    // meta entry carries the chosen type + its default name
    const doc = new Y.Doc();
    Y.applyUpdate(doc, bytes);
    const spaceId = deriveId(PID);
    const entry = doc.getMap("spaces").get(spaceId) as Y.Map<unknown>;
    expect(entry.get("type")).toBe("document");
    expect(entry.get("name")).toBe("Document");

    // content doc seeded under the document-{spaceId} name, not canvas-
    const seededNames = seedInitialStateMock.mock.calls.map((c) => c[0] as string);
    expect(seededNames).toContain(spaceContentDocName(PID, spaceId, "document"));
  });

  it("names the first Space the way its creator's screen named it at create time (inner#2384)", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "canvas", copying: false, name: "画布" });
    const bytes = (await lazySeedMeta(projectMetaDocName(PID))) as Uint8Array;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, bytes);
    const entry = doc.getMap("spaces").get(deriveId(PID)) as Y.Map<unknown>;
    expect(entry.get("name")).toBe("画布");
  });

  it("names the first Space of a Project made before names were stored by its type", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "canvas", copying: false, name: null });
    const bytes = (await lazySeedMeta(projectMetaDocName(PID))) as Uint8Array;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, bytes);
    expect((doc.getMap("spaces").get(deriveId(PID)) as Y.Map<unknown>).get("name")).toBe("Canvas");
  });

  // The name carrying the right type is not the same as the CONTENT carrying
  // it. Hardcoding the kind at this call site left the whole suite green while
  // every new document Space shipped with an empty body — the state that costs
  // the first person to undo back to nothing their text and their redo stack.
  it("seeds a document's content doc with a body, not an empty doc", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "document", copying: false });
    const metaName = projectMetaDocName(PID);
    await lazySeedMeta(metaName);

    const spaceId = deriveId(PID);
    const contentName = spaceContentDocName(PID, spaceId, "document");
    const call = seedInitialStateMock.mock.calls.find((c) => c[0] === contentName);
    expect(call).toBeDefined();

    const doc = new Y.Doc();
    Y.applyUpdate(doc, call?.[1] as Uint8Array);
    // 一个块，不是空文档（#904 定稿 §5.4）：空 fragment 下两个客户端各自
    // 补一个块，合并成两个顶层 blockGroup，下一个连上的客户端删掉一个并把
    // 那次删除当成自己的编辑广播出去。它唯一的名字仍在 meta 的 Space 条目上。
    expect(documentBodyFragment(doc).length).toBe(1);
  });

  it("leaves a canvas's content doc empty — its editor builds its own structure", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "canvas", copying: false });
    const metaName = projectMetaDocName(PID);
    await lazySeedMeta(metaName);

    const spaceId = deriveId(PID);
    const contentName = spaceContentDocName(PID, spaceId, "canvas");
    const call = seedInitialStateMock.mock.calls.find((c) => c[0] === contentName);
    expect(call).toBeDefined();

    const doc = new Y.Doc();
    Y.applyUpdate(doc, call?.[1] as Uint8Array);
    expect(doc.share.size).toBe(0);
  });

  it("seeds a 3D scene before publishing its typed meta entry", async () => {
    loadSeedFactsMock.mockResolvedValue({ kind: "3d", copying: false });
    const metaName = projectMetaDocName(PID);
    const bytes = (await lazySeedMeta(metaName)) as Uint8Array;
    const spaceId = deriveId(PID);
    const contentName = `project-${PID}/3d-${spaceId}`;
    const calls = seedInitialStateMock.mock.calls;
    expect(calls.map((call) => call[0])).toEqual([contentName, metaName]);

    const scene = new Y.Doc();
    Y.applyUpdate(scene, calls[0]![1] as Uint8Array);
    expect(scene.getMap("scene").toJSON()).toEqual({ formatVersion: 2 });
    expect(scene.getMap("objects").toJSON()).toEqual({});

    const meta = new Y.Doc();
    Y.applyUpdate(meta, bytes);
    const entry = meta.getMap("spaces").get(spaceId) as Y.Map<unknown>;
    expect(entry.get("type")).toBe("3d");
    expect(entry.get("name")).toBe("3D");
    scene.destroy();
    meta.destroy();
  });
});
