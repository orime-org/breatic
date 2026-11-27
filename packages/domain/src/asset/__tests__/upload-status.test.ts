// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A cover that registered but did not land because its project was archived
 * (inner#2072 design 4.6a, F13).
 *
 * `landCover` writes nothing on an archived project and leaves
 * `cover_pending_key` on the upload's key. The status query reads that: a
 * consumed `project_cover` grant whose project is archived and still waits
 * for this key answers completed with `notApplied: "project_archived"`. A
 * project archived after its cover landed no longer waits for the key, so
 * its answer is the usual completed one.
 *
 * The project row is faked through `projectRepo.getCoverWait`, which answers
 * the row's `archivedAt` and `coverPendingKey` (null for a missing project).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ProjectRepo from "@domain/project/project.repo.js";

const findOwnGrants = vi.fn();
const findLiveInStudio = vi.fn();
const referenceUploadAsset = vi.fn();
const getCoverWait = vi.fn();

vi.mock("@domain/asset/upload-grant.repo.js", () => ({ findOwnGrants }));
vi.mock("@domain/asset/asset.repo.js", () => ({ findLiveInStudio, findCoverUrlOf: vi.fn().mockResolvedValue(null) }));
vi.mock("@domain/asset/upload-terminal.service.js", () => ({ referenceUploadAsset }));
vi.mock("@domain/asset/upload-deadline.js", () => ({ uploadDeadline: vi.fn() }));
vi.mock("@domain/project/project.repo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectRepo>()),
  getCoverWait,
}));

const { statusOf } = await import("@domain/asset/upload-status.service.js");

const KEY = "image/2026-11-23/1_cover.jpg";
const PROJECT_ID = "0198f0c2-0000-4c3d-8e4f-5a6b7c8d9e01";

const GRANT = {
  storageKey: KEY,
  studioId: "studio-1",
  createdAt: new Date(1_000_000),
  consumedAt: new Date(2_000_000),
  voidedAt: null,
  assetId: "asset-1",
  failureReason: null,
  assetSource: "project_cover",
  landing: { kind: "project_cover", projectId: PROJECT_ID, userId: "user-1" },
};

const ASSET = {
  id: "asset-1",
  fileUrl: "https://resource.example/image/cover.jpg",
  kind: "image",
  width: 1200,
  height: 630,
  durationSeconds: null,
  mimeType: "image/jpeg",
  sizeBytes: 2048,
  deletedAt: null,
};

const RESULT = {
  assetId: "asset-1",
  fileUrl: ASSET.fileUrl,
  kind: "image",
  width: 1200,
  height: 630,
  coverUrl: null,
  durationSeconds: null,
  mimeType: "image/jpeg",
  sizeBytes: 2048,
};

beforeEach(() => {
  vi.clearAllMocks();
  findOwnGrants.mockResolvedValue([GRANT]);
  findLiveInStudio.mockResolvedValue(ASSET);
  referenceUploadAsset.mockResolvedValue(undefined);
});

describe("the status of a cover upload whose project was archived", () => {
  it("answers completed with notApplied project_archived while the archived project still waits for this key", async () => {
    getCoverWait.mockResolvedValue({ archivedAt: new Date(1_500_000), coverPendingKey: KEY });

    await expect(statusOf("user-1", [KEY])).resolves.toEqual([
      { key: KEY, state: "completed", result: RESULT, notApplied: "project_archived" },
    ]);
  });

  it("answers the usual completed when the project was archived after its cover landed", async () => {
    getCoverWait.mockResolvedValue({ archivedAt: new Date(3_000_000), coverPendingKey: null });

    const [status] = await statusOf("user-1", [KEY]);

    expect(status).toEqual({ key: KEY, state: "completed", result: RESULT });
    expect(status).not.toHaveProperty("notApplied");
  });

  it("answers the usual completed when the archived project waits for a later upload", async () => {
    getCoverWait.mockResolvedValue({ archivedAt: new Date(3_000_000), coverPendingKey: "image/2026-11-23/2_later.jpg" });

    const [status] = await statusOf("user-1", [KEY]);

    expect(status).not.toHaveProperty("notApplied");
  });

  it("answers the usual completed for a live project", async () => {
    getCoverWait.mockResolvedValue({ archivedAt: null, coverPendingKey: null });

    const [status] = await statusOf("user-1", [KEY]);

    expect(status).toEqual({ key: KEY, state: "completed", result: RESULT });
  });
});
