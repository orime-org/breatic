// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The probe's physical video facts on the frame grid (frames-split design §5.1 step 2, §4.1, §3.2 item 7, §4.3): every video
 * packet read without `-ignore_editlist` (FFmpeg's default interpretation, the `-ss` timeline), timed by pts or else dts, and
 * the plan's colour matrix.
 */
import type { SourcePacket } from "@shared/upload/frame-grid.js";

// The plan's matrix rule, which the container tools read a source by too.
export { TAGGED_MATRICES, resolveVideoColorMatrix } from "@ingest/shown-picture.js";

/**
 * The ffprobe arguments that read every packet of a stream with its time, duration and flags (no decoding).
 * @param input - The source path.
 * @param stream - The stream selector, `v:0` or `a:0`.
 * @returns The arguments.
 * @throws {never} Never.
 */
export function packetProbeArgs(input: string, stream: string): string[] {
  return ["-v", "error", "-protocol_whitelist", "file", "-select_streams", stream, "-show_entries", "packet=pts,dts,duration,flags", "-of", "csv=p=0", input];
}

/**
 * An integer field of a packet row, null for N/A.
 * @param value - The field.
 * @returns The integer, or null.
 * @throws {TypeError} When it is neither.
 */
function tick(value: string | undefined): number | null {
  if (value === undefined || value === "" || value === "N/A") return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new TypeError("Expected an exact packet time");
  return parsed;
}

/**
 * Read the packet rows of {@link packetProbeArgs}: pts and dts in stream ticks (null when absent), the duration (0 when
 * absent), `K` keyframes and `D` packets the edit list discards.
 * @param stdout - The rows.
 * @returns The packets in file order.
 * @throws {TypeError} When a row is malformed.
 */
export function parsePackets(stdout: string): SourcePacket[] {
  return stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "").map((line) => {
    const [pts, dts, duration, flags = ""] = line.split(",");
    return { pts: tick(pts), dts: tick(dts), duration: tick(duration) ?? 0, keyframe: flags.startsWith("K"), discard: flags.includes("D") };
  });
}
