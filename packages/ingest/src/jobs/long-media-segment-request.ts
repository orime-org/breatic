// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { LongMediaJobRequest } from "@breatic/shared";
import { objectUrlOn } from "@ingest/object-url.js";
import type { LongMediaSegmentSnapshot } from "@ingest/jobs/long-media-store.js";

/** One authenticated-by-interception request for a planned segment. */
export interface LongMediaSegmentContainerRequest {
  objectUrl: string;
  outputUrl: string;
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
 * Build the Container request from the immutable job and durable segment facts.
 * @param job - The verified immutable long-media request.
 * @param segment - The persisted segment and its Node-issued output key.
 * @param hosts - The intercepted output and report hostnames.
 * @param videoStreamIndex - The source's video stream the probe selected, null when it has none.
 * @returns The strict Container request body.
 * @throws {RangeError} When the segment cannot be run from its current durable state.
 */
export function longMediaSegmentContainerRequest(
  job: LongMediaJobRequest,
  segment: LongMediaSegmentSnapshot,
  hosts: { output: string; report: string },
  videoStreamIndex: number | null,
): LongMediaSegmentContainerRequest {
  const mediaKind = segment.descriptor.mediaKind;
  if (segment.status !== "encoding" || segment.storageKey === null ||
      (mediaKind !== "audio" && mediaKind !== "video")) {
    throw new RangeError("A long-media Container request requires an encoding segment with an authorized output key.");
  }
  if (mediaKind === "video" && videoStreamIndex === null) {
    throw new RangeError("A long-media video segment requires the probe's video stream.");
  }
  return {
    objectUrl: objectUrlOn("r2.local", job.source.key),
    outputUrl: objectUrlOn(hosts.output, segment.storageKey),
    reportUrl: `http://${hosts.report}/segment-report/${encodeURIComponent(segment.id)}`,
    mediaKind,
    interval: segment.decode,
    videoStreamIndex: mediaKind === "video" ? videoStreamIndex : null,
    profile: job.encodingProfile,
    maxOutputBytes: job.limitsSnapshot.maxSegmentBytes,
    deadlineAt: job.deadlineAt,
  };
}
