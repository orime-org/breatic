// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A url-ingest job has a fixed id (inner#2072 design 4.2): the storage key,
 * as the upload-finish job already has. A second add for the same link task
 * then takes no second job, so one address is never fetched twice.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";

const h = vi.hoisted(() => ({ add: vi.fn() }));

vi.mock("@breatic/core", () => ({
  createQueue: () => ({ add: h.add }),
  defaultJobOpts: () => ({ attempts: 3, removeOnComplete: true }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
  getStorageConfig: () => ({
    upload: { max_upload_bytes: 2_147_483_648 },
    ingest: { ticket_expires_seconds: 7_200 },
  }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@breatic/domain", () => ({
  extFromUrl: () => "png",
  labelForUrl: () => "picture.png",
  ingestReportService: { applyIngestReport: vi.fn() },
  assetService: {
    instanceRunFor: (key: string) => ({
      coverKey: `${key}_cover.png`,
      limits: { uprightJpegQuality: 85, uprightMaxBytes: 2_147_483_648 },
      retentionMs: 3_600_000,
    }),
  },
}));
vi.mock("@server/modules/asset/upload-opening.js", () => ({
  openUpload: vi.fn(async () => ({ key: KEY, studioId: "studio-1", taskId: "row-1" })),
}));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: vi.fn(async () => undefined) }));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({
  assertStorageAllowance: vi.fn(async () => undefined),
}));
vi.mock("@server/modules/asset/ingest-side-effects.js", () => ({ noteIngestSideEffects: vi.fn() }));

const { startUrlIngest } = await import("@server/modules/asset/url-ingest.js");

beforeEach(() => {
  h.add.mockReset().mockResolvedValue({ id: KEY });
});

describe("startUrlIngest", () => {
  it("queues the fetch under the storage key as its job id", async () => {
    await startUrlIngest({
      url: "https://example.com/picture.png",
      projectId: "project-1",
      spaceId: "space-1",
      nodeId: "node-1",
      userId: "user-1",
      accountIdentity: { userId: "user-1", accessVersion: 0 },
    });

    expect(h.add).toHaveBeenCalledOnce();
    const [, data, opts] = h.add.mock.calls[0]!;
    expect(data).toEqual(expect.objectContaining({ storageKey: KEY }));
    expect(opts).toEqual(expect.objectContaining({ jobId: KEY }));
  });
});
