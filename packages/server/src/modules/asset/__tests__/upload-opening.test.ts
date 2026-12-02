// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening the grant and the node's row as one step (#207, design I3).
 *
 * Every grant that names a node has exactly one row in `node_tasks`, and the
 * two find each other by the storage key and by nothing else. Breaking that is
 * silent: settlement looks the row up by the grant's key, finds none, and the
 * node shows a task that runs until a harvest calls it expired.
 *
 * Both lanes that hand bytes to the ingest Worker come through here, so the
 * order and the shared key are structural rather than a comment in each.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const issueUploadGrant = vi.fn(async () => ({
  key: "image/2026-09-14/1_abc.png",
  studioId: "studio-1",
}));
const open = vi.fn(async () => ({
  id: "task-row-1",
  counts: { running: 1, done: 0, failed: 0, expired: 0 },
}));
const emit = vi.fn();
const FAKE_TX = { uploadTransaction: true };
const committed = vi.fn();
const recordActivity = vi.fn<(input: unknown) => Promise<unknown>>(async () => undefined);
const markPendingPicture = vi.fn(async () => undefined);

vi.mock("@breatic/domain", () => ({
  uploadGrantService: { issueUploadGrant },
  nodeTaskService: { open },
  emitNodeTaskCounts: emit,
  uploadLandingService: { markPendingPicture },
}));

const transaction = vi.fn(async (callback: (tx: typeof FAKE_TX) => Promise<unknown>) => {
  const result = await callback(FAKE_TX); committed(); return result;
});
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getStreamRedis: () => ({}),
  db: { transaction },
  withActorAdmission: async (_userId: string, callback: (tx: typeof FAKE_TX) => Promise<unknown>) => transaction(callback),
  accountActivityRepo: { recordActivity },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const { openUpload } = await import("@server/modules/asset/upload-opening.js");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SPACE = "33333333-3333-4333-8333-333333333333";
const NODE = "44444444-4444-4444-8444-444444444444";
const USER = "22222222-2222-4222-8222-222222222222";

/** The grant input a lane hands over, with the node context a case wants. */
function grantFor(
  context: Record<string, string | null> = { nodeId: NODE, spaceId: SPACE },
): Parameters<typeof openUpload>[0] {
  return {
    projectId: PROJECT,
    actingUserId: USER,
    declaredSize: 1024,
    taskType: "image",
    ext: ".png",
    expiresAt: new Date(0),
    context,
  };
}

const IDENTITY = { userId: USER, accessVersion: 0 };
const TASK = { budgetMs: 60_000, action: "upload" as const, label: "cat.png" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("opening an upload that lands on a node", () => {
  it("opens the row on the key the grant just returned", async () => {
    await openUpload(grantFor(), TASK, IDENTITY);

    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ storageKey: "image/2026-09-14/1_abc.png" }),
      FAKE_TX,
    );
  });

  it("opens the grant before the row, which has no key to be found by until then", async () => {
    await openUpload(grantFor(), TASK, IDENTITY);

    expect(issueUploadGrant.mock.invocationCallOrder[0]).toBeLessThan(
      open.mock.invocationCallOrder[0]!,
    );
  });

  it("opens the row on the node the grant names, with what the lane asked for", async () => {
    await openUpload(grantFor(), TASK, IDENTITY);

    expect(open).toHaveBeenCalledWith({
      projectId: PROJECT,
      spaceId: SPACE,
      nodeId: NODE,
      kind: "upload",
      action: "upload",
      startedByUserId: USER,
      budgetMs: 60_000,
      label: "cat.png",
      storageKey: "image/2026-09-14/1_abc.png",
    }, FAKE_TX);
  });

  it("publishes the node's counts, and hands the row's id back", async () => {
    const opened = await openUpload(grantFor(), TASK, IDENTITY);

    expect(emit).toHaveBeenCalledTimes(1);
    expect(committed.mock.invocationCallOrder[0]).toBeLessThan(emit.mock.invocationCallOrder[0]!);
    expect(opened).toEqual({
      key: "image/2026-09-14/1_abc.png",
      studioId: "studio-1",
      taskId: "task-row-1",
    });
  });
});

describe("opening an upload that lands on no node", () => {
  // A cover or an avatar. The counts live in a node's corner and there is no corner,
  // so settlement has nothing to settle and opens nothing to be settled.
  it("opens the grant alone, with no row and no counts", async () => {
    const opened = await openUpload(grantFor({ nodeId: null, spaceId: null }), TASK, IDENTITY);

    expect(issueUploadGrant).toHaveBeenCalledTimes(1);
    expect(issueUploadGrant).toHaveBeenCalledWith(grantFor({ nodeId: null, spaceId: null }), FAKE_TX);
    expect(open).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(opened.taskId).toBeUndefined();
  });

  it("opens no row when the grant names only half of where it would go", async () => {
    // A row needs both: the space is what names the document the counts are
    // published on, so a node without one would open a row nobody ever sees.
    await openUpload(grantFor({ nodeId: NODE, spaceId: null }), TASK, IDENTITY);
    await openUpload(grantFor({ nodeId: null, spaceId: SPACE }), TASK, IDENTITY);

    expect(open).not.toHaveBeenCalled();
  });
});


describe("explicit user admission dependency wiring", () => {
  it("shares the grant and node transaction with the activity append", async () => {
    await openUpload(grantFor(), TASK, IDENTITY, true);
    expect(recordActivity).toHaveBeenCalledWith({ userId: USER, projectId: PROJECT, kind: "project_action" }, FAKE_TX);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ storageKey: "image/2026-09-14/1_abc.png" }), FAKE_TX);
  });

  it("does not append user activity for a transport-only upload", async () => {
    await openUpload(grantFor(), TASK, IDENTITY);
    expect(recordActivity).not.toHaveBeenCalled();
  });
});

// inner#2072 design 4.6a, F13: the ticket of a cover or an avatar makes its
// upload the one the target waits for, in the transaction that opens the
// grant; the cover's account activity is recorded there too, because the
// later registration runs in the worker and records none.
describe("opening a cover's or an avatar's upload", () => {
  const KEY = "image/2026-09-14/1_abc.png";
  const COVER_LANDING = { kind: "project_cover" as const, projectId: PROJECT, userId: USER };
  const AVATAR_LANDING = { kind: "studio_avatar" as const, studioId: "studio-1" };

  /**
   * A picture grant with its landing.
   * @param landing - Where it lands.
   * @returns The grant input.
   */
  function pictureGrant(landing: typeof COVER_LANDING | typeof AVATAR_LANDING): Parameters<typeof openUpload>[0] {
    const base = grantFor({ nodeId: null, spaceId: null });
    const target = landing.kind === "studio_avatar"
      ? { studioId: "studio-1", projectId: undefined }
      : { projectId: PROJECT };
    return {
      ...base,
      ...target,
      context: { ...base.context, assetSource: landing.kind, derived: landing.kind === "project_cover" ? true : null, landing },
    } as Parameters<typeof openUpload>[0];
  }

  it("makes this upload the cover the project waits for, and records the edit, in the grant's transaction", async () => {
    await openUpload(pictureGrant(COVER_LANDING), TASK, IDENTITY, true);

    expect(markPendingPicture).toHaveBeenCalledExactlyOnceWith(COVER_LANDING, KEY, FAKE_TX);
    expect(recordActivity).toHaveBeenCalledWith({ userId: USER, projectId: PROJECT, kind: "project_edit" }, FAKE_TX);
    expect(issueUploadGrant.mock.invocationCallOrder[0]!).toBeLessThan(markPendingPicture.mock.invocationCallOrder[0]!);
    expect(markPendingPicture.mock.invocationCallOrder[0]!).toBeLessThan(committed.mock.invocationCallOrder[0]!);
  });

  it("makes this upload the avatar the studio waits for, recording no project edit", async () => {
    await openUpload(pictureGrant(AVATAR_LANDING), TASK, IDENTITY, true);

    expect(markPendingPicture).toHaveBeenCalledExactlyOnceWith(AVATAR_LANDING, KEY, FAKE_TX);
    expect(recordActivity).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "project_edit" }), expect.anything());
  });

  it("opens nothing when the cover's edit cannot be recorded", async () => {
    recordActivity.mockImplementation(async (input: unknown) => {
      if ((input as { kind?: string }).kind === "project_edit") throw new Error("activity down");
      return undefined;
    });

    try {
      await expect(openUpload(pictureGrant(COVER_LANDING), TASK, IDENTITY, true)).rejects.toThrow("activity down");

      expect(committed).not.toHaveBeenCalled();
    } finally {
      recordActivity.mockReset().mockResolvedValue(undefined);
    }
  });

  it("opens nothing when the pending key cannot be written", async () => {
    markPendingPicture.mockRejectedValueOnce(new Error("archived"));

    await expect(openUpload(pictureGrant(COVER_LANDING), TASK, IDENTITY, true)).rejects.toThrow("archived");

    expect(committed).not.toHaveBeenCalled();
  });

  it("marks nothing pending for an upload with no picture landing", async () => {
    await openUpload(grantFor(), TASK, IDENTITY, true);

    expect(markPendingPicture).not.toHaveBeenCalled();
    expect(recordActivity).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "project_edit" }), expect.anything());
  });
});
