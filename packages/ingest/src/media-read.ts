// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The edge side of reading an object's media numbers (#209 + #210, design §3.3).
 *
 * What the container runs is ffmpeg; what this side does is start one, wait
 * under a deadline, and read the answer. Those are separate runtimes and
 * separate failures, so they are separate modules: the container extends a
 * base class that reaches for `cloudflare:workers` when it is loaded, and
 * nothing here does. This file is therefore readable outside workerd, which is
 * what lets the deadline be measured against a clock rather than against how
 * soon an isolate happens to be scheduled.
 *
 * The vocabulary both sides speak — what has to be bound, what the outbound
 * handler is called, and what it is told — is declared here, and the container
 * reads it from here. One direction only: a value this file took from the
 * container would pull that base class back in.
 */

import { stubNamed } from "@ingest/durable-stub.js";
import { mediaObjectUrl, MEDIA_OBJECT_HOST } from "@ingest/media-object-route.js";
import type { AgentPictureSpec, HalfWidthRoll, ModelAudioSpec } from "@breatic/shared";
import {
  PROBE_PATH,
  readProbeAnswer,
  UNREAD_ANSWER,
  type ProbeAnswer,
  type ProbeRequest,
} from "@ingest/probe-answer.js";
import { noted, noteFailure } from "@ingest/error-monitoring.js";
import {
  UPRIGHT_OBJECT_HOST,
  WRITE_UPRIGHT,
  type UprightOrder,
  type UprightWriteGrant,
} from "@ingest/upright-run.js";
import type { MediaContainer } from "@ingest/media-container.js";
import type { CompletionOutbox } from "@ingest/completions/completion-outbox.js";

/** What reading media off a stored object needs bound. */
export interface MediaEnv {
  BUCKET: R2Bucket;
  MEDIA: DurableObjectNamespace<MediaContainer>;
  /** Where an Agent read request's completion message goes (inner#2072). */
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
}

/** What a read is sent through: a media object's stub, or the object itself. */
export interface MediaReader {
  setOutboundByHost(host: string, method: string, params: unknown): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

/** Which keys one instance may read, handed to its outbound handler. */
export interface ServeKeys {
  /** The object the run is about. */
  key: string;
  /** The rolled picture that object is a repair of (inner#1696), when it is one. */
  repairOf?: string;
}

/** The name the instance refers to that handler by. */
export const SERVE_OBJECT = "serveObject";

/**
 * The media types worth handing to ffmpeg.
 *
 * Everything else — a text file, a PDF, an archive — has none of the three
 * numbers, and starting a container to be told so costs a second per upload.
 */
const PROBEABLE = /^(?:image|video|audio)\//;

/**
 * Whether an object of this type has media numbers to read.
 * @param contentType - What the stored bytes read as.
 * @returns True for a picture, a video and audio.
 */
export function isMedia(contentType: string): boolean {
  return PROBEABLE.test(contentType);
}

/**
 * What one read answered, and why there is no answer when there is none:
 * `not_media` (nothing to ask about), `unfinished` (the deadline came first),
 * `start_failed` (the container could not be reached), `refused` (it answered
 * with an error status, or its answer broke off).
 */
export type MediaRead = ProbeAnswer & {
  missed?: "not_media" | "unfinished" | "start_failed" | "refused";
};

/** How much of a refused answer is written down. */
const DETAIL_CHARS = 500;

/**
 * Why a read was refused (inner#2379): the container could not be
 * started, there was none to give, it went away in the middle, or our own code
 * in it failed. The platform answers in the container's place with the fixed
 * texts of `@cloudflare/containers` 0.3.7 (`dist/lib/container.js:874-975`);
 * any other 500 is our container's own (`container/route-listener.ts`).
 * @param status - The answer's status.
 * @param detail - Its text.
 * @returns The reason.
 */
function refusalReason(
  status: number,
  detail: string,
): "not_started" | "no_instance" | "disconnected" | "container_error" | "other" {
  if (status === 503 || status === 429) return "no_instance";
  if (status !== 500) return "other";
  if (detail.startsWith("Failed to start container")) return "not_started";
  if (detail.startsWith("Container suddenly disconnected") || detail.startsWith("Error proxying request to container")) return "disconnected";
  return "container_error";
}

/**
 * Write down a refused read. Each reason is an issue of its own in Sentry, and
 * each refusal an event of it.
 * @param reason - Why.
 * @param ctx - The object read and what answered.
 * @param ctx.storageKey - The object's key.
 */
function noteRefusal(reason: ReturnType<typeof refusalReason>, ctx: { storageKey: string } & Record<string, unknown>): void {
  const label = "ingest_media_read_refused";
  noteFailure(label, { ...ctx, reason }, undefined, {
    perOccurrence: { message: `${label} ${reason} ${ctx.storageKey}`, fingerprint: [label, reason] },
  });
}

/** What the deadline resolves with, telling it apart from what a run answers. */
const UNFINISHED = Symbol("unfinished");

/**
 * Read one stored object's media numbers, and cut a cover when one is wanted.
 *
 * Answers as nothing found for anything that goes wrong — an unreachable
 * container, a run past the deadline, an unreadable answer. None of it decides
 * whether the upload succeeded: what it decides is whether a node shows a
 * resolution and a poster, and a video without one shows the film icon.
 * @param env - The Worker's bindings.
 * @param about - The object to read.
 * @param about.storageKey - Its key, which is also the only key this run may
 *   read, but for the picture a repaired one is laid into.
 * @param about.contentType - What the stored bytes read as, which says whether
 *   ffmpeg has anything to say about it.
 * @param about.wantCover - Whether to ask for a frame as well.
 * @param about.wantPreview - Whether to ask for a preview as well.
 * @param about.wantPeaks - Whether to ask for an audio object's peaks as well.
 * @param about.deadlineAt - When the task this run serves runs out, in epoch
 *   ms (inner#1367). The wait ends then, and every tool in the run is held to
 *   it; nothing here has a figure of its own.
 * @param about.upright - Turn the picture upright first, or roll it half its
 *   width, and the one key the run may write it back to.
 * @returns What the container answered, or nothing found with why.
 */
export async function readMediaAtEdge(
  env: MediaEnv,
  about: {
    storageKey: string;
    contentType: string;
    wantCover: boolean;
    wantPreview?: boolean;
    wantPeaks?: boolean;
    agentPicture?: AgentPictureSpec;
    modelAudio?: ModelAudioSpec;
    deadlineAt: number;
    upright?: { order: UprightOrder; grant: UprightWriteGrant; roll?: HalfWidthRoll };
  },
): Promise<MediaRead> {
  return readMediaWith(stubNamed(env.MEDIA, about.storageKey), about);
}

/**
 * Read one stored object through a given media object: the edge goes through
 * the object's stub, an Agent read request running inside the object goes
 * through the object itself.
 * @param instance - The media object.
 * @param about - What to read, as for {@link readMediaAtEdge}.
 * @returns What the container answered.
 */
export async function readMediaWith(
  instance: MediaReader,
  about: Parameters<typeof readMediaAtEdge>[1],
): Promise<MediaRead> {
  if (!isMedia(about.contentType)) return { ...UNREAD_ANSWER, missed: "not_media" };
  const left = about.deadlineAt - Date.now();
  if (left <= 0) return { ...UNREAD_ANSWER, missed: "unfinished" };
  const order = about.upright?.order;
  const roll = about.upright?.roll;
  const repairOf = typeof roll === "object" ? roll.repairOf : undefined;
  const asked: ProbeRequest = {
    objectUrl: mediaObjectUrl(about.storageKey),
    wantCover: about.wantCover,
    wantPreview: about.wantPreview === true,
    wantPeaks: about.wantPeaks === true,
    deadlineAt: about.deadlineAt,
    ...(about.agentPicture !== undefined && { agentPicture: about.agentPicture }),
    ...(about.modelAudio !== undefined && { modelAudio: about.modelAudio }),
    ...(order !== undefined && (roll === undefined
      ? { upright: order }
      : { rolled: { ...order, ...(repairOf !== undefined && { repairOf: mediaObjectUrl(repairOf) }) } })),
  };

  const answered = await Promise.race([
    (async (): Promise<Response> => {
      // What arrives as `ctx.params` in the container's handler. The stub is
      // reached over RPC, whose types carry no generic through, so the link
      // between what is sent and what is read is stated here.
      const authorised: ServeKeys = { key: about.storageKey, ...(repairOf !== undefined && { repairOf }) };
      await instance.setOutboundByHost(
        MEDIA_OBJECT_HOST,
        SERVE_OBJECT,
        authorised,
      );
      if (about.upright !== undefined) {
        await instance.setOutboundByHost(UPRIGHT_OBJECT_HOST, WRITE_UPRIGHT, about.upright.grant);
      }
      return instance.fetch(
        new Request(`http://media${PROBE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(asked),
        }),
      );
    })(),
    // Stops the waiting, not the run. Nothing can reach into a container to
    // end one, and what is left behind sleeps on its own.
    new Promise<typeof UNFINISHED>((resolve) => {
      setTimeout(() => resolve(UNFINISHED), left);
    }),
  ]).catch(noted("ingest_media_read_failed", { storageKey: about.storageKey }));

  if (answered === UNFINISHED) {
    // Written down because from the caller's side a run still going is
    // indistinguishable from one that threw — and a cold start on the long
    // tail is the commonest way this step fails. The timer that resolved this
    // is the only thing that could say so, and it says it here rather than
    // where it fires, so a run that answered first never reaches this line.
    noteFailure("ingest_media_read_unfinished", {
      storageKey: about.storageKey,
      deadlineAt: about.deadlineAt,
    });
    return { ...UNREAD_ANSWER, missed: "unfinished" };
  }
  if (answered === null) return { ...UNREAD_ANSWER, missed: "start_failed" };
  if (!answered.ok) {
    const detail = (await answered.text().catch(() => "")).slice(0, DETAIL_CHARS);
    noteRefusal(refusalReason(answered.status, detail), { storageKey: about.storageKey, status: answered.status, detail });
    return { ...UNREAD_ANSWER, missed: "refused" };
  }
  const read = await readProbeAnswer(answered);
  if (read.answered) return read;
  noteRefusal("disconnected", { storageKey: about.storageKey, status: answered.status });
  return { ...read, missed: "refused" };
}
