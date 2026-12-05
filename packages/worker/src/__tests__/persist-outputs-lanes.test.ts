// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a generation's output is stored as, and what is left to `persistOutputs` (#181, inner#2072 design 4.7).
 *
 * A model run's outputs are stored through the ingest Worker against grants opened once the vendor returned
 * (`aigc-output-storage.test.ts`): each grant's key and declared type come from `outputKindOf`. What reaches
 * `persistOutputs` is a run that is not a model run: a container tool's outputs, already registered objects of ours,
 * and a reading's text. An output that would still need storing there is a fault, never stored a second way.
 *
 * No real Redis / DB / storage — everything is mocked.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const mockResolve = vi.hoisted(() => vi.fn());

vi.mock("@worker/services/project-media.service.js", () => ({
  resolveRegisteredProjectMedia: mockResolve,
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStorageAdapter: vi.fn().mockResolvedValue({
    // Only a URL already in our own bucket answers a key.
    keyFromUrl: (url: string) =>
      url.startsWith("https://our-bucket/") ? url.slice("https://our-bucket/".length) : null,
    publicUrl: (key: string) => `https://our-bucket/${key}`,
  }),
  getStreamRedis: vi.fn(),
  getRedis: vi.fn(),
  env: { ENV: "test", CREDIT_MULTIPLIER: 1 },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof domainModule>()),
  // The catalog serves only models with a key set, and tests set none; this
  // holds the one entry the vocal separation tool is pinned to, with an output type declared for the case below.
  modelCatalog: {
    getModelCatalog: () => ({
      image: [],
      video: [],
      audio: [{ name: "vocal-remover", output_type: "audio/wav" }],
      tts: [],
      three_d: [],
    }),
  },
}));
vi.mock("ai", () => ({
  tool: (c: Record<string, unknown>) => c,
  generateText: vi.fn(),
  streamText: vi.fn(),
  stepCountIs: vi.fn(),
}));

import { declaredOutputType, outputKindOf, persistOutputs } from "@worker/handlers/dispatch.js";

const PROVIDER_URL = "https://provider.example/tmp/out.png";
const OURS = "https://our-bucket/image/2026-01-01/local-tool.png";

beforeEach(() => {
  mockResolve.mockReset().mockResolvedValue({
    assetId: "a1",
    fileUrl: OURS,
    kind: "video",
    coverUrl: "https://our-bucket/video/2026-01-01/1_uuid_cover.png",
    width: 1920,
    height: 1080,
    durationSeconds: 12.5,
    mimeType: "video/mp4",
    sizeBytes: 10,
  });
});

// inner#1305 §7.4: a model that declares what it returns is stored as that,
// key and served type alike; the rest keep the task type's.
describe("outputKindOf — what a model run's output is stored as", () => {
  it("names the key and the type after the model's declared output", () => {
    expect(outputKindOf("audio", "audio/wav")).toEqual({ taskType: "audio", ext: ".wav", contentType: "audio/wav" });
  });

  it("keeps the task type's when the model declares nothing", () => {
    expect(outputKindOf("audio", undefined)).toEqual({ taskType: "audio", ext: ".mp3", contentType: "audio/mpeg" });
    expect(outputKindOf("three_d", undefined)).toEqual({ taskType: "three_d", ext: ".glb", contentType: "model/gltf-binary" });
  });

  it("keeps the type inline bytes were answered as, under the task type's extension", () => {
    expect(outputKindOf("image", undefined, "image/webp")).toEqual({ taskType: "image", ext: ".png", contentType: "image/webp" });
  });

  // A mini-tool's job carries no model: a model tool's comes from the
  // registry, which is what its run is pinned to.
  it("reads the declared output of the model a mini-tool is pinned to", () => {
    expect(declaredOutputType(undefined, "audio.separate")).toBe("audio/wav");
  });

  // GIF and SVG are not uploadable, so ingest takes them only when the grant names
  // exactly what the bytes are (inner#2082).
  it("reads a GIF or SVG output format the run asked for as that type, under its own extension", () => {
    expect(declaredOutputType("gpt-image-2.6-sunburst-text-to-image", undefined, { output_format: "gif" })).toBe("image/gif");
    expect(declaredOutputType("gpt-image-2.6-flare-text-to-image", undefined, { output_format: "svg" })).toBe("image/svg+xml");
    expect(declaredOutputType("gpt-image-2.6-flare-text-to-image", undefined, { output_format: "png" })).toBeUndefined();
    expect(outputKindOf("image", "image/gif")).toEqual({ taskType: "image", ext: ".gif", contentType: "image/gif" });
    expect(outputKindOf("image", "image/svg+xml")).toEqual({ taskType: "image", ext: ".svg", contentType: "image/svg+xml" });
  });

  it("reads none for a container mini-tool or a model that declares nothing", () => {
    expect(declaredOutputType(undefined, "audio.denoise")).toBeUndefined();
    expect(declaredOutputType(undefined, undefined)).toBeUndefined();
  });
});

describe("persistOutputs — the outputs of a run that is not a model run", () => {
  it("pins an object of ours to its registered row, its cover and its numbers", async () => {
    const out = await persistOutputs([{ url: OURS }], { projectId: "p1" });

    expect(mockResolve).toHaveBeenCalledExactlyOnceWith("p1", OURS);
    expect(out[0]).toMatchObject({
      url: OURS,
      asset_id: "a1",
      cover_url: "https://our-bucket/video/2026-01-01/1_uuid_cover.png",
      width: 1920,
      height: 1080,
      duration_seconds: 12.5,
    });
  });

  it("passes a reading's text through untouched", async () => {
    const out = await persistOutputs([{ content: "https://looks-like-a-link but is a sentence" }], { projectId: "p1" });

    expect(out).toEqual([{ content: "https://looks-like-a-link but is a sentence" }]);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("refuses a link not in our storage, storing nothing a second way", async () => {
    await expect(persistOutputs([{ url: PROVIDER_URL }], { projectId: "p1" })).rejects.toThrow(PROVIDER_URL);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("refuses bytes held in this process", async () => {
    await expect(
      persistOutputs([{ extra: { buffer: Buffer.from("gen-bytes"), contentType: "image/png" } }], { projectId: "p1" }),
    ).rejects.toThrow();
  });
});
