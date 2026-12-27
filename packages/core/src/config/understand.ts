// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Understand run loader (#2175).
 *
 * Reads `config/understand.yaml`: what a canvas run reading a node's media
 * into text is allowed to take in media size, output tokens and concurrency.
 *
 * Its own file rather than a section of the agent's, because the two are
 * separate runs with separate ceilings — the agent's are sized for a
 * conversation reading several pieces of media in turn, and these are sized
 * for one press producing one task.
 */

import { z } from "zod";
import { readConfigYaml } from "@core/config/read-config-yaml.js";

const understandConfigSchema = z.object({
  max_media_bytes: z.number().int().positive().default(20_971_520),
  max_output_tokens: z.number().int().positive().default(65_536),
  transcribe_max_output_tokens: z.number().int().positive().default(65_536),
  max_concurrent: z.number().int().positive().default(5),
  long_media: z.object({
    max_source_bytes: z.number().int().positive().default(2_147_483_648),
    max_sources: z.number().int().positive().default(10),
    max_segment_bytes: z.number().int().positive().default(20_000_000),
    audio_core_seconds: z.number().int().positive().default(300),
    max_active_leaves: z.number().int().positive().default(512),
    max_concurrent_encoders: z.number().int().positive().default(2),
    operation_lease_ms: z.number().int().positive().default(30_000),
    container_class: z.literal("LongMediaContainerStd4").default("LongMediaContainerStd4"),
    container_max_instances: z.number().int().positive().default(2),
    profile_version: z.string().min(1).max(64).default("source-file-v2"),
    audio_codec: z.string().min(1).max(32).default("libmp3lame"),
    audio_bitrate: z.number().int().positive().default(128_000),
    video_codec: z.string().min(1).max(32).default("libx264"),
    video_crf: z.number().int().min(0).max(51).default(23),
    video_audio_codec: z.string().min(1).max(32).default("aac"),
    video_audio_bitrate: z.number().int().positive().default(128_000),
    video_max_long_side: z.number().int().positive().default(1280),
    video_max_short_side: z.number().int().positive().default(720),
    video_max_bitrate: z.number().int().positive().default(2_000_000),
    video_buffer_bits: z.number().int().positive().default(4_000_000),
    segment_headroom_ratio: z.number().min(0).lt(1).default(0.05),
  }).strict().default({
    max_source_bytes: 2_147_483_648,
    max_sources: 10,
    max_segment_bytes: 20_000_000,
    audio_core_seconds: 300,
    max_active_leaves: 512,
    max_concurrent_encoders: 2,
    operation_lease_ms: 30_000,
    container_class: "LongMediaContainerStd4",
    container_max_instances: 2,
    profile_version: "source-file-v2",
    audio_codec: "libmp3lame",
    audio_bitrate: 128_000,
    video_codec: "libx264",
    video_crf: 23,
    video_audio_codec: "aac",
    video_audio_bitrate: 128_000,
    video_max_long_side: 1280,
    video_max_short_side: 720,
    video_max_bitrate: 2_000_000,
    video_buffer_bits: 4_000_000,
    segment_headroom_ratio: 0.05,
  }),
});

/** Validated understand configuration. */
export type UnderstandConfig = z.infer<typeof understandConfigSchema>;

let _cached: Readonly<UnderstandConfig> | null = null;

/**
 * Load the understand run's ceilings from YAML.
 * @returns Frozen, validated config, memoized after the first read.
 * @throws {z.ZodError} When a value is malformed.
 */
export function getUnderstandConfig(): Readonly<UnderstandConfig> {
  if (_cached) return _cached;

  const parsed = understandConfigSchema.parse(readConfigYaml("understand"));
  _cached = Object.freeze({ ...parsed, long_media: Object.freeze(parsed.long_media) });
  return _cached;
}
