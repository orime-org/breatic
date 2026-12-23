// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media read sweep (inner#2379 design 8): it claims the objects whose
 * read is due, which counts the attempt and sets the next time, and asks the
 * ingest Worker to read each. A read the Worker refuses is logged and waits
 * for that next time; it stops neither the round nor the ones after it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";

const h = vi.hoisted(() => ({
  claimDueMediaReads: vi.fn(),
  startMediaMeasureAtIngest: vi.fn(),
  error: vi.fn(),
}));

const SWEEP = { interval_ms: 60_000, batch_size: 7, retry_delays_ms: [1_000, 2_000] };

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
    getWorkerConfig: () => ({ media_read_sweep: SWEEP }),
    getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
    assetRepo: { claimDueMediaReads: h.claimDueMediaReads },
    logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
  };
});
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  startMediaMeasureAtIngest: h.startMediaMeasureAtIngest,
}));

import { coverKeyFor } from "@breatic/core";
import { sweepMediaReads } from "@worker/handlers/media-read-sweep.js";

const DUE = new Date("2026-12-22T08:00:00.123Z");
const FILM = { storageKey: "video/2026-12-22/a.mp4", mimeType: "video/mp4", dueAt: DUE };
const SOUND = { storageKey: "audio/2026-12-22/b.mp3", mimeType: "audio/mpeg", dueAt: DUE };

beforeEach(() => {
  vi.clearAllMocks();
  h.claimDueMediaReads.mockResolvedValue([FILM, SOUND]);
  h.startMediaMeasureAtIngest.mockResolvedValue(undefined);
});

describe("sweepMediaReads", () => {
  it("claims a batch on the configured schedule and asks for each read, a film's with the place of its cover", async () => {
    await sweepMediaReads();

    expect(h.claimDueMediaReads).toHaveBeenCalledExactlyOnceWith(7, SWEEP.retry_delays_ms);
    expect(h.startMediaMeasureAtIngest.mock.calls).toEqual([
      ["https://ingest.example", "secret", {
        storageKey: FILM.storageKey, contentType: "video/mp4", coverKey: coverKeyFor(FILM.storageKey), dueAt: DUE.getTime(), budgetMs: 7_200_000,
      }],
      ["https://ingest.example", "secret", { storageKey: SOUND.storageKey, contentType: "audio/mpeg", dueAt: DUE.getTime(), budgetMs: 7_200_000 }],
    ]);
    expect(h.error).not.toHaveBeenCalled();
  });

  it("logs a read the Worker refused once, and still asks for the ones after it", async () => {
    const refused = new Error("503");
    h.startMediaMeasureAtIngest.mockRejectedValueOnce(refused);

    await expect(sweepMediaReads()).resolves.toBeUndefined();

    expect(h.startMediaMeasureAtIngest).toHaveBeenCalledTimes(2);
    expect(h.error).toHaveBeenCalledExactlyOnceWith({ err: refused, key: FILM.storageKey }, "media_read_start_failed");
  });

  it("asks for nothing when nothing is due", async () => {
    h.claimDueMediaReads.mockResolvedValue([]);

    await sweepMediaReads();

    expect(h.startMediaMeasureAtIngest).not.toHaveBeenCalled();
  });
});
