// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What this module takes in and hands back.
 *
 * One shape carries the media in both forms it can travel: an image goes as
 * the address it lives at, with a reader for an upstream that needs its bytes,
 * while video and audio go as bytes. That is not a preference — measured
 * against the live endpoint, a video url comes back 400 `Cannot fetch content`
 * and an audio url is read as base64 and fails to decode.
 */

import { UNDERSTAND_MODEL } from "@breatic/shared";
import type { Cost, KeySet } from "@breatic/provider";

/** Which of the three kinds an address turned out to hold. */
export type MediaKind = "image" | "video" | "audio";

/**
 * Media ready to be handed to a model, in whichever form it travels.
 *
 * Two shapes rather than one with optional halves: an image is an address and
 * the other two are bytes, and stating that here is what spares every reader
 * a check for a combination that cannot occur.
 */
export type Media =
  | {
      /** An address an upstream may fetch for itself. */
      kind: "image";
      /** Where it lives. */
      url: string;
      /** The type it was settled as. */
      contentType: string;
      /** Reads its bytes, for an upstream that needs them. */
      read: (signal: AbortSignal) => Promise<Uint8Array>;
    }
  | {
      /** Bytes that travel inside the request. */
      kind: "video" | "audio";
      /** The bytes. */
      bytes: Uint8Array;
      /** The type they were settled as; provider names it the way each upstream takes it. */
      contentType: string;
    };

/**
 * The tables saying which media this endpoint takes, re-exported.
 *
 * They live in `@breatic/shared` because the canvas asks the same question in
 * the browser, which cannot reach this package. One statement, two readers.
 */
export {
  AUDIO_FORMAT_NAMES,
  IMAGE_TYPES,
  IMAGE_FORMAT_NAMES,
  VIDEO_FORMAT_NAMES,
  audioFormatOf,
  videoFormatOf,
} from "@breatic/shared";
export type { AudioFormat, VideoFormat } from "@breatic/shared";

/** Why an address could not be turned into media. */
export type UnavailableKind =
  /** Nothing came back, or what came back was a refusal. */
  | "unreachable"
  /** It came back, and it is not image, video or audio. */
  | "unsupported-type"
  /** It is larger than the caller allows. */
  | "too-large"
  /** It arrived slower than the caller's budget. */
  | "slow"
  /** It answered every request and holds no bytes. */
  | "empty";

/** What is known about why it could not be had, by kind. */
export interface UnavailableDetail {
  /** One-based position in a batch, when an item could not be read. */
  itemIndex?: number;
  /** The source address of that batch item. */
  url?: string;
  /** The status the far side answered with. */
  status?: number;
  /** Why it could not be had, in words: the layer underneath's, or ours. */
  detail?: string;
  /**
   * The type it was settled as, when that is what disqualified it.
   *
   * From the server when it said, and from the address's extension when it did
   * not — the user is told what we took it for either way, and which of the
   * two said so is not a distinction they can act on.
   */
  declaredType?: string;
  /** How many bytes it is, or how many had arrived. */
  bytes?: number;
  /** The ceiling it was measured against. */
  limit?: number;
}

/**
 * Why a long-media reading could not give an answer (inner#2457).
 *
 * `segment_failed`: the container could not encode a segment of the file. `job_failed`: the job ended failed or
 * cancelled. `job_expired`: the job ran out of its time, or in the Agent the reading, its model calls included,
 * failed past its deadline. `split_rejected`: the Worker refused the split of an oversize
 * segment and the segment was not replaced, which is a fault of ours. `too_long`: the source needs more segments than
 * one job may hold.
 */
export type LongMediaFailureReason = "segment_failed" | "job_failed" | "job_expired" | "split_rejected" | "too_long";

/** What was known when a split was refused, for the log; nothing of the media or any credential. */
export interface LongMediaFailureFacts {
  /** The Worker's answer to the plan (`stale`, `conflict`, `invalid`), or `unreadable` when its body carried none. */
  answer?: string;
  /** The job's phase read after the refusal. */
  phase?: string;
  /** The plan revision the split expected. */
  revision?: number;
}

/** A long-media job that could not process the file, and why. */
export class LongMediaProcessingFailed extends Error {
  /**
   * Build one.
   * @param reason - Why the job could not process the file.
   * @param facts - What was known about a refused split.
   * @param options - The failure that caused it, when there is one.
   */
  constructor(readonly reason: LongMediaFailureReason, readonly facts: LongMediaFailureFacts = {}, options?: ErrorOptions) {
    super(`The long-media job could not process the file (${reason}${facts.answer === undefined ? "" : `: ${facts.answer} in ${facts.phase ?? "unknown phase"} at revision ${String(facts.revision)}`}).`, options);
    this.name = "LongMediaProcessingFailed";
  }
}

/** An address that could not be turned into media, and why. */
export class MediaUnavailable extends Error {
  /** One-based position in a batch, when known. */
  readonly itemIndex?: number;
  /** The source address of the failed item, when known. */
  readonly url?: string;
  /** Which of the five ways it failed. */
  readonly kind: UnavailableKind;
  /** The status the far side answered with. */
  readonly status?: number;
  /** Why it could not be had, in words: the layer underneath's, or ours. */
  readonly detail?: string;
  /** The type the server declared. */
  readonly declaredType?: string;
  /** How many bytes it is, or how many had arrived. */
  readonly bytes?: number;
  /** The ceiling it was measured against. */
  readonly limit?: number;

  /**
   * Build one.
   * @param kind - Which of the five ways it failed.
   * @param about - What is known about it.
   */
  constructor(kind: UnavailableKind, about: UnavailableDetail = {}) {
    super(`${about.itemIndex === undefined ? "" : `Item ${String(about.itemIndex)} (${about.url ?? "unknown address"}): `}media unavailable (${kind})`);
    this.name = "MediaUnavailable";
    this.kind = kind;
    this.status = about.status;
    this.detail = about.detail;
    this.declaredType = about.declaredType;
    this.bytes = about.bytes;
    this.limit = about.limit;
    this.itemIndex = about.itemIndex;
    this.url = about.url;
  }
}

/**
 * What a refusal is about.
 *
 * Five, because five different things are worth saying to whoever asked, and a
 * single flag can hold at most two of them. Held as a flag, every code nobody
 * enumerated landed on one named side, and the sentence for that side said
 * something specific and false about the file: a spent credit, a credential, a
 * model id no longer served and an edge server's timeout were all reported as
 * "the service would not take this media".
 *
 * Named rather than derived downstream, for the reason `UnavailableKind` next
 * to it is: a consumer switches over these exhaustively, so a kind added
 * without a sentence of its own is a compile error rather than a sentence
 * about something else.
 */
export type RefusalKind =
  /** The media request was refused; service facts determine what failed. */
  | "media"
  /** About the address we handed over: the backend could not fetch it. */
  | "unfetchable"
  /** About this deployment: the account, the credential, the model asked for. */
  | "deployment"
  /** About the moment: a second attempt could answer differently. */
  | "transient"
  /** About the question: the model declined it, and rewording can clear it. */
  | "content-filter";

/** How a batch travels, without attributing an inline failure to an image URL; `none` is a request of words alone. */
export type MediaTransport = "none" | "address" | "inline" | "mixed";

/**
 * What is known about a call the service would not answer.
 *
 * More than a status alone, because a status alone answers the
 * wrong question in three places: the code that matters may be inside the
 * envelope while the transport says 200; a 400 means the endpoint could not
 * fetch what we named or could not take what we sent, and which one it is
 * depends on how the media travelled; and words we wrote ourselves cannot
 * support a sentence about what the caller sent.
 */
export interface RefusalFacts {
  /** The code to judge by: the one inside an error the answer carried, where it carries one. */
  code: number;
  /** Whether all media are addresses, all are inline, the request mixes both, or it carries none. */
  transport: MediaTransport;
}

/**
 * The service would not answer this call.
 *
 * Carries a status even when that status is 200: this endpoint answers 200
 * with an `error` object in the body, which is a refusal wearing a success
 * code. Measured (inner#856, 2026-10-22): a content block came back 200 with
 * `error: {code: 403, message: "SAFETY", metadata: {error_type:
 * "content_policy_violation"}}`, once in three sends of the same audio.
 */
export class UnderstandRefused extends Error {
  /** The status this refusal was judged by. */
  readonly status: number;
  /** The words it is stated in: the service's, or ours when the body said nothing. */
  readonly detail: string;
  /** What the refusal is about. */
  readonly kind: RefusalKind;
  /**
   * Whether the upstream said it blocked the content. The same 403 is a key,
   * a budget or a content block, and only the upstream's own word tells them
   * apart; provider reads it in each upstream's adapter.
   */
  readonly blocked: boolean;

  /**
   * Build one.
   * @param status - The status this refusal was judged by.
   * @param detail - The words it is stated in, the service's or ours.
   * @param kind - What the refusal is about.
   * @param blocked - Whether the upstream said it blocked the content.
   * @param cause - The provider's error it was read from.
   */
  constructor(status: number, detail: string, kind: RefusalKind, blocked = false, cause?: unknown) {
    super(`understand refused (${status}, ${kind}): ${detail}`, cause === undefined ? undefined : { cause });
    this.name = "UnderstandRefused";
    this.status = status;
    this.detail = detail;
    this.kind = kind;
    this.blocked = blocked;
  }
}

/** What one understanding call needs to know. */
export interface UnderstandRequest {
  /** The media to look at, listen to, or watch. */
  media: readonly Media[];
  /** What to ask about it. */
  question: string;
  /** Our model id. */
  model: string;
  /** How much the model may write. */
  maxOutputTokens: number;
  /** How long this call may take. */
  timeoutMs: number;
  /** Whether anyone still wants the answer. */
  signal?: AbortSignal;
  /** Persist send authority immediately before the model request is issued. */
  onRequestSending?: () => Promise<void>;
  /**
   * Called once for each answer an upstream billed, however the call ended:
   * what it cost and the upstream that billed it.
   */
  onBilled: (cost: Cost, upstream: string) => void;
  /**
   * The key set the call runs on (inner#1953): the payer's when its caller resolved one, so no step falls back to our
   * keys; the deployment's when absent.
   */
  keys?: KeySet;
}

/** What one understanding call answered with. */
export interface UnderstandAnswer {
  /** What the model wrote. */
  text: string;
  /** Why it stopped writing, in the AI SDK's words, the same for every upstream. */
  finishReason: string;
}

/** What getting one address's media needs to know. */
export interface FetchMediaRequest {
  /** The address to get. */
  url: string;
  /** The largest file this caller will take. */
  maxBytes: number;
  /** Remaining total AV download allowance; images retain their own limit. */
  remainingDownloadBytes?: number;
  /** How long one delivery may take, up to the response headers. */
  fetchTimeoutMs: number;
  /** The rate a body is expected to arrive at, which sets the read budget. */
  minBytesPerSec: number;
  /** The smallest read budget, for a file too small for the rate to matter. */
  readFloorMs: number;
  /**
   * What this file already turned out to be, judged off its landed bytes.
   *
   * Our own storage answers with the type a ticket signed, which was guessed
   * from a file name; a caller holding the ledger's judgement is holding the
   * better answer, and the gate that let the run start used that one. Absent
   * for a caller that has no such record — an address off the open web.
   */
  ledgerType?: string;
  /** Whether anyone still wants it. */
  signal?: AbortSignal;
}

/**
 * What one whole media understanding call needs to know.
 *
 * Both halves' inputs, less the media itself — that is what the first half
 * produces. Stated as their intersection rather than retyped, so a field added
 * to either one is reachable from here without a third declaration to keep in
 * step, and no figure can be routed to the wrong parameter on the way down.
 *
 * `timeoutMs` is the model call's, beside `fetchTimeoutMs` which is the
 * fetch's.
 */
export type UnderstandAt = Omit<FetchMediaRequest, "url" | "ledgerType" | "remainingDownloadBytes"> &
  Omit<UnderstandRequest, "media"> & {
    /** Ordered source addresses, each carrying its own optional ledger type. */
    items: ReadonlyArray<Pick<FetchMediaRequest, "url" | "ledgerType">>;
    /** The kinds asked about; an item of another is unavailable, before any model is asked. All of them when left out. */
    kinds?: readonly MediaKind[];
  };

/**
 * Which model answers a reading, pinned.
 *
 * The user is not choosing a model — they pressed Understand, or an agent
 * called the tool — and one model covers all three media (user 2026-09-19).
 * The agent tool, the canvas route and the worker all read these, so a change
 * reaches every lane at once.
 *
 * Fixed here rather than configured: it is what every measurement behind
 * this capability was taken against. Which backend serves it is provider's
 * configuration.
 */
export const UNDERSTAND_PINS = {
  model: UNDERSTAND_MODEL.id,
} as const;
