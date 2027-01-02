// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1521: the application asks provider why no upstream takes a run, with the run laid out the way it is priced and
 * sent, so a refusal names the limit before anything is held. These read the real config files.
 */

import type * as coreModule from "@breatic/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioAssetEntity } from "@breatic/shared";

import { inputRefusalFor } from "../model-catalog.js";
import { restoreProcessEnv, useEnvWithKeys } from "./catalog-env.js";

const ledger = vi.hoisted(() => ({ rows: new Map<string, unknown>(), asked: [] as string[] }));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStorageAdapter: async () => ({ keyFromUrl: (url: string) => (url.startsWith("https://ours/") ? url.slice("https://ours/".length) : null) }),
}));
vi.mock("@domain/asset/asset.repo.js", () => ({
  findLiveByStorageKey: async (key: string) => {
    ledger.asked.push(key);
    return ledger.rows.get(key) ?? null;
  },
}));

afterAll(() => {
  restoreProcessEnv();
});

const GEMINI = "gemini-3.8-flash-text-to-speech";
const PAIR = [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }];

describe("inputRefusalFor", () => {
  it("names Google's 4,000 bytes for a single voice past them, and refuses nothing at them", async () => {
    useEnvWithKeys(["WAVESPEED_API_KEY"]);
    expect(await inputRefusalFor(GEMINI, { params: { voice_id: "Kore" }, prompt: "x".repeat(4001) })).toMatchObject({
      limit: { field: "prompt", measure: "bytes", max: 4000 },
    });
    expect(await inputRefusalFor(GEMINI, { params: { voice_id: "Kore" }, prompt: "x".repeat(4000) })).toBeNull();
  });

  it("names the 100 lines for a longer dialogue", async () => {
    useEnvWithKeys(["WAVESPEED_API_KEY"]);
    const script = Array.from({ length: 101 }, (_, i) => `${i % 2 === 0 ? "Ava" : "Leo"}: line ${i}.`).join("\n");
    expect(await inputRefusalFor(GEMINI, { params: { speakers: PAIR, _stand_in_on: true }, prompt: script })).toMatchObject({
      limit: { field: "prompt", measure: "lines", max: 100 },
    });
  });

  it("refuses nothing for a model it does not know, or one with no key here", async () => {
    useEnvWithKeys(["WAVESPEED_API_KEY"]);
    expect(await inputRefusalFor("no-such-model", { params: {}, prompt: "x" })).toBeNull();
    useEnvWithKeys([]);
    expect(await inputRefusalFor(GEMINI, { params: {}, prompt: "x".repeat(9000) })).toBeNull();
  });
});

describe("inputRefusalFor on the files a run sends (inner#2134)", () => {
  const KLING = "kling-v4.0-reference-to-video";
  const clip: Partial<StudioAssetEntity> = { width: 1280, height: 720, sizeBytes: 1_000_000, mimeType: "video/mp4", durationSeconds: 5 };
  const SEEDANCE = "seedance-2.5-text-to-video";
  const run = (params: Record<string, unknown>) => inputRefusalFor(KLING, { params: { duration: 5, ...params }, prompt: "x" });

  beforeEach(() => {
    useEnvWithKeys(["WAVESPEED_API_KEY"]);
    ledger.rows.clear();
    ledger.asked.length = 0;
  });

  it("refuses a file the ledger measured over the model's limit, naming it", async () => {
    ledger.rows.set("small.mp4", clip);
    ledger.rows.set("wide.mp4", { ...clip, width: 8000 });
    expect(await run({ videos: ["https://ours/small.mp4"] })).toBeNull();
    expect(await run({ videos: ["https://ours/wide.mp4"] })).toMatchObject({ media: { field: "videos", name: "video", measure: "side", actual: { size: [8000, 720] } } });
  });

  // inner#2496: FLUX.3 takes an MP4 up to 50 MiB, its frame up to 2560 by 1440 whichever way it is turned.
  it.each([
    [{ width: 1440, height: 2560, sizeBytes: 52_428_800 }, null],
    [{ width: 3840, height: 2160 }, { measure: "pixels", max: 3_686_400 }],
    [{ sizeBytes: 52_428_801 }, { measure: "bytes", max: 52_428_800 }],
    [{ mimeType: "video/quicktime" }, { measure: "format", containers: ["mp4"] }],
  ])("holds a mini-tool's source to its model's limits (%o)", async (over, media) => {
    ledger.rows.set("clip.mp4", { ...clip, ...over });
    const refused = await inputRefusalFor("flux-3-video-upscale", { params: { video: "https://ours/clip.mp4", upscale_factor: 1.5, creativity: 1 }, prompt: "" });
    if (media === null) expect(refused).toBeNull();
    else expect(refused).toMatchObject({ media });
  });

  it("holds nothing against a file it does not know: not ours, not in the ledger, not measured, or not made yet", async () => {
    ledger.rows.set("new.mp4", { ...clip, width: null, height: null });
    expect(await run({ videos: ["https://elsewhere/a.mp4"] })).toBeNull();
    expect(await run({ videos: ["https://ours/gone.mp4"] })).toBeNull();
    expect(await run({ videos: ["https://ours/new.mp4"] })).toBeNull();
    expect(await run({ images: ["wired 1"] })).toBeNull();
    expect(ledger.asked).toEqual(["gone.mp4", "new.mp4"]);
  });

  it("reads the lengths the caller leaves out off the ledger, and keeps those it gives", async () => {
    ledger.rows.set("long.mp4", { ...clip, durationSeconds: 60 });
    expect(await inputRefusalFor(SEEDANCE, { params: { duration: 5, videos: ["https://ours/long.mp4"] }, prompt: "x" })).toMatchObject({ limit: { field: "videos", measure: "seconds", max: 30 } });
    expect(await inputRefusalFor(SEEDANCE, { params: { duration: 5, videos: ["https://ours/long.mp4"] }, prompt: "x", durations: { videos: [5] } })).toBeNull();
  });
});
