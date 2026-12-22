// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import {
  computeLongMediaJobRequestDigest,
  LongMediaJobRequestSchema,
  readLongMediaJobRequest,
  verifyLongMediaJobRequest,
} from "@shared/media/long-media-job.js";

const request = {
  protocolVersion: 1 as const,
  jobId: "operation-1:source-0",
  operationId: "operation-1",
  sourceIndex: 0,
  source: {
    key: "studio/project/source.mp4",
    sha256: "a".repeat(64),
    sizeBytes: 1_000_000,
  },
  profileId: "source-file-v1",
  profileVersion: "source-file-v1",
  encodingProfile: {
    audioCodec: "libmp3lame",
    audioBitrate: 128000,
    videoCodec: "libx264",
    videoCrf: 23,
    videoAudioCodec: "aac",
    videoAudioBitrate: 128_000,
    videoMaxLongSide: 1280,
    videoMaxShortSide: 720,
    videoMaxBitrate: 2_000_000,
    videoBufferBits: 4_000_000,
  },
  limitsSnapshot: {
    maxSourceBytes: 2_147_483_648,
    maxSources: 10,
    maxSegmentBytes: 20_000_000,
    audioCoreSeconds: 300,
    videoCoreSeconds: 60,
    maxActiveLeaves: 512,
    maxConcurrentSegments: 1,
  },
  deadlineAt: 1_800_000_000_000,
  requestDigest: "b".repeat(64),
};

describe("long media job requests", () => {
  it("identifies an immutable source by its key, measured hash, and size", () => {
    expect(LongMediaJobRequestSchema.safeParse(request).success).toBe(true);
  });

  it("accepts the versioned immutable source and budget snapshot", () => {
    expect(readLongMediaJobRequest(request)).toEqual(request);
  });

  it("rejects unknown fields at every request boundary", () => {
    expect(LongMediaJobRequestSchema.safeParse({ ...request, studioId: "studio-1" }).success).toBe(false);
    expect(LongMediaJobRequestSchema.safeParse({ ...request, source: { ...request.source, url: "https://example.invalid" } }).success).toBe(false);
    expect(LongMediaJobRequestSchema.safeParse({ ...request, limitsSnapshot: { ...request.limitsSnapshot, unbounded: true } }).success).toBe(false);
  });

  it("rejects unsupported versions, invalid source fingerprints, and invalid limits", () => {
    expect(LongMediaJobRequestSchema.safeParse({ ...request, protocolVersion: 2 }).success).toBe(false);
    expect(LongMediaJobRequestSchema.safeParse({ ...request, source: { ...request.source, sha256: "not-a-digest" } }).success).toBe(false);
    expect(LongMediaJobRequestSchema.safeParse({ ...request, limitsSnapshot: { ...request.limitsSnapshot, maxActiveLeaves: 0 } }).success).toBe(false);
  });

  it("fails closed when a caller reads a malformed job request", () => {
    expect(() => readLongMediaJobRequest({ ...request, deadlineAt: -1 })).toThrow("The long media job request is invalid");
  });

  it("binds the request digest to the immutable job payload", async () => {
    const { requestDigest: _requestDigest, ...payload } = request;
    const digest = await computeLongMediaJobRequestDigest(payload);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    await expect(verifyLongMediaJobRequest({ ...payload, requestDigest: digest })).resolves.toMatchObject(payload);
    await expect(verifyLongMediaJobRequest({ ...payload, requestDigest: "c".repeat(64) })).rejects.toThrow(
      "The long media job request digest does not match its payload",
    );
  });

  it("binds the encoding profile to the immutable job digest", async () => {
    const { requestDigest: _requestDigest, ...payload } = request;
    const digest = await computeLongMediaJobRequestDigest(payload);

    await expect(verifyLongMediaJobRequest({ ...payload, requestDigest: digest })).resolves.toMatchObject(payload);
    await expect(verifyLongMediaJobRequest({
      ...payload,
      encodingProfile: { ...payload.encodingProfile, videoCrf: 24 },
      requestDigest: digest,
    })).rejects.toThrow("The long media job request digest does not match its payload");
  });

  it("binds the per-job segment concurrency limit to the immutable job digest", async () => {
    const { requestDigest: _requestDigest, ...payload } = request;
    const digest = await computeLongMediaJobRequestDigest(payload);

    await expect(verifyLongMediaJobRequest({ ...payload, requestDigest: digest })).resolves.toMatchObject(payload);
    await expect(verifyLongMediaJobRequest({
      ...payload,
      limitsSnapshot: { ...payload.limitsSnapshot, maxConcurrentSegments: 2 },
      requestDigest: digest,
    })).rejects.toThrow("The long media job request digest does not match its payload");
  });
});
