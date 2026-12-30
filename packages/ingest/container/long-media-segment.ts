// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Readable } from "node:stream";

import type { LongMediaJobRequest } from "@shared/media/long-media-job-types.js";
import { landingDemuxer, landingMatrix, longMediaSegmentArgs, PROBE_MAX_BYTES, seekBeforeLanding, seekLandingArgs } from "@ingest/probe-command.js";
import { runToolBounded } from "./run-tool.js";
import { readServedObject } from "@ingest/container/served-object-read.js";
import { writeParts, type WriteTarget } from "@ingest/container/mini-tool-run.js";

/** The Container's request to encode and write one source-time segment. */
export interface LongMediaSegmentRunRequest {
  objectUrl: string;
  /** One PUT address (Cloudflare), or a part-write target on a platform whose gateway caps request bodies (inner#2181 design 4.7.3). */
  outputUrl: WriteTarget;
  reportUrl: string;
  mediaKind: "audio" | "video";
  interval: { startUs: string; endUs: string };
  /** The source's video stream the probe selected; null for an audio segment. */
  videoStreamIndex: number | null;
  profile: LongMediaJobRequest["encodingProfile"];
  maxOutputBytes: number;
  deadlineAt: number;
}

/**
 * Whether a value is a write target: an address, or a part-write target.
 * @param value - The untrusted value.
 * @returns True for either shape.
 */
function isWriteTarget(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  return Object.keys(target).length === 2 && typeof target.parts === "string" &&
    Number.isSafeInteger(target.partSize) && (target.partSize as number) > 0;
}

/**
 * Read one strict Container segment request.
 * @param value - The untrusted request body.
 * @returns The validated segment request, or null when any field is malformed.
 * @throws {never} This parser returns null for invalid input.
 */
export function readLongMediaSegmentRunRequest(value: unknown): LongMediaSegmentRunRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const sent = value as Record<string, unknown>;
  const expectedKeys = [
    "objectUrl", "outputUrl", "reportUrl", "mediaKind", "interval", "videoStreamIndex", "profile", "maxOutputBytes", "deadlineAt",
  ];
  if (Object.keys(sent).length !== expectedKeys.length || expectedKeys.some((key) => !(key in sent))) return null;
  if (typeof sent.objectUrl !== "string" || !isWriteTarget(sent.outputUrl) || typeof sent.reportUrl !== "string" ||
      (sent.mediaKind !== "audio" && sent.mediaKind !== "video") ||
      !Number.isSafeInteger(sent.maxOutputBytes) || (sent.maxOutputBytes as number) < 1 ||
      !Number.isSafeInteger(sent.deadlineAt) || (sent.deadlineAt as number) < 1) return null;
  const videoStreamIndex = sent.videoStreamIndex;
  if (sent.mediaKind === "video"
    ? !Number.isSafeInteger(videoStreamIndex) || (videoStreamIndex as number) < 0
    : videoStreamIndex !== null) return null;
  if (typeof sent.interval !== "object" || sent.interval === null || Array.isArray(sent.interval)) return null;
  const interval = sent.interval as Record<string, unknown>;
  if (Object.keys(interval).length !== 2 || typeof interval.startUs !== "string" || typeof interval.endUs !== "string" ||
      !/^(0|-?[1-9][0-9]*)$/u.test(interval.startUs) || !/^(0|-?[1-9][0-9]*)$/u.test(interval.endUs) ||
      BigInt(interval.startUs) >= BigInt(interval.endUs)) return null;
  if (typeof sent.profile !== "object" || sent.profile === null || Array.isArray(sent.profile)) return null;
  const profile = sent.profile as Record<string, unknown>;
  const profileKeys = [
    "audioCodec", "audioBitrate", "videoCodec", "videoCrf", "videoAudioCodec", "videoAudioBitrate",
    "videoMaxLongSide", "videoMaxShortSide", "videoMaxBitrate", "videoBufferBits",
  ];
  const positive = (field: unknown): boolean => Number.isSafeInteger(field) && (field as number) > 0;
  if (Object.keys(profile).length !== profileKeys.length || profileKeys.some((key) => !(key in profile)) ||
      typeof profile.audioCodec !== "string" || profile.audioCodec.length < 1 || profile.audioCodec.length > 32 ||
      !positive(profile.audioBitrate) ||
      typeof profile.videoCodec !== "string" || profile.videoCodec.length < 1 || profile.videoCodec.length > 32 ||
      !Number.isInteger(profile.videoCrf) || (profile.videoCrf as number) < 0 || (profile.videoCrf as number) > 51 ||
      typeof profile.videoAudioCodec !== "string" || profile.videoAudioCodec.length < 1 || profile.videoAudioCodec.length > 32 ||
      !positive(profile.videoAudioBitrate) || !positive(profile.videoMaxLongSide) || !positive(profile.videoMaxShortSide) ||
      !positive(profile.videoMaxBitrate) || !positive(profile.videoBufferBits)) return null;

  return {
    objectUrl: sent.objectUrl,
    outputUrl: sent.outputUrl as WriteTarget,
    reportUrl: sent.reportUrl,
    mediaKind: sent.mediaKind,
    interval: { startUs: interval.startUs, endUs: interval.endUs },
    videoStreamIndex: videoStreamIndex as number | null,
    profile: {
      audioCodec: profile.audioCodec,
      audioBitrate: profile.audioBitrate as number,
      videoCodec: profile.videoCodec,
      videoCrf: profile.videoCrf as number,
      videoAudioCodec: profile.videoAudioCodec,
      videoAudioBitrate: profile.videoAudioBitrate as number,
      videoMaxLongSide: profile.videoMaxLongSide as number,
      videoMaxShortSide: profile.videoMaxShortSide as number,
      videoMaxBitrate: profile.videoMaxBitrate as number,
      videoBufferBits: profile.videoBufferBits as number,
    },
    maxOutputBytes: sent.maxOutputBytes as number,
    deadlineAt: sent.deadlineAt as number,
  };
}

/** Dependencies that let the segment protocol run without a real Container. */
export interface LongMediaSegmentRunDeps {
  now(): number;
  encode(
    objectUrl: string,
    mediaKind: "audio" | "video",
    interval: LongMediaSegmentRunRequest["interval"],
    profile: LongMediaJobRequest["encodingProfile"],
    videoStreamIndex: number | null,
    maxOutputBytes: number,
    signal: AbortSignal,
  ): Promise<Buffer | "over_cap" | null>;
  write(outputUrl: WriteTarget, bytes: Buffer, signal: AbortSignal): Promise<number>;
  report(reportUrl: string, result: "oversize" | "failed"): Promise<void>;
}

/**
 * Encode one source-time interval and send its complete bytes to the authorized Worker output.
 * @param request - Source, output, profile, interval and operation deadline.
 * @param deps - The encoder, intercepted Worker routes and clock.
 * @returns Nothing; a complete output or its measured state is persisted by the Worker route.
 */
export async function runLongMediaSegment(
  request: LongMediaSegmentRunRequest,
  deps: LongMediaSegmentRunDeps = LONG_MEDIA_SEGMENT_DEPS,
): Promise<void> {
  const remainingMs = request.deadlineAt - deps.now();
  if (remainingMs <= 0) {
    await deps.report(request.reportUrl, "failed");
    return;
  }
  const signal = AbortSignal.timeout(remainingMs);
  let encoded: Buffer | "over_cap" | null;
  try {
    encoded = await deps.encode(
      request.objectUrl,
      request.mediaKind,
      request.interval,
      request.profile,
      request.videoStreamIndex,
      request.maxOutputBytes,
      signal,
    );
  } catch (err) {
    console.error("long_media_segment_encode_failed", {
      report: request.reportUrl,
      mediaKind: request.mediaKind,
      interval: request.interval,
      err: err instanceof Error ? err.message : String(err),
    });
    encoded = null;
  }
  if (encoded === "over_cap") {
    await deps.report(request.reportUrl, "oversize");
    return;
  }
  if (encoded === null) {
    await deps.report(request.reportUrl, "failed");
    return;
  }

  let status: number;
  try {
    status = await deps.write(request.outputUrl, encoded, signal);
  } catch {
    await deps.report(request.reportUrl, "failed");
    return;
  }
  if (status === 200 || status === 409 || status === 413) return;
  if (status === 503) return;
  await deps.report(request.reportUrl, "failed");
}

/**
 * The input seek that opens a video segment no later than its start: the start itself, moved back while the keyframe it
 * lands on is presented after the start (`seekBeforeLanding`), one one-packet ffprobe per try.
 * @param objectUrl - The loopback reader's URL of the source the Worker serves.
 * @param startUs - The segment's start.
 * @param signal - The segment's deadline.
 * @returns The seek in microseconds and the demuxer options the probe searched with (`landingDemuxer`), and the
 * matrix it read off the source (`landingMatrix`).
 * @throws {Error} When ffprobe fails, so the segment fails rather than lose its first frames.
 */
async function seekNotPastLanding(objectUrl: string, startUs: bigint, signal: AbortSignal): Promise<{ seekUs: bigint; demuxer: readonly string[]; colorSpace?: string }> {
  let [seekUs, lastDtsUs]: [bigint, bigint | null] = [startUs, null];
  for (;;) {
    const answer = await runToolBounded("ffprobe", seekLandingArgs(objectUrl, seekUs), { maxBytes: PROBE_MAX_BYTES, signal });
    if (answer === null || answer === "over_cap") throw new Error("The long media segment's seek probe failed");
    const text = answer.toString("utf8");
    const next = seekBeforeLanding(startUs, seekUs, text, lastDtsUs);
    if (next === null) return { seekUs, demuxer: landingDemuxer(text), colorSpace: landingMatrix(text) };
    [seekUs, lastDtsUs] = [next.seekUs, next.dtsUs];
  }
}

/** The production encoder and intercepted Worker calls. */
const LONG_MEDIA_SEGMENT_DEPS: LongMediaSegmentRunDeps = {
  now: () => Date.now(),
  encode: async (objectUrl, mediaKind, interval, profile, videoStreamIndex, maxOutputBytes, signal) => {
    // The seek probes and the encode both read through the loopback reader: FFmpeg's own read exits 0 after a dropped
    // connection with the part it read (a seek probe with no packet, an MP3 segment of its ID3 header alone), where this
    // read resumes the drop or fails the segment.
    return readServedObject(objectUrl, signal, async (local) => {
      const seek = mediaKind === "video" ? await seekNotPastLanding(local, BigInt(interval.startUs), signal) : { seekUs: BigInt(interval.startUs), demuxer: [] };
      return runToolBounded("ffmpeg", longMediaSegmentArgs(local, mediaKind, interval, profile, videoStreamIndex, seek.seekUs, seek.demuxer, seek.colorSpace), { maxBytes: maxOutputBytes, signal });
    });
  },
  write: async (outputUrl, bytes, signal) => {
    if (typeof outputUrl !== "string") return writeParts(outputUrl, Readable.from([bytes]), signal);
    const response = await fetch(outputUrl, { method: "PUT", body: bytes, signal });
    await response.body?.cancel();
    return response.status;
  },
  report: async (reportUrl, outcome) => {
    const response = await fetch(reportUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ outcome }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`The long media segment report was answered ${response.status}`);
  },
};
