// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The wire between the media container and the Worker (#209 + #210, §4.2).
 *
 * The answer is `multipart/form-data`: `meta` names streams and duration;
 * optional `cover`, `preview`, `peaks`, `agentPicture` and `modelAudio` files
 * carry a PNG, WebP, JSON peaks, model-readable JPEG and MP3 respectively. An optional `upright`
 * part says how turning the picture ended when the run was asked to turn it.
 *
 * Both halves live in one file because they are one agreement. The container
 * imports the writer, the Worker imports the reader, and a change to either
 * shape is a change to a function the other one calls.
 *
 * Reading is total: anything that does not parse comes back as nothing found.
 * For a run that only reads, the answer decides whether a node shows a
 * resolution and a poster, never whether the upload succeeded. For a run
 * asked to turn a picture upright, an answer that cannot be read is a failed
 * turn, and the upload fails.
 */

import { NOTHING_FOUND } from "@ingest/media-metadata.js";
import type { AgentPictureSpec } from "@shared/upload/agent-picture-types.js";
import type { ModelAudioSpec } from "@shared/upload/model-audio-types.js";
import type { UprightOrder, UprightOutcome } from "@ingest/upright-run.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import {
  COVER_CONTENT_TYPE,
  PEAKS_CONTENT_TYPE,
  PREVIEW_CONTENT_TYPE,
} from "@ingest/probe-command.js";

/**
 * The port the container listens on and the Worker connects to.
 *
 * Here rather than in either side, for the same reason the format is: two
 * copies of it drift, and the way that shows up is a connection refused with
 * nothing saying which of the two moved.
 */
export const PROBE_PORT = 8080;

/** The one endpoint the container serves. */
export const PROBE_PATH = "/probe";

/** The container endpoint that measures one source for a long-media job. */
export const LONG_MEDIA_PROBE_PATH = "/long-media/probe";

/** The container endpoint that encodes and registers one source-time segment. */
export const LONG_MEDIA_SEGMENT_PATH = "/long-media/segment";

/** What the container is told to roll. */
export interface RollOrder extends UprightOrder {
  /** Where to read the rolled picture the object is a repair of; the object is laid into it, then rolled. */
  repairOf?: string;
}

/** What one run is asked to do. */
export interface ProbeRequest {
  /** Static JPEG to generate independently of the display preview. */
  agentPicture?: AgentPictureSpec;
  /** MP3 to make of an audio object its model does not take as it is (inner#2134). */
  modelAudio?: ModelAudioSpec;
  /** Where to read the object, which is a hostname the Worker intercepts. */
  objectUrl: string;
  /** Whether to lift a cover frame, decided from the ticket's content type. */
  wantCover: boolean;
  /**
   * Whether to cut a preview: of the cover for a video, of the object else.
   * It runs on whatever is left before `deadlineAt`.
   */
  wantPreview: boolean;
  /**
   * Whether to read an audio object's peaks (inner#1305 §4.4); only audio with
   * a length gets them (`peaksSampleCount`).
   */
  wantPeaks?: boolean;
  /**
   * When the task this run serves runs out, in epoch ms (inner#1367). Every
   * tool in the run is held to it and to nothing of its own. An instant rather
   * than a span, so time a cold start spent before the request arrived is
   * counted.
   */
  deadlineAt: number;
  /**
   * Turn the object upright before probing it (inner#1367). Probing and the
   * preview then read the turned picture, and it is written back with its
   * pixel size last.
   */
  upright?: UprightOrder;
  /**
   * Roll the object half its width instead (inner#1696), carried out as a turn
   * is. A field of its own: a container released before it reads no order and
   * answers no outcome, which the Worker takes as a failed run.
   */
  rolled?: RollOrder;
}

/** What the Worker got back from one container run. */
export interface ProbeAnswer {
  /** A static model-readable JPEG, independent from the WebP preview. */
  agentPicture: Uint8Array | null;
  /** The MP3, when one was asked for and made. */
  modelAudio: Uint8Array | null;
  report: ProbeReport;
  /** The cover frame, when one was lifted. */
  cover: Uint8Array | null;
  /**
   * Whether the system ended the cover cut, which says nothing about the file
   * (inner#2379): the numbers stand, and the frame is still to be cut.
   */
  coverMissed: boolean;
  /** The preview, when one was cut. */
  preview: Uint8Array | null;
  /** An audio object's peaks file, when one was read. */
  peaks: Uint8Array | null;
  /** Whether a container answered at all, which an empty report cannot say. */
  answered: boolean;
  /** How turning the picture upright ended, when the run was asked to. */
  upright: UprightOutcome | null;
}

/**
 * Write one container answer.
 * @param report - What ffprobe found.
 * @param made - What else the run made; a part left out is one it did not make.
 * @returns The response the container sends.
 */
export function buildProbeAnswer(report: ProbeReport, made: Partial<Omit<ProbeAnswer, "report" | "answered">> = {}): Response {
  const { agentPicture = null, modelAudio = null, upright = null, coverMissed = false, cover = null, preview = null, peaks = null } = made;
  const form = new FormData();
  form.set("meta", JSON.stringify(report));
  if (agentPicture !== null) {
    form.set("agentPicture", new File([agentPicture], "agent-picture.jpg", { type: "image/jpeg" }));
  }
  if (modelAudio !== null) form.set("modelAudio", new File([modelAudio], "model-audio.mp3", { type: "audio/mpeg" }));
  if (upright !== null) form.set("upright", JSON.stringify(upright));
  if (coverMissed) form.set("coverMissed", "true");
  if (cover !== null) {
    // Typed from the arguments that produced it: the container is what decided
    // the format, and this type is stored on the R2 object.
    form.set(
      "cover",
      new File([cover], "cover.png", { type: COVER_CONTENT_TYPE }),
    );
  }
  if (preview !== null) {
    form.set(
      "preview",
      new File([preview], "preview.webp", { type: PREVIEW_CONTENT_TYPE }),
    );
  }
  if (peaks !== null) {
    form.set("peaks", new File([peaks], "peaks.json", { type: PEAKS_CONTENT_TYPE }));
  }
  return new Response(form);
}

/**
 * Whether a parsed meta part is a report at all.
 * @param parsed - What the JSON came out as.
 * @returns Whether the caller may index it.
 */
function isProbeReport(parsed: unknown): parsed is ProbeReport {
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    Array.isArray((parsed as { streams?: unknown }).streams)
  );
}

/** An answer that could not be read, which is what no answer reads as. */
export const UNREAD_ANSWER: ProbeAnswer = Object.freeze({
  agentPicture: null,
  modelAudio: null,
  report: NOTHING_FOUND,
  cover: null,
  coverMissed: false,
  preview: null,
  peaks: null,
  answered: false,
  upright: null,
});

/**
 * One binary part of an answer, when it is there.
 * @param form - The answer's parts.
 * @param name - Which part.
 * @returns Its bytes, or null.
 */
async function bytesOf(form: FormData, name: string): Promise<Uint8Array | null> {
  const part = form.get(name);
  return part instanceof File ? new Uint8Array(await part.arrayBuffer()) : null;
}

/**
 * Read one container answer.
 * @param response - What the container sent.
 * @returns The report, the cover and the preview, each empty when it could not
 *   be read.
 * @throws {never} Anything unreadable answers as nothing found.
 */
export async function readProbeAnswer(
  response: Response,
): Promise<ProbeAnswer> {
  let form: FormData;
  try {
    form = await response.formData();
  } catch {
    return UNREAD_ANSWER;
  }

  const meta = form.get("meta");
  if (typeof meta !== "string") return UNREAD_ANSWER;
  let parsed: unknown;
  try {
    parsed = JSON.parse(meta);
  } catch {
    return UNREAD_ANSWER;
  }
  // Parsing says the text was JSON, nothing more. What the caller does with
  // this is index `streams`, so the shape is what has to hold.
  if (!isProbeReport(parsed)) return UNREAD_ANSWER;

  return {
    report: parsed,
    agentPicture: await pictureBytesOf(form),
    modelAudio: await bytesOf(form, "modelAudio"),
    cover: await bytesOf(form, "cover"),
    coverMissed: form.has("coverMissed"),
    preview: await bytesOf(form, "preview"),
    peaks: await bytesOf(form, "peaks"),
    answered: true,
    upright: uprightOf(form.get("upright")),
  };
}

/**
 * Read the independently typed nonempty JPEG part.
 * @param form - The container answer.
 * @returns JPEG bytes, or none for an absent or invalid part.
 * @throws {Error} When a binary part cannot be read.
 */
async function pictureBytesOf(form: FormData): Promise<Uint8Array | null> {
  const part = form.get("agentPicture");
  if (!(part instanceof File) || part.type !== "image/jpeg" || part.size === 0) return null;
  return new Uint8Array(await part.arrayBuffer());
}

/**
 * How turning the picture upright ended, when the answer says.
 * @param part - The answer's `upright` part.
 * @returns The outcome, or null when there is none or it cannot be read.
 */
function uprightOf(part: ReturnType<FormData["get"]>): UprightOutcome | null {
  if (typeof part !== "string") return null;
  try {
    const parsed = JSON.parse(part) as Partial<{ state: unknown; step: unknown }>;
    if (parsed.state === "written") return { state: "written" };
    if (parsed.state === "failed" && (parsed.step === "turn" || parsed.step === "write")) {
      return { state: "failed", step: parsed.step };
    }
    return null;
  } catch {
    return null;
  }
}
