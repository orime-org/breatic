// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pictures of a run its model does not take as they are (inner#2134): each is made into a JPEG it takes by the
 * ingest Worker, which the task waits for asleep, and made smaller again while the JPEG is still too large a file.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";

const h = vi.hoisted(() => {
  const facts: Record<string, unknown> = {};
  return { facts, start: vi.fn(), read: vi.fn(), error: vi.fn() };
});

vi.mock("@breatic/core", () => ({
  env: { INGEST_BASE_URL: "https://ingest", INGEST_SHARED_SECRET: "secret" },
  logger: { error: h.error },
  getWorkerConfig: () => ({ request_retention_ms: 3_600_000 }),
  getStorageAdapter: async () => ({
    keyFromUrl: (url: string) => url.replace("https://assets/", ""),
    publicUrl: (key: string) => `https://assets/${key}`,
  }),
}));
vi.mock("@breatic/domain", () => ({
  sourceFactsOf: async (params: Record<string, unknown>) =>
    Object.fromEntries(Object.values(params).flat().filter((url) => String(url) in h.facts).map((url) => [url, h.facts[String(url)]])),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  startMediaReadAtIngest: h.start,
  readMediaReadAtIngest: h.read,
}));
vi.mock("@worker/handlers/final-check.js", () => ({ resumeAtFor: () => 777 }));

import { UploadHttpError } from "@breatic/shared";
import { preparedPictures } from "@worker/handlers/prepare-pictures.js";

const BIG = "https://assets/u/big.png";
const WEBP = "https://assets/u/small.webp";
const FINE = "https://assets/u/fine.jpg";
const PARAMS = {
  image: { type: "file", accepts: "image" as const, containers: ["jpg", "jpeg", "png"], max_bytes: 10_000_000, max_side: 4000 },
  images: { type: "list", accepts: "image" as const, containers: ["jpg", "jpeg", "png"], max_bytes: 10_000_000 },
  videos: { type: "list", accepts: "video" as const, max_bytes: 1 },
};
const DEADLINE = Date.now() + 60_000;
const RUN = { taskId: "task-1", deadlineAt: DEADLINE, waiter: { queue: "tasks" as const, jobId: "job-1" } };

/** Every JPEG the Worker holds by the side it was asked at; a side not there has no request yet. */
let made: Record<number, unknown>;

/**
 * A record of a finished read.
 * @param agentPicture - What it says of the JPEG.
 * @returns The record.
 */
const done = (agentPicture: unknown): unknown => ({ state: "done", result: { agentPicture }, failure: null });

beforeEach(() => {
  vi.clearAllMocks();
  made = {};
  h.facts = {
    [BIG]: { width: 8000, height: 4000, bytes: 20_000_000, mimeType: "image/png", duration: null },
    [WEBP]: { width: 1000, height: 800, bytes: 90_000, mimeType: "image/webp", duration: null },
    [FINE]: { width: 1000, height: 800, bytes: 90_000, mimeType: "image/jpeg", duration: null },
  };
  h.start.mockResolvedValue(undefined);
  h.read.mockImplementation(async (_base: string, _secret: string, { requestId }: { requestId: string }) => {
    const record = made[Number(/-(\d+)-q90/.exec(requestId)![1])];
    if (record === undefined) throw new UploadHttpError(404, null);
    return record;
  });
});

describe("preparedPictures", () => {
  it("sends files the model takes, and files nothing is known of, as they are, and asks the Worker for nothing", async () => {
    const params = { image: FINE, images: ["https://elsewhere/x.webp", FINE], videos: [BIG], seed: 3 };
    expect(await preparedPictures(params, PARAMS, RUN)).toEqual(params);
    expect(h.read).not.toHaveBeenCalled();
  });

  it("asks for a JPEG at the side the model takes and sleeps until the final check, its message waking the job", async () => {
    await expect(preparedPictures({ image: BIG }, PARAMS, RUN)).rejects.toMatchObject({ name: "StillRunning", resumeAt: 777 });
    expect(h.start).toHaveBeenCalledWith("https://ingest", "secret", {
      storageKey: "u/big.png",
      contentType: "image/png",
      agentPicture: { version: 1, longEdge: 4000, quality: 90 },
      requestId: "task-1:u/big.png.agent-v1-4000-q90.jpg",
      deadlineAt: DEADLINE,
      waiter: { queue: "tasks", jobId: "job-1" },
      retentionMs: 3_600_000,
    });
  });

  it("asks for every picture of the run in one go", async () => {
    await expect(preparedPictures({ image: BIG, images: [FINE, WEBP] }, PARAMS, RUN)).rejects.toMatchObject({ name: "StillRunning" });
    expect(h.start.mock.calls.map(([, , { storageKey }]) => storageKey).sort()).toEqual(["u/big.png", "u/small.webp"]);
  });

  it("waits on, and asks no second time, while one is still being made", async () => {
    made[4000] = { state: "running", result: null, failure: null };
    await expect(preparedPictures({ image: BIG }, PARAMS, RUN)).rejects.toMatchObject({ name: "StillRunning" });
    expect(h.start).not.toHaveBeenCalled();
  });

  it("sends the JPEG made in the picture's place, the others beside it untouched and in order", async () => {
    made[1000] = done({ outcome: "generated", sizeBytes: 80_000, mediaType: "image/jpeg" });
    expect(await preparedPictures({ images: [FINE, WEBP], seed: 3 }, PARAMS, RUN)).toEqual({ images: [FINE, "https://assets/u/small.webp.agent-v1-1000-q90.jpg"], seed: 3 });
  });

  it.each([
    ["still too large a file", done({ outcome: "existing", sizeBytes: 10_000_001, mediaType: "image/jpeg" })],
    ["one that could not be made", done({ outcome: "failed" })],
    ["a request that failed", { state: "failed", result: null, failure: "read_failed" }],
  ])("asks for a smaller one after %s", async (_what, record) => {
    made[4000] = record;
    await expect(preparedPictures({ image: BIG }, PARAMS, RUN)).rejects.toMatchObject({ name: "StillRunning" });
    expect(h.start.mock.calls.map(([, , { agentPicture }]) => agentPicture.longEdge)).toEqual([3000]);

    made[3000] = done({ outcome: "generated", sizeBytes: 9_000_000, mediaType: "image/jpeg" });
    expect(await preparedPictures({ image: BIG }, PARAMS, RUN)).toEqual({ image: "https://assets/u/big.png.agent-v1-3000-q90.jpg" });
  });

  it("sends the original, and logs it, once no smaller one is worth making", async () => {
    for (const edge of [4000, 3000, 2250, 1687, 1265]) made[edge] = done({ outcome: "failed" });
    expect(await preparedPictures({ image: BIG }, PARAMS, RUN)).toEqual({ image: BIG });
    expect(h.start).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledOnce();
  });

  it("sends the original at once, and logs it, for a file that holds no picture", async () => {
    made[4000] = done({ outcome: "none" });
    expect(await preparedPictures({ image: BIG }, PARAMS, RUN)).toEqual({ image: BIG });
    expect(h.start).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledOnce();
  });

  it.each(["read", "start"] as const)("sends the original, and logs it, when the Worker does not answer the %s", async (call) => {
    h[call].mockRejectedValue(new UploadHttpError(503, null));
    expect(await preparedPictures({ image: BIG }, PARAMS, RUN)).toEqual({ image: BIG });
    expect(h.error).toHaveBeenCalledOnce();
  });
});
