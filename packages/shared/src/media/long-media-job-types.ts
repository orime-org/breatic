// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Immutable identity and resource limits for one long-media job. */
export interface LongMediaJobRequest {
  protocolVersion: 1;
  jobId: string;
  operationId: string;
  sourceIndex: number;
  source: {
    key: string;
    sha256: string;
    sizeBytes: number;
  };
  profileId: string;
  profileVersion: string;
  encodingProfile: {
    audioCodec: string;
    /** Audio bits per second in an audio segment. */
    audioBitrate: number;
    videoCodec: string;
    videoCrf: number;
    videoAudioCodec: string;
    /** Audio bits per second in a video segment. */
    videoAudioBitrate: number;
    /** The most a video segment's longer and shorter frame sides may be (only shrunk, never enlarged). */
    videoMaxLongSide: number;
    videoMaxShortSide: number;
    /** Video peak bits per second and decoder buffer bits: with the audio rate they bound a segment's size before it is encoded. */
    videoMaxBitrate: number;
    videoBufferBits: number;
  };
  limitsSnapshot: {
    maxSourceBytes: number;
    maxSources: number;
    maxSegmentBytes: number;
    audioCoreSeconds: number;
    videoCoreSeconds: number;
    maxActiveLeaves: number;
    maxConcurrentSegments: number;
  };
  deadlineAt: number;
  requestDigest: string;
}

/** Registered source facts resolved before a long-media job is submitted. */
export type LongMediaSourceReference = LongMediaJobRequest["source"] & { mimeType: string };

/** Canonical request fields before adding the digest. */
export type LongMediaJobPayload = Omit<LongMediaJobRequest, "requestDigest">;
