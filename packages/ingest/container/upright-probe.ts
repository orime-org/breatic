// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One run that turns a picture upright (inner#1367 §4.4), or rolls it half its
 * width (inner#1696).
 *
 * The turned picture is probed and previewed where it lies in the container,
 * and written back last with the pixel size measured on it. So by the time
 * the copy exists in R2 its size is on it, and a re-delivery of the finish
 * answers the copy's size from the object without turning it again; it starts
 * a run only to cut a preview that is missing.
 */

import { pickMediaMetadata, NOTHING_FOUND, type ProbeReport } from "@ingest/media-metadata.js";
import {
  PREVIEW_MAX_BYTES,
  PROBE_MAX_BYTES,
  previewArgs,
  probeArgs,
  readProbeOutput,
} from "@ingest/probe-command.js";
import { previewSource } from "@ingest/preview-step.js";
import {
  UPRIGHT_HEIGHT_HEADER,
  UPRIGHT_WIDTH_HEADER,
  ppmArgs,
  uprightArgs,
  type UprightOrder,
  type UprightOutcome,
  type UprightWriteTarget,
} from "@ingest/upright-run.js";
import { writeParts } from "@ingest/container/mini-tool-run.js";
import { probePictureHeader } from "@ingest/container/picture-header.js";
import { joinRepaired, readPpm, writePpm, type Rgb } from "@ingest/container/seam-join.js";
import { Readable } from "node:stream";
import type { ToolRun } from "./run-tool.js";

/** What one upright run reaches out to. */
export interface UprightDeps {
  /** Open the stored picture as a stream. */
  openObject: (objectUrl: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array> | null>;
  /** Run one tool and collect what it wrote. */
  runTool: (program: string, args: string[], run: ToolRun) => Promise<Buffer | null>;
  /** Put bytes in a file of the container's own, for ffprobe to read. */
  writeTemp: (bytes: Uint8Array) => Promise<{ path: string; remove: () => Promise<void> }>;
  /** Write the turned picture; answers the status. */
  put: (target: UprightWriteTarget, headers: Record<string, string>, body: Uint8Array) => Promise<number>;
}

/** What one upright run answers with. */
export interface UprightRan {
  report: ProbeReport;
  preview: Uint8Array | null;
  outcome: UprightOutcome;
}

/**
 * Read a repaired picture and the one it was repaired from, and lay the first
 * into the second, at the second's size.
 * @param repairedUrl - Where the repaired picture is read.
 * @param keptUrl - Where the one it was repaired from is.
 * @param maxBytes - The most either may weigh as pixels.
 * @param signal - The run's deadline.
 * @param deps - The tools.
 * @returns The joined picture as a PPM, or null when either could not be read.
 */
async function joinedInput(repairedUrl: string, keptUrl: string, maxBytes: number, signal: AbortSignal, deps: UprightDeps): Promise<Buffer | null> {
  /**
   * Read one picture's pixels.
   * @param url - Where it is.
   * @param size - The size to read it at, its own when left out.
   * @returns The pixels, or null when they could not be read.
   */
  const pixels = async (url: string, size?: Rgb): Promise<Rgb | null> => {
    const input = await deps.openObject(url, signal);
    const read = input === null ? null : await deps.runTool("vips", ppmArgs(size), { maxBytes, signal, input });
    return read === null ? null : readPpm(read);
  };
  const kept = await pixels(keptUrl);
  const repaired = kept === null ? null : await pixels(repairedUrl, kept);
  return kept === null || repaired === null ? null : writePpm(joinRepaired(kept, repaired));
}

/**
 * Turn the picture upright, probe and preview the turned picture, and write it
 * back with its pixel size.
 * @param objectUrl - Where the stored picture is read.
 * @param order - How to encode it and where to write it.
 * @param asked - Whether a preview is wanted, when the run's time is up, and whether to roll it.
 * @param asked.wantPreview - Whether the caller asked for a preview.
 * @param asked.deadlineAt - When the task runs out, in epoch ms.
 * @param asked.roll - Roll it half its width instead of turning it; `repairOf` reads the rolled picture it repaired,
 *   which it is laid into first.
 * @param signal - The run's deadline, every tool held to it.
 * @param deps - The tools, the file and the write.
 * @returns The report on the turned picture, its preview, and how it ended.
 */
export async function runUpright(
  objectUrl: string,
  order: UprightOrder,
  asked: { wantPreview: boolean; deadlineAt: number; roll?: true | { repairOf: string } },
  signal: AbortSignal,
  deps: UprightDeps,
): Promise<UprightRan> {
  const failedTurn: UprightRan = {
    report: NOTHING_FOUND,
    preview: null,
    outcome: { state: "failed", step: "turn" },
  };
  const args = uprightArgs(order, asked.roll !== undefined);
  if (args === null) return failedTurn;
  const input = typeof asked.roll === "object"
    ? await joinedInput(objectUrl, asked.roll.repairOf, order.maxBytes, signal, deps)
    : await deps.openObject(objectUrl, signal);
  if (input === null) return failedTurn;
  const turned = await deps.runTool("vips", args, { maxBytes: order.maxBytes, signal, input });
  if (turned === null) return failedTurn;

  const file = await deps.writeTemp(turned);
  try {
    const report = await deps.runTool("ffprobe", probeArgs(file.path, "own-file"), {
      maxBytes: PROBE_MAX_BYTES,
      signal,
      answersForFile: true,
    }).then(
      (probed) => (probed === null ? NOTHING_FOUND : readProbeOutput(probed.toString("utf8"))),
      async () => (await probePictureHeader(deps.runTool, turned, signal)) ?? NOTHING_FOUND,
    );

    const source = previewSource({
      wantPreview: asked.wantPreview,
      wantCover: false,
      cover: null,
      report,
      deadlineAt: asked.deadlineAt,
      now: Date.now(),
    });
    const cut =
      source === "object"
        ? await deps.runTool("vips", previewArgs(), { maxBytes: PREVIEW_MAX_BYTES, signal, input: turned })
        : null;

    const { width, height } = pickMediaMetadata(report, true);
    const status = await deps.put(
      order.writeUrl,
      {
        ...(width !== null && { [UPRIGHT_WIDTH_HEADER]: String(width) }),
        ...(height !== null && { [UPRIGHT_HEIGHT_HEADER]: String(height) }),
      },
      turned,
    );
    return {
      report,
      preview: cut === null ? null : new Uint8Array(cut),
      outcome: status === 200 ? { state: "written" } : { state: "failed", step: "write" },
    };
  } finally {
    await file.remove();
  }
}

/**
 * Write the turned picture where the order says: one PUT of the whole copy
 * with its pixel size in headers (Cloudflare), or in parts straight to the
 * object store (inner#2181 design 4.7.3), its pixel size going with the parts'
 * asks as the object's metadata, on a platform whose gateway caps request
 * bodies.
 * @param target - Where it goes.
 * @param headers - The pixel size, as `UPRIGHT_WIDTH_HEADER` and `UPRIGHT_HEIGHT_HEADER`.
 * @param body - The turned picture.
 * @returns The status of the write, 0 when nothing answered.
 */
export async function putUpright(target: UprightWriteTarget, headers: Record<string, string>, body: Uint8Array): Promise<number> {
  try {
    let status: number;
    if (typeof target === "string") {
      const answered = await fetch(target, { method: "PUT", headers, body });
      await answered.body?.cancel();
      status = answered.status;
    } else {
      const width = headers[UPRIGHT_WIDTH_HEADER];
      const height = headers[UPRIGHT_HEIGHT_HEADER];
      const metadata = { ...(width !== undefined && { width }), ...(height !== undefined && { height }) };
      status = await writeParts(target, Readable.from([body]), undefined, metadata);
    }
    if (status !== 200) console.error("media_upright_write_refused", { status });
    return status;
  } catch (err) {
    console.error("media_upright_write_failed", { err: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}
