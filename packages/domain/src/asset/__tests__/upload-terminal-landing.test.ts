// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A cover's or an avatar's upload lands on its project or Studio in the same
 * transaction that registers it (breatic#1532 design 4.6a, F13).
 *
 * The ticket wrote the target's pending key; the first registration of that
 * key compares and writes the pointer (`landPicture`), and a void clears the
 * pending key when it is still this upload's (`releasePendingPicture`). Both
 * run inside `settleUploadTerminal`'s transaction, so the page that hears
 * "completed" already finds the target changed, and a later replay, which
 * commits nothing, touches neither. Registration records no account activity:
 * the user's action was recorded when the ticket was issued.
 *
 * The compare-and-set itself is SQL and is pinned against the real database in
 * `packages/server/src/__tests__/integration/cover-avatar-landing.integration.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as grantRepoModule from "@domain/asset/upload-grant.repo.js";
import type * as coreModule from "@breatic/core";

const KEY = "image/2026-11-20/1_00000000-0000-4000-8000-000000000001.png";
const TX = { tx: true };

const h = vi.hoisted(() => ({
  lockGrantByKey: vi.fn(),
  findGrantByKey: vi.fn(),
  consumeGrant: vi.fn(),
  voidGrant: vi.fn(),
  findLiveInStudio: vi.fn(),
  recordProjectAssetReferences: vi.fn(),
  recordActivity: vi.fn(),
  landPicture: vi.fn(),
  releasePendingPicture: vi.fn(),
  committed: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  db: {
    transaction: async (work: (tx: typeof TX) => Promise<unknown>): Promise<unknown> => {
      const result = await work(TX);
      h.committed();
      return result;
    },
  },
  assetRepo: { findLiveInStudio: h.findLiveInStudio },
  projectAssetReferenceService: { recordProjectAssetReferences: h.recordProjectAssetReferences },
  accountActivityRepo: { recordActivity: h.recordActivity },
}));
vi.mock("@domain/asset/upload-grant.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof grantRepoModule>()),
  lockGrantByKey: h.lockGrantByKey,
  findGrantByKey: h.findGrantByKey,
  consumeGrant: h.consumeGrant,
  voidGrant: h.voidGrant,
}));
vi.mock("@domain/asset/upload-landing.service.js", () => ({
  landPicture: h.landPicture,
  releasePendingPicture: h.releasePendingPicture,
}));

const { settleUploadTerminal } = await import("@domain/asset/upload-terminal.service.js");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

/** Where each picture purpose lands, as the ticket stored it on the grant. */
const LANDINGS = {
  project_cover: { kind: "project_cover", projectId: PROJECT, userId: USER },
  studio_avatar: { kind: "studio_avatar", studioId: STUDIO },
} as const;

/**
 * A pending grant for a picture purpose.
 * @param purpose - Cover or avatar.
 * @param over - Fields to change.
 * @returns The grant.
 */
function pictureGrant(purpose: keyof typeof LANDINGS, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "grant-1",
    userId: USER,
    studioId: STUDIO,
    storageKey: KEY,
    declaredSize: 4096,
    consumedAt: null,
    voidedAt: null,
    assetId: null,
    failureReason: null,
    projectId: purpose === "project_cover" ? PROJECT : null,
    spaceId: null,
    nodeId: null,
    filename: "cover.jpg",
    assetSource: purpose,
    derived: true,
    landing: LANDINGS[purpose],
    ...over,
  };
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.consumeGrant.mockResolvedValue(true);
  h.voidGrant.mockResolvedValue(true);
  h.findLiveInStudio.mockResolvedValue({ id: "asset-1" });
  h.recordProjectAssetReferences.mockResolvedValue(undefined);
  h.landPicture.mockResolvedValue(true);
  h.releasePendingPicture.mockResolvedValue(undefined);
});

describe.each(["project_cover", "studio_avatar"] as const)("settleUploadTerminal for a %s", (purpose) => {
  it("lands the picture on its target inside the registering transaction", async () => {
    const pending = pictureGrant(purpose);
    const consumed = pictureGrant(purpose, { consumedAt: new Date(), assetId: "asset-1" });
    h.lockGrantByKey.mockResolvedValue(pending);
    h.findGrantByKey.mockResolvedValue(consumed);

    const terminal = await settleUploadTerminal(KEY, { kind: "completed", assetId: "asset-1" });

    expect(terminal).toMatchObject({ state: "consumed", newlyConsumed: true });
    expect(h.landPicture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ storageKey: KEY, landing: LANDINGS[purpose] }),
      "asset-1",
      TX,
    );
    expect(h.landPicture.mock.invocationCallOrder[0]!).toBeLessThan(h.committed.mock.invocationCallOrder[0]!);
  });

  it("lands the row the studio already held when the finish deduplicated", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose));
    h.findGrantByKey.mockResolvedValue(pictureGrant(purpose, { consumedAt: new Date(), assetId: "held-asset" }));

    await settleUploadTerminal(KEY, { kind: "completed", assetId: "held-asset" });

    expect(h.landPicture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: KEY }), "held-asset", TX);
  });

  it("leaves the target alone on a replay, which commits nothing new", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose, { consumedAt: new Date(), assetId: "asset-1" }));

    const terminal = await settleUploadTerminal(KEY, { kind: "replay" });

    expect(terminal).toMatchObject({ state: "consumed", newlyConsumed: false });
    expect(h.landPicture).not.toHaveBeenCalled();
    expect(h.releasePendingPicture).not.toHaveBeenCalled();
  });

  it("leaves the target alone when a second message arrives for a registered key", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose, { consumedAt: new Date(), assetId: "asset-1" }));

    await settleUploadTerminal(KEY, { kind: "completed", assetId: "asset-1" });

    expect(h.landPicture).not.toHaveBeenCalled();
  });

  it("clears the target's pending key inside the voiding transaction", async () => {
    const pending = pictureGrant(purpose);
    h.lockGrantByKey.mockResolvedValue(pending);
    h.findGrantByKey.mockResolvedValue(pictureGrant(purpose, { voidedAt: new Date(), failureReason: "too_large" }));

    const terminal = await settleUploadTerminal(KEY, { kind: "failed", reason: "too_large" });

    expect(terminal.state).toBe("void");
    expect(h.releasePendingPicture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: KEY }), TX);
    expect(h.landPicture).not.toHaveBeenCalled();
    expect(h.releasePendingPicture.mock.invocationCallOrder[0]!).toBeLessThan(h.committed.mock.invocationCallOrder[0]!);
  });

  it("leaves the target alone when a voided grant is replayed", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose, { voidedAt: new Date(), failureReason: "too_large" }));

    await settleUploadTerminal(KEY, { kind: "failed", reason: "too_large" });

    expect(h.releasePendingPicture).not.toHaveBeenCalled();
  });

  it("commits no registration when landing fails, so the message is delivered again", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose));
    h.findGrantByKey.mockResolvedValue(pictureGrant(purpose, { consumedAt: new Date(), assetId: "asset-1" }));
    h.landPicture.mockRejectedValueOnce(new Error("db down"));

    await expect(settleUploadTerminal(KEY, { kind: "completed", assetId: "asset-1" })).rejects.toThrow("db down");

    expect(h.committed).not.toHaveBeenCalled();
  });

  it("records no account activity: the choice was recorded when the ticket was issued", async () => {
    h.lockGrantByKey.mockResolvedValue(pictureGrant(purpose));
    h.findGrantByKey.mockResolvedValue(pictureGrant(purpose, { consumedAt: new Date(), assetId: "asset-1" }));

    await settleUploadTerminal(KEY, { kind: "completed", assetId: "asset-1" });

    expect(h.recordActivity).not.toHaveBeenCalled();
  });
});
