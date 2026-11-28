// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pull loop and a "peaks ready" message (inner#2072 design 4.2 direct
 * registration, item 16).
 *
 * A pk_ instance writes it, with no waiter, once an audio object's waveform
 * stands beside it. The loop tells every live Project referencing a live row
 * stored under its key, in any studio (`listProjectsReferencingStorageKey`),
 * naming one of those rows (`publishAssetPeaksReady(projectId, assetId,
 * publicUrl)`; the page matches the audio by its address); it promotes no job. A publish that fails is the
 * "processing failed" case: not acknowledged, retried after `error_backoff_ms`.
 * A repeated message just tells the pages again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  listLiveByStorageKey: vi.fn(),
  listProjectsReferencingStorageKey: vi.fn(),
  publishAssetPeaksReady: vi.fn(),
  settleMeasuredUpload: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

/** The pull-loop figures `config/worker.yaml` gives (design 4.4). */
const PULL = {
  wait_ms: 20_000,
  batch_size: 10,
  visibility_timeout_ms: 60_000,
  wake_retry_delay_ms: 1_000,
  error_backoff_ms: 5_000,
};

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ poll_interval: 3_000, completion_pull: PULL }),
  assetRepo: {
    // Every live row under one storage key; the design names no function for
    // it (4.2: "同一 key 可有多行"), so this name is the test's choice.
    listLiveByStorageKey: h.listLiveByStorageKey,
    listProjectsReferencingStorageKey: h.listProjectsReferencingStorageKey,
  },
  getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://cdn.example/${key}` }),
  publishAssetPeaksReady: h.publishAssetPeaksReady,
}));
vi.mock("@breatic/domain", async () => ({
  measuredFromMessage: (await import("@domain/asset/measured-message.js")).measuredFromMessage,
  uploadFinishService: { settleMeasuredUpload: h.settleMeasuredUpload },
  settleMeasuredUpload: h.settleMeasuredUpload,
  INGEST_SIDE_EFFECT_EVENTS: {},
  urlIngestFailureLevel: () => "info",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const AUDIO_KEY = "audio/2026-11-19/1_00000000-0000-4000-8000-000000000001.mp3";

const PEAKS_READY = {
  kind: "peaks_ready",
  objectId: AUDIO_KEY,
  source: "pk_0123456789abcdef0123456789abcdef01234567",
  status: "done",
};

const jobs = { getJob: vi.fn(), enqueueSettlement: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  // Two Studios uploaded the same bytes: two rows under one key.
  h.listLiveByStorageKey.mockResolvedValue([
    { id: "asset-a", storageKey: AUDIO_KEY },
    { id: "asset-b", storageKey: AUDIO_KEY },
  ]);
  // A paste reused the key in another studio's Project: one query finds all three.
  h.listProjectsReferencingStorageKey.mockResolvedValue(["project-1", "project-2", "project-3"]);
  h.publishAssetPeaksReady.mockResolvedValue(undefined);
});

describe("a peaks-ready message", () => {
  it("tells every Project referencing a row under the key, and is acknowledged without waking a job", async () => {
    const decision = await routeCompletion(PEAKS_READY, jobs);

    expect(decision).toEqual({ ack: true });
    const url = `https://cdn.example/${AUDIO_KEY}`;
    expect(h.publishAssetPeaksReady.mock.calls.sort()).toEqual(
      [
        ["project-1", "asset-a", url],
        ["project-2", "asset-a", url],
        ["project-3", "asset-a", url],
      ].sort(),
    );
    expect(jobs.getJob).not.toHaveBeenCalled();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("is retried after the error backoff when a publish fails", async () => {
    h.publishAssetPeaksReady.mockRejectedValueOnce(new Error("redis down"));

    const decision = await routeCompletion(PEAKS_READY, jobs);

    expect(decision).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(h.error).toHaveBeenCalled();
  });

  it("tells the pages again when the same message comes twice", async () => {
    await routeCompletion(PEAKS_READY, jobs);
    await routeCompletion(PEAKS_READY, jobs);

    expect(h.publishAssetPeaksReady).toHaveBeenCalledTimes(6);
  });

  it("tells nobody when no live row is left under the key", async () => {
    h.listLiveByStorageKey.mockResolvedValue([]);

    expect(await routeCompletion(PEAKS_READY, jobs)).toEqual({ ack: true });
    expect(h.publishAssetPeaksReady).not.toHaveBeenCalled();
  });
});
