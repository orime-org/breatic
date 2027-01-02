// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The MP3 copy of an audio a model does not take as it is (inner#2134), as the media container makes it. */
export interface ModelAudioSpec {
  version: 1;
  /** Its bitrate, in kilobits a second. */
  kbps: number;
}

/** What became of a copy asked for: its size once it is stored, or that the file holds no sound or it was not made. */
export type ModelAudioRead =
  | { outcome: "generated" | "existing"; sizeBytes: number; mediaType: "audio/mpeg" }
  | { outcome: "none" | "failed" };

/** The most a copy may weigh: the ingest Worker holds the whole of it in memory while it stores it. */
export const MODEL_AUDIO_MAX_BYTES = 24_000_000;
