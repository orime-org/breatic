// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One mini-tool run inside the container (inner#888 §8.1 step 4).
 *
 * The source is read over HTTP from a hostname the Worker intercepts, the
 * output is written to a local file and then sent back the same way, and the
 * Worker hashes and types it at the edge as it lands. The media numbers and
 * the cover are read here, off the file just written, so no second container
 * is started for them. The run reports how it went last, with the CPU time
 * the container's cgroup counted.
 */

import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

import type { ContainerFailure, ContainerOp } from "@shared/mini-tools/types.js";
import { clipRefusal, inputRefusal, lengthArgs, mediumOf, opSteps, outputFileName, outputRefusal, readProgressLength, type ExtraInput } from "@ingest/jobs/op-args.js";
import { pickMediaMetadata, NOTHING_FOUND, type ProbeReport } from "@ingest/media-metadata.js";
import { coverArgs, probeArgs, readProbeOutput } from "@ingest/probe-command.js";
import { withDecodedDisplay } from "@ingest/container/decoded-display.js";
import { pngSize } from "@ingest/png-size.js";

import { cpuUsec, runCommand, runSteps } from "./run-steps.js";

/** What the Durable Object sends to `/run`. */
export interface RunBody {
  op: ContainerOp;
  params: Record<string, unknown>;
  input: string;
  /** The inputs after the source, in order: a join's further clips (inner#1825 §6.4). */
  extra?: string[];
  outputs: { url: WriteTarget; key: string; coverUrl?: WriteTarget }[];
  reportUrl: string;
}

/** The most a cover frame may weigh. */
const COVER_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Where an output is written: one address (Cloudflare, one PUT of the whole
 * output), or a part-write target on a platform whose gateway caps request
 * bodies (inner#2181 design 4.7.3), where each part's presigned address is
 * asked of ingest at `${parts}/parts/<n>`, the part goes straight to the
 * object store, and `${parts}/complete` takes the parts' ETags.
 */
export type WriteTarget = string | { parts: string; partSize: number };

/**
 * Send a local file to where the run body says.
 * @param target - Where it goes.
 * @param file - The file.
 * @param signal - The original planned deadline, when the caller carries one.
 * @returns Nothing.
 * @throws {Error} When the write is not taken.
 */
export async function put(target: WriteTarget, file: string, signal?: AbortSignal): Promise<void> {
  if (typeof target !== "string") return putParts(target, createReadStream(file), signal);
  const size = (await stat(file)).size;
  const answered = await fetch(target, {
    method: "PUT",
    signal,
    headers: { "content-length": String(size) },
    body: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>,
    duplex: "half",
  });
  if (!answered.ok) throw new Error(`the write of ${target} was answered ${answered.status}`);
}

/**
 * Send a stream while its producer still writes it; its length is known only once it ends.
 * @param target - Where it goes.
 * @param body - The stream.
 * @param signal - The original planned deadline.
 * @throws {Error} When the write is not taken or the stream fails.
 */
export async function putStream(target: WriteTarget, body: Readable, signal: AbortSignal): Promise<void> {
  if (typeof target !== "string") return putParts(target, body, signal);
  const answered = await fetch(target, { method: "PUT", signal, body: Readable.toWeb(body) as ReadableStream<Uint8Array>, duplex: "half" });
  if (!answered.ok) throw new Error(`the write of ${target} was answered ${answered.status}`);
}

/**
 * Write an output part by part to a part-write target: each full part is
 * asked for, sent and dropped before the next is read, so the output is never
 * held whole; an empty output sends no part and ingest writes the empty object.
 * @param target - The part-write target.
 * @param source - The output's bytes.
 * @param signal - The deadline.
 * @param metadata - What the stored object carries beside its bytes (an upright copy's pixel size), sent with each part's ask.
 * @returns The status of the refusal that stopped the write, or of ingest's answer to the completion.
 * @throws {Error} When a part's upload to storage fails or the source fails.
 */
export async function writeParts(
  target: { parts: string; partSize: number },
  source: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
  metadata?: Record<string, string>,
): Promise<number> {
  const sent: { partNumber: number; etag: string }[] = [];
  let held: Buffer[] = [];
  let heldBytes = 0;
  const send = async (bytes: Buffer): Promise<number | null> => {
    const partNumber = sent.length + 1;
    const asked = await fetch(`${target.parts}/parts/${partNumber}`, {
      method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ sizeBytes: bytes.length, ...(metadata !== undefined && { metadata }) }),
    });
    if (!asked.ok) {
      await asked.body?.cancel();
      return asked.status;
    }
    const { url } = (await asked.json()) as { url: string };
    const uploaded = await fetch(url, { method: "PUT", signal, body: bytes });
    await uploaded.body?.cancel();
    if (!uploaded.ok) throw new Error(`the upload of part ${partNumber} of ${target.parts} was answered ${uploaded.status}`);
    sent.push({ partNumber, etag: uploaded.headers.get("etag") ?? "" });
    return null;
  };
  for await (const chunk of source) {
    held.push(Buffer.from(chunk));
    heldBytes += chunk.length;
    while (heldBytes >= target.partSize) {
      const all = Buffer.concat(held);
      const refused = await send(all.subarray(0, target.partSize));
      if (refused !== null) return refused;
      held = [all.subarray(target.partSize)];
      heldBytes = all.length - target.partSize;
    }
  }
  if (heldBytes > 0) {
    const refused = await send(Buffer.concat(held));
    if (refused !== null) return refused;
  }
  const completed = await fetch(`${target.parts}/complete`, {
    method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ parts: sent }),
  });
  await completed.body?.cancel();
  return completed.status;
}

/**
 * Write an output part by part, failing on any refusal.
 * @param target - The part-write target.
 * @param source - The output's bytes.
 * @param signal - The deadline.
 * @returns Nothing, once ingest has taken the completed output.
 * @throws {Error} When a part or the completion is refused, or the source fails.
 */
async function putParts(target: { parts: string; partSize: number }, source: AsyncIterable<Uint8Array>, signal?: AbortSignal): Promise<void> {
  const status = await writeParts(target, source, signal);
  if (status < 200 || status >= 300) throw new Error(`the write of ${target.parts} was answered ${status}`);
}

/** The operations that lay clips end to end by their lengths. */
const JOINS: ReadonlySet<ContainerOp> = new Set<ContainerOp>(["join", "audio_join"]);

/**
 * Download the source into the job's directory, whole, before any run reads it.
 * @param url - Where the Durable Object serves the source.
 * @param file - The local copy to write.
 * @param signal - The original planned deadline, when the caller carries one.
 * @throws {Error} When the answer is not 200 or fewer bytes arrive than it announced.
 */
export async function download(url: string, file: string, signal?: AbortSignal): Promise<void> {
  const answered = await fetch(url, { signal });
  if (!answered.ok || answered.body === null) throw new Error(`the read of ${url} was answered ${answered.status}`);
  await pipeline(Readable.fromWeb(answered.body as NodeReadableStream<Uint8Array>), createWriteStream(file), { signal });
  const announced = Number(answered.headers.get("content-length"));
  const arrived = (await stat(file)).size;
  if (Number.isFinite(announced) && announced > 0 && arrived !== announced) {
    throw new Error(`the read of ${url} stopped at ${arrived} of ${announced} bytes`);
  }
}

/**
 * Run one job and report it.
 * @param job - The job.
 * @returns Nothing; the outcome travels in the report.
 */
export async function runJob(job: RunBody): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "mini-tool-"));
  const media: Record<string, unknown> = {};
  let ok = false;
  let reason: ContainerFailure | undefined;
  try {
    // Moving bytes in and out is ours; a failure there is internal, not the file's.
    const ours = (err: unknown): never => {
      reason = "internal";
      throw err;
    };
    /**
     * Download one input and probe it, refusing one the operation cannot take.
     * @param url - Where the Durable Object serves it.
     * @param file - The local copy to write.
     * @param first - Whether it is the source.
     * @returns Its probe.
     * @throws {Error} When the download fails or the input is refused.
     */
    const fetched = async (url: string, file: string, first: boolean): Promise<ProbeReport> => {
      await download(url, file).catch(ours);
      // An input is read at its first decoded frame's display (frames-split D07), the size it was filed at.
      const probed = await withDecodedDisplay(readProbeOutput((await runCommand("ffprobe", probeArgs(file, "own-file"))).stdout.toString("utf8")), file,
        "own-file", (program, args) => runCommand(program, [...args]).then((out) => out.stdout));
      const refused = (first ? inputRefusal(job.op, probed) : null) ?? clipRefusal(job.op, probed);
      if (refused !== null) {
        reason = refused;
        throw new Error(`input refused: ${refused}`);
      }
      if (!JOINS.has(job.op) || probed.durationSeconds !== null) return probed;
      // A join lays clips end to end by their lengths; a container that states
      // none (a browser recorder's WebM) is read through to learn it.
      const measured = readProgressLength((await runCommand("ffmpeg", lengthArgs(file))).stdout.toString("utf8"));
      if (measured === null) {
        reason = "tool_failed";
        throw new Error("input refused: a clip's length cannot be read");
      }
      return { ...probed, durationSeconds: measured };
    };
    const input = join(dir, "source");
    const source = await fetched(job.input, input, true);
    const extra: ExtraInput[] = [];
    for (const [i, url] of (job.extra ?? []).entries()) {
      const path = join(dir, `source-${i + 1}`);
      extra.push({ path, probe: await fetched(url, path, false) });
    }
    for (const output of job.outputs) {
      const file = join(dir, outputFileName(job.op, job.params));
      // An operation runs as long as its job's deadline allows; the Durable
      // Object destroys the container when that passes.
      await runSteps(opSteps(job.op, job.params, input, file, dir, source, extra));
      const probed = await runCommand("ffprobe", probeArgs(file, "own-file")).then((out) => out.stdout, () => null);
      const report = probed === null ? NOTHING_FOUND : readProbeOutput(probed.toString("utf8"));
      const empty = outputRefusal(report, mediumOf(job.op));
      if (empty !== null) {
        reason = empty;
        throw new Error(`output refused: ${empty}`);
      }
      await put(output.url, file).catch(ours);
      const numbers = pickMediaMetadata(report);
      let cover: { width: number | null; height: number | null } | null = null;
      if (output.coverUrl !== undefined && numbers.width !== null) {
        const frame = await runCommand("ffmpeg", coverArgs(file, "own-file", report), COVER_MAX_BYTES).then((out) => out.stdout, () => null);
        if (frame !== null && frame.length > 0) {
          const coverFile = join(dir, "cover.png");
          await writeFile(coverFile, frame);
          // A cover that does not land leaves the output standing (storage rule ③).
          const landed = await put(output.coverUrl, coverFile).then(() => true, () => false);
          const size = pngSize(new Uint8Array(frame));
          if (landed) cover = { width: size?.width ?? null, height: size?.height ?? null };
        }
      }
      media[output.key] = { ...numbers, cover };
    }
    ok = true;
  } catch (err) {
    console.error("mini_tool_run_failed", { op: job.op, err: err instanceof Error ? err.message : String(err) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await fetch(job.reportUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ok, cpuUsec: await cpuUsec(), media, ...(reason !== undefined && { reason }) }),
  }).catch((err: unknown) => console.error("mini_tool_report_failed", { err: String(err) }));
}
