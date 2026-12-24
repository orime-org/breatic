// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pull loop and an "asset media" message (inner#2379 design 10): a read
 * made after the upload found an object's media. It is applied to the ledger
 * and wakes no job; one that could not be applied is tried again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ applyMediaRead: vi.fn(), error: vi.fn() }));

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
  getWorkerConfig: () => ({ completion_pull: { error_backoff_ms: 5_000, wake_retry_delay_ms: 1_000 } }),
}));
vi.mock("@breatic/domain", () => ({
  applyMediaRead: h.applyMediaRead,
  measuredFromMessage: vi.fn(),
  settleMeasuredUpload: vi.fn(),
  uploadFinishService: {},
  INGEST_SIDE_EFFECT_EVENTS: {},
  urlIngestFailureLevel: () => "info",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const KEY = "video/2026-12-22/a.mp4";
const MEDIA = { width: 1920, height: 1080, durationSeconds: 12.5 };
const COVER = {
  storageKey: `${KEY}.cover.png`, sha256: "a".repeat(64), sizeBytes: 10, contentType: "image/png", width: 640, height: 360,
};
const MESSAGE = {
  kind: "asset_media", objectId: KEY, source: `md_${"0".repeat(40)}`, status: "done", contentType: "video/mp4", media: MEDIA, cover: COVER,
};
const jobs = { getJob: vi.fn(), enqueueSettlement: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  h.applyMediaRead.mockResolvedValue(undefined);
});

describe("an asset-media message", () => {
  it("is applied to every row stored under its key, and wakes no job", async () => {
    expect(await routeCompletion(MESSAGE, jobs)).toEqual({ ack: true });

    expect(h.applyMediaRead).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, contentType: "video/mp4", media: MEDIA, cover: COVER });
    expect(jobs.getJob).not.toHaveBeenCalled();
  });

  it("leaves the rows owing a read when the cover was missed", async () => {
    await routeCompletion({ ...MESSAGE, cover: null, coverMissed: true }, jobs);

    expect(h.applyMediaRead).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, contentType: "video/mp4", media: MEDIA, cover: null, owed: true });
  });

  it("is tried again after the error backoff when it could not be applied", async () => {
    const down = new Error("db down");
    h.applyMediaRead.mockRejectedValue(down);

    expect(await routeCompletion(MESSAGE, jobs)).toEqual({ ack: false, delayMs: 5_000 });
    expect(h.error).toHaveBeenCalledWith({ err: down, key: KEY }, "completion_asset_media_failed");
  });
});
