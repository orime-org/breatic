// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media container's routes (#209 + #210, design §4.2; inner#2181 design
 * 4.7.2), which `server.ts` serves through the listener this edition gives it
 * (`editions.ts`; on Cloudflare `route-listener.ts`).
 *
 * The probe runs ffprobe over the object it was handed, lifts
 * a cover frame with ffmpeg when asked for one, cuts a preview with vips when
 * asked for one and there is still time, reads an audio object's peaks when
 * asked for them, and answers with all of it. The run
 * takes one mini-tool job (inner#888), answers 202, and reports on its own
 * when the job ends.
 * The presentation endpoint (`/presentation`) holds its request until the
 * probe has planned the source's frame grid and answers with the plan or a
 * failure code. It decides nothing about
 * what the media is: which stream carries the dimensions and whether a cover
 * is wanted are the caller's judgements, made where the stored bytes have
 * already been read.
 *
 * It reads the object over plain HTTP from a hostname the Worker intercepts,
 * so it holds no credentials and has no route to the internet. The Worker
 * serves exactly the one key this run is about (`serveOneObject`). When the
 * probe carries an upright order, the picture is first turned with vips, the
 * turned picture is probed and previewed, and it is PUT to `upright.local`,
 * which the Worker accepts for this run's one upright key only (a platform
 * that caps request bodies has it written in parts under the call's token
 * instead, `putUpright`).
 *
 * Bundled into one file at image build time, which is why it imports from the
 * Worker's source: the argument lists and the answer format are one agreement
 * between the two sides, and a second copy in here would drift from it.
 */

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildProbeAnswer,
  LONG_MEDIA_PROBE_PATH,
  LONG_MEDIA_SEGMENT_PATH,
  PROBE_PATH,
} from "@ingest/probe-answer.js";
import {
  PREVIEW_MAX_BYTES,
  peaksArgs,
  coverArgs,
  previewArgs,
  agentPictureArgs,
  PROBE_MAX_BYTES,
  modelAudioArgs,
  readProbeOutput,
} from "@ingest/probe-command.js";
import { peaksSampleCount } from "@ingest/peaks-step.js";
import { previewSource } from "@ingest/preview-step.js";
import type { UprightOrder } from "@ingest/upright-run.js";
import { putUpright, runUpright, type UprightDeps } from "./upright-probe.js";
import { openObject, runTool } from "./run-tool.js";
import { streamPeaks } from "./stream-peaks.js";
import { MODEL_AUDIO_MAX_BYTES } from "@shared/upload/model-audio-types.js";
import { hasSound, NOTHING_FOUND, pickMediaMetadata } from "@ingest/media-metadata.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import type { ProbeRequest } from "@ingest/probe-answer.js";
import { RUN_PATH } from "@ingest/jobs/op-args.js";
import { runJob, type RunBody } from "./mini-tool-run.js";
import { runPlanJob, type PlanRunBody } from "@ingest/container/plan-run.js";
import { probeServedObject, readServedObject } from "@ingest/container/served-object-read.js";
import { uploadProbeReport } from "@ingest/container/decoded-display.js";
import { probePictureHeader } from "@ingest/container/picture-header.js";
import { presentationRoute, PRESENTATION_RUN_PATH } from "@ingest/container/presentation-run.js";
import type { ContainerRoute } from "@ingest/container/route-listener.js";
import { runLongMediaProbe, type LongMediaProbeRunRequest } from "./long-media-probe.js";
import { readLongMediaSegmentRunRequest, runLongMediaSegment } from "./long-media-segment.js";

/**
 * The most a cover frame may weigh.
 *
 * One PNG frame of an ordinary video is well under this. A frame that is not —
 * an enormous resolution, a crafted file — stops here rather than being sent
 * to the Worker and stored.
 */
const COVER_MAX_BYTES = 10 * 1024 * 1024;

/** One run's request as it arrives: read before it is believed. */
type IncomingRequest = Partial<Record<keyof ProbeRequest, unknown>>;

/** What probing one object came to. */
interface Found {
  report: ProbeReport;
  /** The frame, when one was lifted. */
  cover: Uint8Array | null;
  /** Whether the system ended the cut (`ProbeAnswer.coverMissed`). */
  coverMissed: boolean;
}

/**
 * Probe one object, and lift a cover frame when one is wanted and there is a
 * stream to lift it from.
 * @param objectUrl - Where to read it.
 * @param wantCover - Whether the caller wants a frame.
 * @param signal - The run's deadline.
 * @returns What ffprobe found and the frame, when there is one.
 * @throws {Error} When the source could not be read to its end, the deadline cut the read off, or the system killed
 * ffprobe over anything but a picture (inner#2379).
 */
async function probe(
  objectUrl: string,
  wantCover: boolean,
  signal: AbortSignal,
): Promise<Found> {
  let read: ProbeReport;
  try {
    const probed = await probeServedObject(objectUrl, signal);
    read = probed === null ? NOTHING_FOUND : readProbeOutput(probed.toString("utf8"));
  } catch (err) {
    // A picture too large for ffprobe to decode here still has a header.
    const input = wantCover || (err as { signal?: unknown }).signal !== "SIGKILL" ? null : await openObject(objectUrl, signal);
    const sized = input === null ? null : await probePictureHeader(runTool, input, signal);
    if (sized === null) throw err;
    read = sized;
  }
  if (!wantCover) return { report: read, cover: null, coverMissed: false };
  // Both reads of the frame go through the loopback server too, so a source
  // that breaks off is told from a film whose frame does not decode.
  return readServedObject(objectUrl, signal, (local) => cutCover(read, local, signal));
}

/**
 * The display a film's first decoded frame gives it, and that frame.
 * @param read - What ffprobe found.
 * @param localUrl - The loopback address of the film.
 * @param signal - The run's deadline.
 * @returns The report to file the film by, and the frame when there is one.
 * @throws {Error} When the deadline cut the read off.
 */
async function cutCover(
  read: ProbeReport,
  localUrl: string,
  signal: AbortSignal,
): Promise<Found> {
  const report = await uploadProbeReport(read, localUrl, signal);

  // Nothing to lift a frame from: an audio file with no art, or one whose only
  // video stream is attached album art. `pickMediaMetadata` is the one place
  // that judgement is made.
  if (pickMediaMetadata(report).width === null) return { report, cover: null, coverMissed: false };

  let coverMissed = false;
  const cut = await runTool("ffmpeg", coverArgs(localUrl, "object", report), {
    maxBytes: COVER_MAX_BYTES,
    signal,
    answersForFile: true,
  }).catch(() => {
    // `runTool` wrote down why. The numbers are read, so they are answered.
    coverMissed = true;
    return null;
  });
  signal.throwIfAborted();
  return { report, cover: cut === null ? null : new Uint8Array(cut), coverMissed };
}

/**
 * Cut a preview, when `previewSource` says what from.
 * @param asked - What this run was asked.
 * @param found - What the probe and the cover call produced.
 * @param found.report - What ffprobe found.
 * @param found.cover - The cover frame, when one was cut.
 * @param signal - The run's deadline, shared by the read and vips so a read
 *   cut off by it never hands vips a short picture.
 * @returns The WebP bytes, or null when none was cut.
 */
async function cutPreview(
  asked: ProbeRequest,
  found: { report: ProbeReport; cover: Uint8Array | null },
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  // One reading of the clock decides whether there is time left for a preview.
  const clock = { deadlineAt: asked.deadlineAt, now: Date.now() };
  const source = previewSource({
    wantPreview: asked.wantPreview,
    wantCover: asked.wantCover,
    cover: found.cover,
    report: found.report,
    ...clock,
  });
  if (source === "late") {
    // The deadline has come and the Worker has stopped waiting, so no preview
    // is cut; the backfill cuts it later.
    console.error("media_preview_skipped_deadline", {
      leftMs: clock.deadlineAt - clock.now,
    });
    return null;
  }
  if (source === null) return null;
  const input =
    source === "cover" ? found.cover : await openObject(asked.objectUrl, signal);
  if (input === null) return null;
  const cut = await runTool("vips", previewArgs(), {
    maxBytes: PREVIEW_MAX_BYTES,
    signal,
    input,
  });
  return cut === null ? null : new Uint8Array(cut);
}

/**
 * Whether a value is where an upright copy may be written: an address, or a part-write target.
 * @param sent - What arrived.
 * @returns True for either.
 */
function isWriteTarget(sent: unknown): sent is UprightOrder["writeUrl"] {
  if (typeof sent === "string") return true;
  if (typeof sent !== "object" || sent === null) return false;
  const target = sent as { parts?: unknown; partSize?: unknown };
  return typeof target.parts === "string" && Number.isSafeInteger(target.partSize) && (target.partSize as number) > 0;
}

/**
 * Read an upright order off the request, when it carries a whole one.
 * @param sent - What arrived.
 * @returns The order, or null.
 */
function uprightOrderOf(sent: unknown): UprightOrder | null {
  if (typeof sent !== "object" || sent === null) return null;
  const order = sent as Partial<Record<keyof UprightOrder, unknown>>;
  if (
    !isWriteTarget(order.writeUrl) ||
    typeof order.contentType !== "string" ||
    typeof order.lossless !== "boolean" ||
    typeof order.quality !== "number" ||
    typeof order.maxBytes !== "number"
  ) {
    return null;
  }
  return {
    writeUrl: order.writeUrl,
    contentType: order.contentType,
    lossless: order.lossless,
    quality: order.quality,
    maxBytes: order.maxBytes,
  };
}

/**
 * Read the supported JPEG specification at the container boundary.
 * @param sent - Untrusted decoded request field.
 * @returns The complete version-one specification, when valid.
 * @throws {never} Never.
 */
function pictureSpecOf(sent: unknown): ProbeRequest["agentPicture"] {
  if (typeof sent !== "object" || sent === null) return undefined;
  const spec = sent as Record<string, unknown>;
  if (spec.version !== 1 || typeof spec.longEdge !== "number" || !Number.isInteger(spec.longEdge) || spec.longEdge < 1 ||
    typeof spec.quality !== "number" || !Number.isInteger(spec.quality) || spec.quality < 1 || spec.quality > 100) return undefined;
  return { version: 1, longEdge: spec.longEdge, quality: spec.quality };
}

/**
 * Produce the separate static JPEG directly from the authorized object stream.
 * @param request - The authorized source and specification.
 * @param signal - Original media-task deadline.
 * @returns JPEG bytes or none when generation failed or was not requested.
 * @throws {never} Tool and source failures are recorded by their boundaries.
 */
async function cutAgentPicture(request: ProbeRequest, signal: AbortSignal): Promise<Uint8Array | null> {
  if (request.agentPicture === undefined || signal.aborted) return null;
  const input = await openObject(request.objectUrl, signal);
  if (input === null) return null;
  const cut = await runTool("vips", agentPictureArgs(request.agentPicture), {
    input, signal, maxBytes: PREVIEW_MAX_BYTES,
  });
  return cut === null ? null : new Uint8Array(cut);
}

/**
 * Read an MP3 order at the container boundary.
 * @param sent - Untrusted decoded request field.
 * @returns The order, when it is one this container makes.
 * @throws {never} Never.
 */
function audioSpecOf(sent: unknown): ProbeRequest["modelAudio"] {
  if (typeof sent !== "object" || sent === null) return undefined;
  const { version, kbps } = sent as Record<string, unknown>;
  return version === 1 && typeof kbps === "number" && Number.isInteger(kbps) && kbps > 0 ? { version, kbps } : undefined;
}

/**
 * Make the MP3 a run was asked for, of an object that holds sound.
 * @param request - The object and the order.
 * @param report - What ffprobe found in it.
 * @param signal - The run's deadline.
 * @returns The MP3, or null when none was asked for, the object holds no sound, or it could not be made.
 * @throws {Error} When the source broke off, whose MP3 would be cut short, or the deadline cut the read off.
 */
async function makeModelAudio(request: ProbeRequest, report: ProbeReport, signal: AbortSignal): Promise<Uint8Array | null> {
  const spec = request.modelAudio;
  if (spec === undefined || !hasSound(report)) return null;
  // An MP3 whose header states no length is reported at a guess from its bitrate, which would cut sound off.
  const isMp3 = report.streams.find((stream) => stream.codecType === "audio")?.codecName === "mp3";
  const dir = await mkdtemp(join(tmpdir(), "model-audio-"));
  try {
    const path = join(dir, "made.mp3");
    const made = await readServedObject(request.objectUrl, signal, (local) =>
      runTool("ffmpeg", modelAudioArgs(local, spec, isMp3 ? null : report.durationSeconds, path), { signal, maxBytes: PROBE_MAX_BYTES, writesFile: true }));
    return made === null || (await stat(path)).size > MODEL_AUDIO_MAX_BYTES ? null : new Uint8Array(await readFile(path));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What an upright run reaches out to, in this container. */
const UPRIGHT_DEPS: UprightDeps = {
  openObject,
  runTool,
  writeTemp: async (bytes) => {
    const dir = await mkdtemp(join(tmpdir(), "upright-"));
    const path = join(dir, "picture");
    await writeFile(path, bytes);
    return { path, remove: () => rm(dir, { recursive: true, force: true }) };
  },
  put: putUpright,
};

/**
 * A request body read as JSON.
 * @param body - The body.
 * @returns The value, or undefined when it is not JSON.
 */
function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** The answer to a body the route cannot read. */
const UNREADABLE = (): Response => new Response(null, { status: 400 });

/** The answer of a background run that has ended. */
const RAN = (): Response => new Response(null, { status: 204 });

/**
 * `/probe`: read the object's media numbers, and cut what was asked for.
 * @param text - The request body.
 * @returns The probe answer.
 * @throws {Error} When the source could not be read to its end or the deadline cut the read off; the listener answers
 * 500 with the reason.
 */
async function probeRoute(text: string): Promise<Response> {
  const asked = jsonOf(text) as IncomingRequest | undefined;
  if (typeof asked !== "object" || asked === null || typeof asked.objectUrl !== "string" || typeof asked.deadlineAt !== "number") {
    return UNREADABLE();
  }
  const request: ProbeRequest = {
    objectUrl: asked.objectUrl,
    wantCover: asked.wantCover === true,
    wantPreview: asked.wantPreview === true,
    wantPeaks: asked.wantPeaks === true,
    deadlineAt: asked.deadlineAt,
    ...(pictureSpecOf(asked.agentPicture) !== undefined && { agentPicture: pictureSpecOf(asked.agentPicture) }),
    ...(audioSpecOf(asked.modelAudio) !== undefined && { modelAudio: audioSpecOf(asked.modelAudio) }),
  };
  // Every tool in this run is held to the task's deadline and nothing else
  // (inner#1367). A timer cannot be set to a negative span, so a run that
  // arrives at or past the deadline is cut at once.
  const signal = AbortSignal.timeout(Math.max(1, request.deadlineAt - Date.now()));

  const rolled = uprightOrderOf(asked.rolled);
  const repairOf = (asked.rolled as { repairOf?: unknown } | null | undefined)?.repairOf;
  const upright = rolled ?? uprightOrderOf(asked.upright);
  if (upright !== null) {
    // The probe and the preview are of the turned picture, which is written
    // back last with its pixel size (inner#1367 §4.4).
    const ran = await runUpright(request.objectUrl, upright, { ...request, ...(rolled !== null && { roll: typeof repairOf === "string" ? { repairOf } : true }) }, signal, UPRIGHT_DEPS);
    return buildProbeAnswer(ran.report, { preview: ran.preview, upright: ran.outcome });
  }

  const found = await probe(request.objectUrl, request.wantCover, signal);
  const preview = await cutPreview(request, found, signal);
  const samples = peaksSampleCount({ wantPeaks: request.wantPeaks === true, report: found.report });
  const peaks =
    samples === null ? null : await streamPeaks("ffmpeg", peaksArgs(request.objectUrl), samples, signal);
  const agentPicture = await cutAgentPicture(request, signal);
  const modelAudio = await makeModelAudio(request, found.report, signal);
  return buildProbeAnswer(found.report, { ...found, preview, peaks, agentPicture, modelAudio });
}

/**
 * `/run`: one mini-tool job, taken before it runs; the run reports on its own when the job ends.
 * @param text - The request body.
 * @param accepted - Says the job is taken.
 * @returns 204 once the run has ended.
 */
async function runRoute(text: string, accepted: () => void): Promise<Response> {
  const job = jsonOf(text);
  if (job === undefined) return UNREADABLE();
  const version = typeof job === "object" && job !== null && "schemaVersion" in job ? job.schemaVersion : undefined;
  if (version !== undefined && version !== 2) return UNREADABLE();
  // Taken before it runs: the object that sent it marks the job running on this answer.
  accepted();
  if (version === 2) await runPlanJob(job as PlanRunBody);
  else await runJob(job as RunBody);
  return RAN();
}

/**
 * `/long-media/probe`: probe a long-media source, reporting on its own.
 * @param text - The request body.
 * @param accepted - Says the probe is taken.
 * @returns 204 once the probe has ended.
 * @throws {Error} When the probe run fails outside its own report.
 */
async function longMediaProbeRoute(text: string, accepted: () => void): Promise<Response> {
  const probe = jsonOf(text) as LongMediaProbeRunRequest | undefined;
  if (typeof probe !== "object" || probe === null || typeof probe.objectUrl !== "string" || typeof probe.reportUrl !== "string" ||
      typeof probe.deadlineAt !== "number" || !Number.isSafeInteger(probe.deadlineAt)) {
    return UNREADABLE();
  }
  accepted();
  await runLongMediaProbe(probe).catch((err: unknown) => {
    console.error("long_media_probe_failed", { err: err instanceof Error ? err.message : String(err) });
    throw err;
  });
  return RAN();
}

/**
 * `/long-media/segment`: encode and write one segment, reporting on its own.
 * @param text - The request body.
 * @param accepted - Says the segment is taken.
 * @returns 204 once the segment has ended.
 * @throws {Error} When the segment run fails outside its own report.
 */
async function longMediaSegmentRoute(text: string, accepted: () => void): Promise<Response> {
  const parsed = readLongMediaSegmentRunRequest(jsonOf(text));
  if (parsed === null) return UNREADABLE();
  accepted();
  await runLongMediaSegment(parsed).catch((err: unknown) => {
    console.error("long_media_segment_failed", { err: err instanceof Error ? err.message : String(err) });
    throw err;
  });
  return RAN();
}

/** The media container's routes, by path: exactly the five design 4.7.2 names. */
export const MEDIA_CONTAINER_ROUTES: Record<string, ContainerRoute> = {
  [PROBE_PATH]: probeRoute,
  [PRESENTATION_RUN_PATH]: presentationRoute,
  [RUN_PATH]: runRoute,
  [LONG_MEDIA_PROBE_PATH]: longMediaProbeRoute,
  [LONG_MEDIA_SEGMENT_PATH]: longMediaSegmentRoute,
};
