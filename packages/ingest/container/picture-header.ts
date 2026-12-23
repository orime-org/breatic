// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sizing a picture off its header alone (inner#2379).
 *
 * ffprobe decodes a picture whole to report it, and one of 12000x9000 at 16
 * bits a channel takes more memory than a `basic` media container has, so the
 * system kills it on every try. vips reads the size and the orientation from
 * the header.
 */

import type { ToolRun } from "@ingest/container/run-tool.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { PROBE_MAX_BYTES } from "@ingest/probe-command.js";

/**
 * Report a picture by its header, as ffprobe would have.
 * @param run - Runs vipsheader.
 * @param input - The picture's bytes.
 * @param signal - The run's deadline.
 * @returns The report, or null when vips reads no picture in the bytes.
 */
export async function probePictureHeader(
  run: (program: string, args: string[], run: ToolRun) => Promise<Buffer | null>,
  input: Uint8Array | ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<ProbeReport | null> {
  const read = await run("vipsheader", ["-a", "stdin"], { maxBytes: PROBE_MAX_BYTES, signal, input });
  if (read === null) return null;
  const header = read.toString("utf8");
  /**
   * One number of the header.
   * @param name - Its field.
   * @returns It, or 0 when the header has no such field.
   */
  const field = (name: string): number => Number(new RegExp(`^${name}: (\\d+)$`, "mu").exec(header)?.[1] ?? 0);
  return {
    durationSeconds: null,
    streams: [{
      index: 0, codecType: "video", codecName: null, attachedPic: false, width: field("width"), height: field("height"),
      // EXIF orientations 5 to 8 show the picture on its side.
      ...(field("orientation") >= 5 && { rotation: 90 }),
    }],
  };
}
