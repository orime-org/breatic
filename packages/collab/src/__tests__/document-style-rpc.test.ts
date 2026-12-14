// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project's style settings written through collab (inner#2142 design 9.2,
 * 13.5): the four requests, the checks in order (role, preset, count,
 * duplicate), and the clean-up of entries the shared reading drops.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";

const { activityInsertMock } = vi.hoisted(() => ({ activityInsertMock: vi.fn() }));

vi.mock("@collab/services/yjs-documents.repo.js", () => ({
  softDeleteByName: vi.fn(),
  restoreByName: vi.fn(),
  seedInitialState: vi.fn(),
  countLiveSpaceDocs: vi.fn(),
}));
vi.mock("@collab/services/project-edit-recorder.js", () => ({ recordProjectEdit: vi.fn() }));
vi.mock("@collab/services/space-count-lock.js", () => ({
  withSpaceCountLock: async (_projectId: string, fn: () => Promise<unknown>) => fn(),
  SpaceCountLockBusyError: class extends Error {},
}));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  accountActivityRepo: { recordActivity: vi.fn(async () => undefined) },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  projectActivitiesRepo: {
    insert: activityInsertMock,
    insertIgnoreDuplicateTask: vi.fn(),
    latestUnrestoredDeleted: vi.fn(),
    consumeRestoreAndAppend: vi.fn(),
    listByProject: vi.fn(),
  },
}));

import { handleSpaceRpc } from "../services/space-rpc.js";
import { META_DOCUMENT_STYLES, META_DOCUMENT_STYLES_DEFAULT, type SpaceRpcRequest } from "@breatic/shared";

const PID = "11111111-1111-4111-8111-111111111111";
const IDS = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
] as const;

let meta: Y.Doc;

/**
 * A hocuspocus double whose meta document is `meta`.
 * @returns The double.
 */
function hocuspocus(): Hocuspocus {
  return {
    openDirectConnection: vi.fn(async () => ({
      document: meta,
      transact: async (fn: (doc: Y.Doc) => void) => fn(meta),
      disconnect: vi.fn(async () => {}),
    })),
    documents: new Map([[`project-${PID}/meta`, { broadcastStateless: vi.fn() }]]),
  } as unknown as Hocuspocus;
}

/**
 * Store style entries straight into meta, as earlier writes left them.
 * @param entries - Each entry's id and preset.
 */
function seed(...entries: [string, string | null][]): void {
  const list = meta.getArray<Y.Map<unknown>>(META_DOCUMENT_STYLES);
  for (const [id, presetId] of entries) {
    const entry = new Y.Map<unknown>();
    entry.set("id", id);
    entry.set("presetId", presetId);
    entry.set("name", presetId === null ? "Mine" : null);
    entry.set("text", presetId === null ? "" : null);
    list.push([entry]);
  }
}

/**
 * The stored entries.
 * @returns Each entry as JSON, in stored order.
 */
function stored(): Record<string, unknown>[] {
  return meta.getArray<Y.Map<unknown>>(META_DOCUMENT_STYLES).toArray().map((entry) => entry.toJSON());
}

/**
 * The stored default id.
 * @returns It, or undefined.
 */
function defaultId(): unknown {
  return meta.getMap(META_DOCUMENT_STYLES_DEFAULT).get("id");
}

/**
 * Send one request as a caller with a role.
 * @param request - The request without its id.
 * @param role - The caller's role.
 * @returns The response.
 */
async function send(request: Omit<SpaceRpcRequest, "id">, role: "editor" | "commenter" | "viewer" = "editor") {
  return handleSpaceRpc({ hocuspocus: hocuspocus() }, PID, { userId: "u-1", role }, { id: "r1", ...request } as SpaceRpcRequest);
}

/** A film style is added with its own words (null); one the user writes carries its name and text. */
const add = (id: string, presetId: string | null) =>
  ({ type: "documentStyle:add", payload: { id, presetId, name: presetId === null ? "Custom style" : null, text: presetId === null ? "" : null } }) as const;

beforeEach(() => {
  meta = new Y.Doc();
  activityInsertMock.mockReset();
});

describe("roles", () => {
  it("refuses a viewer for every style request and writes nothing", async () => {
    for (const request of [
      add(IDS[0], null),
      { type: "documentStyle:update", payload: { id: IDS[0], name: "x" } },
      { type: "documentStyle:remove", payload: { id: IDS[0] } },
      { type: "documentStyle:makeDefault", payload: { id: IDS[0] } },
    ] as const) {
      const res = await send(request, "viewer");
      expect(res).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(stored()).toEqual([]);
  });

  it("refuses a commenter for every style request exactly like a viewer", async () => {
    for (const request of [
      add(IDS[0], null),
      { type: "documentStyle:update", payload: { id: IDS[0], name: "x" } },
      { type: "documentStyle:remove", payload: { id: IDS[0] } },
      { type: "documentStyle:makeDefault", payload: { id: IDS[0] } },
    ] as const) {
      const res = await send(request, "commenter");
      expect(res).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(stored()).toEqual([]);
  });
});

describe("documentStyle:add", () => {
  it("appends an entry, preset or written by the user", async () => {
    expect(await send(add(IDS[0], "impasto-oil"))).toMatchObject({ ok: true });
    expect(await send(add(IDS[1], null))).toMatchObject({ ok: true });
    expect(stored()).toEqual([
      { id: IDS[0], presetId: "impasto-oil", name: null, text: null },
      { id: IDS[1], presetId: null, name: "Custom style", text: "" },
    ]);
    expect(activityInsertMock).not.toHaveBeenCalled();
  });

  it("keeps several entries the user wrote", async () => {
    await send(add(IDS[0], null));
    expect(await send(add(IDS[1], null))).toMatchObject({ ok: true });
    expect(stored()).toHaveLength(2);
  });

  it("refuses a preset that is not a film style", async () => {
    expect(await send(add(IDS[0], "no-such-style"))).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(stored()).toEqual([]);
  });

  it("refuses a preset already added", async () => {
    seed([IDS[0], "impasto-oil"]);
    expect(await send(add(IDS[1], "impasto-oil"))).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(stored()).toHaveLength(1);
  });

  it("refuses a fifth entry, counting before duplicates", async () => {
    seed([IDS[0], "impasto-oil"], [IDS[1], null], [IDS[2], null], [IDS[3], null]);
    expect(await send(add(IDS[4], null))).toMatchObject({ ok: false, error: { code: "STYLE_LIMIT" } });
    expect(await send(add(IDS[4], "impasto-oil"))).toMatchObject({ ok: false, error: { code: "STYLE_LIMIT" } });
    expect(stored()).toHaveLength(4);
  });

  it("refuses a style the user writes without a name or a text, before the count", async () => {
    for (const payload of [{ name: null, text: "ink" }, { name: "Mine", text: null }]) {
      expect(await send({ type: "documentStyle:add", payload: { id: IDS[0], presetId: null, ...payload } })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    seed([IDS[0], null], [IDS[1], null], [IDS[2], null], [IDS[3], null]);
    expect(await send({ type: "documentStyle:add", payload: { id: IDS[4], presetId: null, name: null, text: "" } })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });

  it("checks the preset before the count", async () => {
    seed([IDS[0], null], [IDS[1], null], [IDS[2], null], [IDS[3], null]);
    expect(await send(add(IDS[4], "no-such-style"))).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });
});

describe("documentStyle:update and makeDefault", () => {
  it("updates the name and text of an entry", async () => {
    seed([IDS[0], "impasto-oil"]);
    expect(await send({ type: "documentStyle:update", payload: { id: IDS[0], name: "Mine", text: "thick paint" } })).toMatchObject({ ok: true });
    expect(stored()[0]).toEqual({ id: IDS[0], presetId: "impasto-oil", name: "Mine", text: "thick paint" });
  });

  it("writes null back to an entry's text, and leaves a field not sent alone", async () => {
    seed([IDS[0], "impasto-oil"]);
    await send({ type: "documentStyle:update", payload: { id: IDS[0], name: "Mine", text: "x" } });
    await send({ type: "documentStyle:update", payload: { id: IDS[0], text: null } });
    expect(stored()[0]).toEqual({ id: IDS[0], presetId: "impasto-oil", name: "Mine", text: null });
  });

  it("refuses null words on a style the user wrote, and keeps them on a film style", async () => {
    seed([IDS[0], null]);
    expect(await send({ type: "documentStyle:update", payload: { id: IDS[0], name: null } })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await send({ type: "documentStyle:update", payload: { id: IDS[0], text: null } })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(stored()[0]).toMatchObject({ name: "Mine", text: "" });
  });

  it("sets only the default key", async () => {
    seed([IDS[0], null], [IDS[1], null]);
    expect(await send({ type: "documentStyle:makeDefault", payload: { id: IDS[1] } })).toMatchObject({ ok: true });
    expect(defaultId()).toBe(IDS[1]);
    expect(stored().map((entry) => entry.id)).toEqual([IDS[0], IDS[1]]);
  });

  it("answers NOT_FOUND for an id that is not there", async () => {
    seed([IDS[0], null]);
    expect(await send({ type: "documentStyle:update", payload: { id: IDS[1], name: "x" } })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await send({ type: "documentStyle:makeDefault", payload: { id: IDS[1] } })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(defaultId()).toBeUndefined();
  });
});

describe("documentStyle:remove", () => {
  it("removes the entry, and the default key with it when it was the default", async () => {
    seed([IDS[0], null], [IDS[1], null]);
    meta.getMap(META_DOCUMENT_STYLES_DEFAULT).set("id", IDS[1]);
    expect(await send({ type: "documentStyle:remove", payload: { id: IDS[0] } })).toMatchObject({ ok: true });
    expect(defaultId()).toBe(IDS[1]);
    expect(await send({ type: "documentStyle:remove", payload: { id: IDS[1] } })).toMatchObject({ ok: true });
    expect(stored()).toEqual([]);
    expect(defaultId()).toBeUndefined();
  });

  it("succeeds with nothing to remove", async () => {
    seed([IDS[0], null]);
    expect(await send({ type: "documentStyle:remove", payload: { id: IDS[1] } })).toMatchObject({ ok: true });
    expect(stored()).toHaveLength(1);
  });
});

describe("clean-up of what the reading drops", () => {
  it("deletes entries past the fourth and duplicates on the next write", async () => {
    // Two instances each added one at once: five stored, the second holding a repeated preset.
    seed([IDS[0], "impasto-oil"], [IDS[1], "impasto-oil"], [IDS[2], null], [IDS[3], null], [IDS[4], null]);
    await send({ type: "documentStyle:makeDefault", payload: { id: IDS[2] } });
    expect(stored().map((entry) => entry.id)).toEqual([IDS[0], IDS[2], IDS[3], IDS[4]]);
  });
});
