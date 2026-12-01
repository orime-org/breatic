// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracking output as the recipes read it (execution design §10.2): a SAM3 track is a JSON array of COCO compressed counts,
 * one per frame in order, null for a frame without a mask. A track is a served job input, read by its loopback URL (§12.5).
 */
import { decodeCocoRleMask } from "@shared/mini-tools/coco-rle.js";
import { RecipeFailure } from "@ingest/container/presentation-recipes.js";

/**
 * Read an RLE track through its loopback reader.
 * @param url - Where the track is read.
 * @param signal - The read's lifetime.
 * @returns Its entries.
 * @throws {RecipeFailure} `tracking_output_mismatch` when the body is not such an array.
 * @throws {Error} When the read fails.
 */
export async function readRleTrack(url: string, signal: AbortSignal): Promise<(string | null)[]> {
  const answer = await fetch(url, { signal });
  if (!answer.ok) throw new Error(`The RLE track was answered ${answer.status}`);
  const text = await answer.text();
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new RecipeFailure("tracking_output_mismatch"); }
  if (!Array.isArray(value) || !value.every((item) => item === null || typeof item === "string")) throw new RecipeFailure("tracking_output_mismatch");
  return value as (string | null)[];
}

/**
 * One frame's mask, `on` on the foreground and 0 elsewhere; all 0 without a mask.
 * @param counts - The frame's counts, or null.
 * @param size - The mask's size.
 * @param size.width - Its width.
 * @param size.height - Its height.
 * @param on - The value of a foreground pixel.
 * @returns One byte per pixel.
 * @throws {RecipeFailure} `tracking_output_mismatch` when the counts do not cover the size.
 */
export function rleForeground(counts: string | null, size: { width: number; height: number }, on: number): Uint8Array {
  if (counts === null) return new Uint8Array(size.width * size.height);
  let mask: Uint8Array;
  try { mask = decodeCocoRleMask({ size: [size.height, size.width], counts }, size); } catch { throw new RecipeFailure("tracking_output_mismatch"); }
  // The decoder writes VOID bytes: foreground 0, background 255.
  return mask.map((value) => (value === 0 ? on : 0));
}
