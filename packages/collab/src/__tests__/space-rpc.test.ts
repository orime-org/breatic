// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * space-rpc handler tests (ADR 2026-07-04 project-activity-feed).
 *
 * The audit trail moved from the meta-doc projectMessages Y.Array to
 * the PG project_activities table: every handler is asserted against
 * the mocked core projectActivitiesRepo instead of Y.Array contents,
 * and restore sources its snapshot from the mocked PG row. The Yjs
 * mutations themselves (meta.spaces writes) are still asserted against
 * a real Y.Doc.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";

const {
  softDeleteByNameMock,
  restoreByNameMock,
  seedInitialStateMock,
  countLiveSpaceDocsMock,
  withSpaceCountLockMock,
  FakeLockBusyError,
  activityInsertMock,
  activityInsertIgnoreMock,
  activityLatestUnrestoredMock,
  activityConsumeRestoreMock,
  recordEditMock,
  reportSpaceCreatedMock,
} = vi.hoisted(() => ({
  softDeleteByNameMock: vi.fn(),
  restoreByNameMock: vi.fn(),
  seedInitialStateMock: vi.fn(),
  countLiveSpaceDocsMock: vi.fn(),
  withSpaceCountLockMock: vi.fn(),
  FakeLockBusyError: class FakeLockBusyError extends Error {},
  activityInsertMock: vi.fn(),
  activityInsertIgnoreMock: vi.fn(),
  activityLatestUnrestoredMock: vi.fn(),
  activityConsumeRestoreMock: vi.fn(),
  recordEditMock: vi.fn(),
  reportSpaceCreatedMock: vi.fn(),
}));

// The yjs-store repo moved to collab; space-rpc imports it locally.
vi.mock("@collab/services/yjs-documents.repo.js", () => ({
  softDeleteByName: softDeleteByNameMock,
  restoreByName: restoreByNameMock,
  seedInitialState: seedInitialStateMock,
  countLiveSpaceDocs: countLiveSpaceDocsMock,
}));

// The project's edit time is recorded through this module; here only whether
// it is asked to is observed.
vi.mock("@collab/services/project-edit-recorder.js", () => ({
  recordProjectEdit: recordEditMock,
}));

// The event's own contents are tested in space-analytics.test.ts; here only
// whether a create asks for it.
vi.mock("@collab/services/space-analytics.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportSpaceCreated: reportSpaceCreatedMock,
}));

// The cross-instance Space count lock is unit-tested in space-count-lock.test.ts.
// Here we bypass it so the delete guard logic (PG authoritative count +
// type-correct content-doc naming) is tested in isolation: the default just
// runs the critical section directly (lock always acquired). The lock-busy
// path is its own test that overrides this to reject.
vi.mock("@collab/services/space-count-lock.js", () => ({
  withSpaceCountLock: withSpaceCountLockMock,
  SpaceCountLockBusyError: FakeLockBusyError,
}));

// Spread the real core barrel (encodeInitialSpaceContent /
// writeSpaceEntry keep their real impls the Yjs-mutation assertions
// depend on) and override createLogger (no initCore under test) plus
// projectActivitiesRepo (no business DB under test).
vi.mock("@breatic/core", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    accountActivityRepo: { recordActivity: vi.fn(async () => undefined) },
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
    projectActivitiesRepo: {
      insert: activityInsertMock,
      insertIgnoreDuplicateTask: activityInsertIgnoreMock,
      latestUnrestoredDeleted: activityLatestUnrestoredMock,
      consumeRestoreAndAppend: activityConsumeRestoreMock,
      listByProject: vi.fn(),
    },
  };
});

import { handleSpaceRpc } from "../services/space-rpc.js";
import {
  spaceContentDocName,
  documentBodyFragment,
  ACTIVITY_NEW_SIGNAL,
  MAX_SPACES_PER_PROJECT,
} from "@breatic/shared";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";

interface FakeDoc {
  doc: Y.Doc;
  disconnect: Mock;
  broadcastStateless: Mock;
}

let fakeMetaDoc: FakeDoc;

function makeHocuspocus(): Hocuspocus {
  return {
    openDirectConnection: vi.fn(async () => {
      return {
        // The real `DirectConnection` exposes the live Y.Doc as a public
        // field; read-only pre-checks use it so they never ask the store
        // for anything.
        document: fakeMetaDoc.doc,
        transact: async (fn: (doc: Y.Doc) => void) => {
          fn(fakeMetaDoc.doc);
        },
        disconnect: fakeMetaDoc.disconnect,
      };
    }),
    // The activity:new signal path looks the loaded meta doc up here
    // and calls broadcastStateless on it.
    documents: new Map([
      [
        `project-${PID}/meta`,
        { broadcastStateless: (payload: string) => fakeMetaDoc.broadcastStateless(payload) },
      ],
    ]),
  } as unknown as Hocuspocus;
}

/** Seed a spaces entry into the fake meta doc. */
function seedSpace(
  id: string,
  fields: Record<string, unknown>,
): void {
  const entry = new Y.Map<unknown>();
  entry.set("id", id);
  for (const [k, v] of Object.entries(fields)) entry.set(k, v);
  fakeMetaDoc.doc.getMap("spaces").set(id, entry);
}

beforeEach(() => {
  fakeMetaDoc = {
    doc: new Y.Doc(),
    disconnect: vi.fn(async () => {}),
    broadcastStateless: vi.fn(),
  };
  softDeleteByNameMock.mockReset();
  restoreByNameMock.mockReset();
  seedInitialStateMock.mockReset();
  countLiveSpaceDocsMock.mockReset();
  countLiveSpaceDocsMock.mockResolvedValue(2);
  withSpaceCountLockMock.mockReset();
  withSpaceCountLockMock.mockImplementation(
    async (_projectId: string, fn: () => Promise<unknown>) => fn(),
  );
  activityInsertMock.mockReset();
  activityInsertMock.mockResolvedValue("act-1");
  activityInsertIgnoreMock.mockReset();
  activityLatestUnrestoredMock.mockReset();
  activityLatestUnrestoredMock.mockResolvedValue(null);
  activityConsumeRestoreMock.mockReset();
  recordEditMock.mockReset();
  reportSpaceCreatedMock.mockReset();
  // Default: this instance wins the consume CAS (returns true).
  activityConsumeRestoreMock.mockResolvedValue(true);
});

/**
 * A well-formed uuid v4, standing in for the token a client generates per
 * click. The server stores it on the entry and echoes it in the broadcast;
 * the machine that sent it recognises the Space it asked for that way,
 * since it no longer chooses the id.
 */
const TOKEN = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("handleSpaceRpc — role validation", () => {
  it("space:create refuses viewer role", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u", role: "viewer" },
      {
        id: "r1",
        type: "space:create",
        payload: { type: "canvas", name: "Main", claimToken: TOKEN },
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("FORBIDDEN");
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("space:delete refuses viewer role", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u", role: "viewer" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
  });

  it("space:lock refuses viewer role", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u", role: "viewer" },
      {
        id: "r1",
        type: "space:lock",
        payload: { spaceId: SID, locked: true },
      },
    );
    expect(res.ok).toBe(false);
  });

  it.each([
    ["space:create", { type: "canvas", name: "Main", claimToken: TOKEN }],
    ["space:delete", { spaceId: SID }],
    ["space:lock", { spaceId: SID, locked: true }],
    ["space:rename", { spaceId: SID, name: "New" }],
  ] as const)("%s refuses a commenter exactly like a viewer", async (type, payload) => {
    for (const role of ["viewer", "commenter"] as const) {
      const res = await handleSpaceRpc(
        { hocuspocus: makeHocuspocus() },
        PID,
        { userId: "u", role },
        { id: "r1", type, payload } as Parameters<typeof handleSpaceRpc>[3],
      );
      expect(res).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  // Fail closed (inner#2291): a role string outside the ladder has no rank, and
  // a gate written as "refuse when the rank is lower" would let it through.
  it.each([
    ["space:create", { type: "canvas", name: "Main", claimToken: TOKEN }],
    ["space:delete", { spaceId: SID }],
    ["space:lock", { spaceId: SID, locked: true }],
    ["space:rename", { spaceId: SID, name: "New" }],
    ["space:restore", { spaceId: SID }],
    ["documentStyle:remove", { id: TOKEN }],
  ] as const)("%s refuses a role outside the ladder", async (type, payload) => {
    seedSpace(SID, { name: "Main", type: "canvas", locked: false });
    for (const role of ["admin", "", "constructor"]) {
      const res = await handleSpaceRpc(
        { hocuspocus: makeHocuspocus() },
        PID,
        { userId: "u", role: role as "viewer" },
        { id: "r1", type, payload } as Parameters<typeof handleSpaceRpc>[3],
      );
      expect(res).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(activityInsertMock).not.toHaveBeenCalled();
    expect(softDeleteByNameMock).not.toHaveBeenCalled();
  });

  it("ranks roles from the shared ROLE_RANK rather than a local copy", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "services", "space-rpc.ts"), "utf8");
    expect(source).not.toMatch(/const ROLE_RANK\b/);
    expect(source).toMatch(/import\s*\{[^}]*\b(?:ROLE_RANK|hasRoleAtLeast)\b[^}]*\}\s*from\s*"@breatic\/shared"/);
  });

  it("space:restore refuses editor role (owner-only)", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u", role: "editor" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("FORBIDDEN");
  });
});

describe("handleSpaceRpc — happy paths write PG activity rows", () => {
  it("creates, deletes and restores a 3D Space under its own content doc name", async () => {
    const ctx = { hocuspocus: makeHocuspocus() };
    const created = await handleSpaceRpc(ctx, PID, { userId: "u-1", role: "editor" }, {
      id: "create-3d",
      type: "space:create",
      payload: { type: "3d", name: "Scene", claimToken: TOKEN },
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.result) throw new Error("3D Space was not created");
    const id = created.result.spaceId;
    expect(created.result.type).toBe("3d");
    const contentName = `project-${PID}/3d-${id}`;
    expect(seedInitialStateMock).toHaveBeenCalledWith(contentName, expect.any(Uint8Array));
    const seeded = seedInitialStateMock.mock.calls.find((call) => call[0] === contentName)!;
    const scene = new Y.Doc();
    Y.applyUpdate(scene, seeded[1] as Uint8Array);
    expect(scene.getMap("scene").toJSON()).toEqual({ formatVersion: 2 });
    expect(scene.getMap("objects").toJSON()).toEqual({});

    const entry = fakeMetaDoc.doc.getMap("spaces").get(id) as Y.Map<unknown>;
    activityLatestUnrestoredMock.mockResolvedValue({
      id: "deleted-3d",
      payload: { spaceSnapshot: entry.toJSON(), spaceName: "Scene" },
    });
    const deleted = await handleSpaceRpc(ctx, PID, { userId: "u-1", role: "editor" }, {
      id: "delete-3d", type: "space:delete", payload: { spaceId: id },
    });
    expect(deleted.ok).toBe(true);
    expect(fakeMetaDoc.doc.getMap("spaces").has(id)).toBe(false);
    expect(softDeleteByNameMock).toHaveBeenCalledWith(contentName);

    const restored = await handleSpaceRpc(ctx, PID, { userId: "owner-1", role: "owner" }, {
      id: "restore-3d", type: "space:restore", payload: { spaceId: id },
    });
    expect(restored.ok).toBe(true);
    expect(restoreByNameMock.mock.calls).toEqual([[contentName]]);
    const restoredEntry = fakeMetaDoc.doc.getMap("spaces").get(id) as Y.Map<unknown>;
    expect(restoredEntry.get("type")).toBe("3d");
    expect(restoredEntry.get("name")).toBe("Scene");
    scene.destroy();
  });

  it("creates, deletes and restores a Motion Space under its own content doc name, seeded empty", async () => {
    const ctx = { hocuspocus: makeHocuspocus() };
    const created = await handleSpaceRpc(ctx, PID, { userId: "u-1", role: "editor" }, {
      id: "create-motion",
      type: "space:create",
      payload: { type: "web_animation", name: "Motion", claimToken: TOKEN },
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.result) throw new Error("Motion Space was not created");
    const id = created.result.spaceId;
    expect(created.result.type).toBe("web_animation");
    const contentName = `project-${PID}/web_animation-${id}`;
    const seeded = seedInitialStateMock.mock.calls.find((call) => call[0] === contentName);
    expect(seeded).toBeDefined();
    const content = new Y.Doc();
    Y.applyUpdate(content, seeded![1] as Uint8Array);
    expect(content.share.size).toBe(0);
    content.destroy();

    const entry = fakeMetaDoc.doc.getMap("spaces").get(id) as Y.Map<unknown>;
    activityLatestUnrestoredMock.mockResolvedValue({
      id: "deleted-motion",
      payload: { spaceSnapshot: entry.toJSON(), spaceName: "Motion" },
    });
    const deleted = await handleSpaceRpc(ctx, PID, { userId: "u-1", role: "editor" }, {
      id: "delete-motion", type: "space:delete", payload: { spaceId: id },
    });
    expect(deleted.ok).toBe(true);
    expect(softDeleteByNameMock).toHaveBeenCalledWith(contentName);

    const restored = await handleSpaceRpc(ctx, PID, { userId: "owner-1", role: "owner" }, {
      id: "restore-motion", type: "space:restore", payload: { spaceId: id },
    });
    expect(restored.ok).toBe(true);
    expect(restoreByNameMock.mock.calls).toEqual([[contentName]]);
    expect((fakeMetaDoc.doc.getMap("spaces").get(id) as Y.Map<unknown>).get("type")).toBe("web_animation");
  });

  it("space:create mints the id, writes meta.spaces + inserts a space:created activity row + broadcasts the signal", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      {
        id: "r1",
        type: "space:create",
        payload: { type: "canvas", name: "Main", claimToken: TOKEN },
      },
    );
    expect(res.ok).toBe(true);
    // The caller learns the id from the reply — it did not choose one.
    const newId = res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
    expect(newId).toBeTruthy();
    expect(fakeMetaDoc.doc.getMap("spaces").has(newId!)).toBe(true);
    expect(seedInitialStateMock).toHaveBeenCalledWith(
      spaceContentDocName(PID, newId!, "canvas"),
      expect.any(Uint8Array),
    );
    expect(activityInsertMock).toHaveBeenCalledWith({
      projectId: PID,
      actorUserId: "u-1",
      type: "space:created",
      spaceId: newId,
      payload: { spaceName: "Main" },
    });
    // Live signal so connected members refetch the feed.
    expect(fakeMetaDoc.broadcastStateless).toHaveBeenCalledWith(
      JSON.stringify({ t: ACTIVITY_NEW_SIGNAL, projectId: PID }),
    );
  });

  it("space:create reports the Space as created by the caller", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:create", payload: { type: "canvas", name: "Main", claimToken: TOKEN } },
    );
    const newId = res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
    expect(reportSpaceCreatedMock).toHaveBeenCalledWith({
      projectId: PID,
      spaceId: newId,
      spaceType: "canvas",
      userId: "u-1",
      via: "manual",
    });
  });

  // The assertion above only says bytes were passed. Which bytes matters: a
  // document Space whose body arrives empty costs the first person who undoes
  // back to nothing both their text and their redo stack. Hardcoding the kind
  // at this call site left the whole suite green while every document Space
  // created here shipped that way.
  it("space:create gives a document Space a body, and a canvas none", async () => {
    /**
     * Create a Space of one kind and decode the content bytes it seeded.
     * @param type - The Space kind to create.
     * @returns The Y.Doc the seeded bytes decode to.
     */
    async function seededContentDoc(type: 'canvas' | 'document'): Promise<Y.Doc> {
      seedInitialStateMock.mockClear();
      const res = await handleSpaceRpc(
        { hocuspocus: makeHocuspocus() },
        PID,
        { userId: "u-1", role: "editor" },
        {
          id: "r-seed",
          type: "space:create",
          payload: { type, name: "S", claimToken: TOKEN },
        },
      );
      expect(res.ok).toBe(true);
      const id = res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
      const name = spaceContentDocName(PID, id!, type);
      const call = seedInitialStateMock.mock.calls.find((c) => c[0] === name);
      expect(call).toBeDefined();
      const doc = new Y.Doc();
      Y.applyUpdate(doc, call?.[1] as Uint8Array);
      return doc;
    }

    // 一个块，不是空文档（#904 定稿 §5.4）。创建者输入的名字只住在 meta 的
    // Space 条目上。
    const body = documentBodyFragment(await seededContentDoc("document"));
    expect(body.length).toBe(1);

    expect((await seededContentDoc("canvas")).share.size).toBe(0);
  });

  it("space:create puts the caller's claim token on the entry", async () => {
    // How the requesting machine recognises the Space it asked for once
    // the entry is broadcast: it no longer knows the id, so it watches for
    // the token it generated. Only that machine has it.
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      {
        id: "r1",
        type: "space:create",
        payload: { type: "canvas", name: "Main", claimToken: TOKEN },
      },
    );
    const newId = res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
    const entry = fakeMetaDoc.doc
      .getMap("spaces")
      .get(newId!) as Y.Map<unknown>;
    expect(entry.get("claimToken")).toBe(TOKEN);
  });

  it("space:create mints a different id on every call", async () => {
    // The old CONFLICT-on-duplicate case is gone with the client-chosen
    // id: nobody can submit an id at all, so the only way to collide is a
    // uuid v4 collision. The handler still refuses to overwrite an
    // existing entry — that guard costs one line and protects data — but
    // it is not reachable by any input, so what is pinned here is the
    // property that actually holds: two creates never land on one id.
    const mk = async (name: string): Promise<string | undefined> => {
      const res = await handleSpaceRpc(
        { hocuspocus: makeHocuspocus() },
        PID,
        { userId: "u-1", role: "editor" },
        {
          id: "r",
          type: "space:create",
          payload: { type: "canvas", name, claimToken: TOKEN },
        },
      );
      return res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
    };
    const first = await mk("One");
    const second = await mk("Two");
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
    expect(fakeMetaDoc.doc.getMap("spaces").size).toBe(2);
  });

  it("activity insert failure does NOT fail the RPC (best-effort audit - the Yjs mutation already applied)", async () => {
    activityInsertMock.mockRejectedValue(new Error("pg down"));
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      {
        id: "r1",
        type: "space:create",
        payload: { type: "canvas", name: "Main", claimToken: TOKEN },
      },
    );
    expect(res.ok).toBe(true);
    const newId = res.ok && res.result && "spaceId" in res.result ? res.result.spaceId : undefined;
    expect(fakeMetaDoc.doc.getMap("spaces").has(newId!)).toBe(true);
  });

  it("space:delete removes the meta entry + inserts space:deleted with the snapshot payload + soft-deletes content rows", async () => {
    seedSpace(SID, { type: "canvas", name: "Main", locked: false, order: 0 });
    seedSpace("sp-sibling", { type: "canvas", name: "Sibling" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(false);
    // The space:deleted row carries the FULL directory-entry snapshot
    // that space:restore consumes; the canvas CONTENT doc is only
    // soft-deleted (below), never snapshotted.
    expect(activityInsertMock).toHaveBeenCalledWith({
      projectId: PID,
      actorUserId: "u-1",
      type: "space:deleted",
      spaceId: SID,
      payload: {
        spaceName: "Main",
        spaceSnapshot: expect.objectContaining({
          id: SID,
          type: "canvas",
          name: "Main",
        }),
      },
    });
    expect(softDeleteByNameMock).toHaveBeenCalledWith(
      `project-${PID}/canvas-${SID}`,
    );
  });

  it("space:delete returns NOT_FOUND when spaceId is absent", async () => {
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: "missing" } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("space:delete refuses to delete the LAST remaining space (project keeps >=1, no activity row)", async () => {
    countLiveSpaceDocsMock.mockResolvedValue(1);
    seedSpace(SID, { type: "canvas", name: "Only" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("CONFLICT");
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(true);
    expect(softDeleteByNameMock).not.toHaveBeenCalled();
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("space:delete uses the PG authoritative count, not in-memory spaces.size (multi-instance safety)", async () => {
    seedSpace(SID, { type: "canvas", name: "A" });
    seedSpace("sp-b", { type: "canvas", name: "B" });
    countLiveSpaceDocsMock.mockResolvedValue(1); // PG authority: only 1 live

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("CONFLICT");
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(true);
    expect(softDeleteByNameMock).not.toHaveBeenCalled();
  });

  it("space:delete soft-deletes the content doc named by the space TYPE, not hardcoded canvas", async () => {
    seedSpace(SID, { type: "document", name: "Doc" });
    seedSpace("sp-sib", { type: "canvas" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    expect(softDeleteByNameMock).toHaveBeenCalledWith(
      spaceContentDocName(PID, SID, "document"),
    );
  });

  it("space:delete soft-deletes ALL name variants when meta.type is missing (corruption-robust)", async () => {
    seedSpace(SID, { name: "Corrupt" }); // deliberately no `type`
    seedSpace("sp-sib", { type: "canvas" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    for (const kind of ["canvas", "document", "timeline", "3d", "web_animation"] as const) {
      expect(softDeleteByNameMock).toHaveBeenCalledWith(
        spaceContentDocName(PID, SID, kind),
      );
    }
  });

  it("space:delete maps a busy cross-instance lock to BUSY", async () => {
    withSpaceCountLockMock.mockRejectedValue(new FakeLockBusyError("busy"));
    seedSpace(SID, { type: "canvas", name: "Main" });
    seedSpace("sp-sib", { type: "canvas" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:delete", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("BUSY");
  });

  it("space:lock true/false inserts space:locked / space:unlocked rows", async () => {
    seedSpace(SID, { type: "canvas", name: "Main", locked: false });

    let res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:lock", payload: { spaceId: SID, locked: true } },
    );
    expect(res.ok).toBe(true);
    expect(activityInsertMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "space:locked", spaceId: SID }),
    );

    res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r2", type: "space:lock", payload: { spaceId: SID, locked: false } },
    );
    expect(res.ok).toBe(true);
    expect(activityInsertMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "space:unlocked", spaceId: SID }),
    );
  });

  it("space:rename inserts space:renamed with old + new names", async () => {
    seedSpace(SID, { type: "canvas", name: "Old", locked: false });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:rename", payload: { spaceId: SID, name: "New" } },
    );
    expect(res.ok).toBe(true);
    expect(activityInsertMock).toHaveBeenCalledWith({
      projectId: PID,
      actorUserId: "u-1",
      type: "space:renamed",
      spaceId: SID,
      payload: { spaceName: "New", oldSpaceName: "Old" },
    });
  });

  it("space:rename same-name no-op writes NO activity row", async () => {
    seedSpace(SID, { type: "canvas", name: "Same", locked: false });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:rename", payload: { spaceId: SID, name: "Same" } },
    );
    expect(res.ok).toBe(true);
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("a published Space change records the project as edited", async () => {
    seedSpace(SID, { type: "canvas", name: "Old", locked: false });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:rename", payload: { spaceId: SID, name: "New" } },
    );

    expect(res.ok).toBe(true);
    expect(recordEditMock).toHaveBeenCalledWith(PID);
  });

  it("a Space change that writes nothing records no edit", async () => {
    seedSpace(SID, { type: "canvas", name: "Same", locked: false });

    await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:rename", payload: { spaceId: SID, name: "Same" } },
    );

    expect(recordEditMock).not.toHaveBeenCalled();
  });

  it("space:rename refuses when the space is locked", async () => {
    seedSpace(SID, { type: "canvas", name: "Old", locked: true });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      { id: "r1", type: "space:rename", payload: { spaceId: SID, name: "New" } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("FORBIDDEN");
    expect(activityInsertMock).not.toHaveBeenCalled();
  });
});

describe("handleSpaceRpc — restore sources from the PG activity row", () => {
  const DELETED_ROW = {
    id: "act-del-1",
    projectId: PID,
    actorUserId: "u-0",
    actorName: null,
    type: "space:deleted" as const,
    spaceId: SID,
    nodeId: null,
    taskId: null,
    payload: {
      spaceName: "Main",
      spaceSnapshot: {
        id: SID,
        type: "canvas",
        name: "Main",
        order: 0,
        locked: false,
        createdAt: 1780900000000,
        createdBy: "u-0",
      },
    },
    restored: false,
    createdAt: 1780900001000,
  };

  it("returns NOT_FOUND when no unconsumed space:deleted row exists", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(null);
    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
    expect(activityConsumeRestoreMock).not.toHaveBeenCalled();
  });

  it("rebuilds the meta entry from the row snapshot, un-deletes the content row of its own type, consumes the row + appends space:restored", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    const rebuilt = fakeMetaDoc.doc.getMap("spaces").get(SID) as Y.Map<unknown>;
    expect(rebuilt.get("name")).toBe("Main");
    expect(rebuilt.get("type")).toBe("canvas");
    expect(restoreByNameMock.mock.calls).toEqual([
      [spaceContentDocName(PID, SID, "canvas")],
    ]);
    expect(activityConsumeRestoreMock).toHaveBeenCalledWith("act-del-1", {
      projectId: PID,
      actorUserId: "owner-1",
      type: "space:restored",
      spaceId: SID,
      payload: { spaceName: "Main" },
    });
    // Won the CAS → the activity:new signal is broadcast.
    expect(fakeMetaDoc.broadcastStateless).toHaveBeenCalledWith(
      JSON.stringify({ t: ACTIVITY_NEW_SIGNAL, projectId: PID }),
    );
  });

  it("answers INTERNAL and changes nothing when the snapshot carries no valid type", async () => {
    activityLatestUnrestoredMock.mockResolvedValue({
      ...DELETED_ROW,
      payload: {
        ...DELETED_ROW.payload,
        spaceSnapshot: { ...DELETED_ROW.payload.spaceSnapshot, type: "slides" },
      },
    });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("INTERNAL");
    expect(restoreByNameMock).not.toHaveBeenCalled();
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(false);
    expect(activityConsumeRestoreMock).not.toHaveBeenCalled();
  });

  it("does NOT broadcast when the consume CAS is lost (a concurrent cross-instance restore already consumed the row)", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    // This instance rebuilt the entry but LOST the consume race.
    activityConsumeRestoreMock.mockResolvedValue(false);

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    // No duplicate space:restored signal — the winner already broadcast.
    expect(fakeMetaDoc.broadcastStateless).not.toHaveBeenCalled();
  });

  it("maps a busy cross-instance lock to BUSY (restore serializes under the count lock)", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    withSpaceCountLockMock.mockRejectedValue(new FakeLockBusyError("busy"));

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("BUSY");
  });

  it("reads the Space count for the cap while holding the lock", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    let held = false;
    const readsUnderLock: boolean[] = [];
    withSpaceCountLockMock.mockImplementation(async (_projectId: string, fn: () => Promise<unknown>) => {
      held = true;
      try {
        return await fn();
      } finally {
        held = false;
      }
    });
    countLiveSpaceDocsMock.mockImplementation(async () => {
      readsUnderLock.push(held);
      return 1;
    });

    await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );

    expect(readsUnderLock.length).toBeGreaterThan(0);
    expect(readsUnderLock.every(Boolean)).toBe(true);
  });

  it("refuses with SPACE_LIMIT and changes nothing when the project already has the cap", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    countLiveSpaceDocsMock.mockResolvedValue(MAX_SPACES_PER_PROJECT);

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("SPACE_LIMIT");
    expect(restoreByNameMock).not.toHaveBeenCalled();
    expect(activityConsumeRestoreMock).not.toHaveBeenCalled();
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(false);
  });

  it("restores when the project is one under the cap", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    countLiveSpaceDocsMock.mockResolvedValue(MAX_SPACES_PER_PROJECT - 1);

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
  });

  it("returns CONFLICT and does NOT consume the row when the space already exists (retry-safety guard)", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    seedSpace(SID, { type: "canvas", name: "Main" });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("CONFLICT");
    expect(activityConsumeRestoreMock).not.toHaveBeenCalled();
    expect(restoreByNameMock).not.toHaveBeenCalled();
  });

  it("a consume/append failure after the rebuild still returns ok (space is already restored; logged for repair)", async () => {
    activityLatestUnrestoredMock.mockResolvedValue(DELETED_ROW);
    activityConsumeRestoreMock.mockRejectedValue(new Error("pg down"));

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(true);
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(true);
  });

  it("rejects a malformed snapshot (non-object) as NOT_FOUND instead of rebuilding garbage", async () => {
    activityLatestUnrestoredMock.mockResolvedValue({
      ...DELETED_ROW,
      payload: { spaceName: "Main", spaceSnapshot: "corrupted" },
    });

    const res = await handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "owner-1", role: "owner" },
      { id: "r1", type: "space:restore", payload: { spaceId: SID } },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
    expect(fakeMetaDoc.doc.getMap("spaces").has(SID)).toBe(false);
  });
});

describe("handleSpaceRpc — space:create under the Space cap", () => {
  /**
   * Send a space:create as an editor.
   * @returns The RPC answer.
   */
  async function create(): Promise<Awaited<ReturnType<typeof handleSpaceRpc>>> {
    return handleSpaceRpc(
      { hocuspocus: makeHocuspocus() },
      PID,
      { userId: "u-1", role: "editor" },
      {
        id: "r1",
        type: "space:create",
        payload: { type: "canvas", name: "Main", claimToken: TOKEN },
      },
    );
  }

  it("runs under the per-project count lock", async () => {
    countLiveSpaceDocsMock.mockResolvedValue(1);
    await create();
    expect(withSpaceCountLockMock).toHaveBeenCalledWith(PID, expect.any(Function));
  });

  it("reads the Space count while holding the lock", async () => {
    let held = false;
    const readsUnderLock: boolean[] = [];
    withSpaceCountLockMock.mockImplementation(async (_projectId: string, fn: () => Promise<unknown>) => {
      held = true;
      try {
        return await fn();
      } finally {
        held = false;
      }
    });
    countLiveSpaceDocsMock.mockImplementation(async () => {
      readsUnderLock.push(held);
      return 1;
    });

    await create();

    expect(readsUnderLock.length).toBeGreaterThan(0);
    expect(readsUnderLock.every(Boolean)).toBe(true);
  });

  it("creates when the project is one under the cap", async () => {
    countLiveSpaceDocsMock.mockResolvedValue(MAX_SPACES_PER_PROJECT - 1);
    const res = await create();
    expect(res.ok).toBe(true);
  });

  it("refuses with SPACE_LIMIT and writes nothing when the project already has the cap", async () => {
    countLiveSpaceDocsMock.mockResolvedValue(MAX_SPACES_PER_PROJECT);
    const res = await create();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("SPACE_LIMIT");
    expect(seedInitialStateMock).not.toHaveBeenCalled();
    expect(fakeMetaDoc.doc.getMap("spaces").size).toBe(0);
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("maps a busy count lock to BUSY", async () => {
    withSpaceCountLockMock.mockRejectedValue(new FakeLockBusyError("busy"));
    const res = await create();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("BUSY");
    expect(seedInitialStateMock).not.toHaveBeenCalled();
  });
});
