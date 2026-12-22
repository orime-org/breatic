// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a failed understand run as something the node's row can hold
 * (#2175).
 *
 * The capability says why it failed in its own vocabulary — five ways an
 * address yields nothing, five ways a service refuses. The row stores one of
 * ours, which is turned into a sentence where the user is. The two
 * vocabularies meet here and nowhere else.
 */

import { LongMediaBatchFailureError, LongMediaProcessingFailed, MediaUnavailable, ModelStopped, UnderstandRefused } from "@breatic/domain";
import { UnderstandInterrupted } from "@breatic/provider";
import type { LongMediaFailureReason, RefusalKind, UnavailableKind } from "@breatic/domain";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { accountKeyFailureIn } from "@breatic/provider";
import { DeadlinePassed } from "@breatic/shared";
import {
  assetNameFromUrl,
  encodeTaskFailure,
  formatNameOf,
  type TaskFailureReason,
} from "@breatic/shared";

/** What each way an address can yield nothing is stored as. */
const UNAVAILABLE_AS: Readonly<Record<UnavailableKind, TaskFailureReason>> = {
  unreachable: "source_unreachable",
  "unsupported-type": "understand_unsupported_type",
  "too-large": "understand_over_cap",
  // The canvas lane gives a read the task's time left, so a read that runs
  // long ends at the deadline and settles as expired (inner#1367). What
  // reaches this as "slow" is a body that stopped part way.
  slow: "source_cut_off",
  empty: "empty",
};

/**
 * What each way a service can refuse is stored as.
 *
 * Not one code between them. `internal` promises the address was fine and
 * that sending it again is what the person does next — true of the two that
 * are about this deployment or this moment, and false of the other three: the
 * safety gate refused this question, the service refused these bytes, and the
 * backend could not reach the address we handed it.
 */
const REFUSAL_AS: Readonly<Record<RefusalKind, TaskFailureReason>> = {
  "content-filter": "declined",
  media: "media_refused",
  unfetchable: "source_unreachable",
  deployment: "internal",
  transient: "internal",
};

/** Why a long-media job could not process the file, as the node's reason (inner#2457). */
const LONG_MEDIA_FAILURE_AS: Readonly<Record<LongMediaFailureReason, TaskFailureReason>> = {
  segment_failed: "tool_failed",
  job_failed: "tool_failed",
  job_expired: "expired",
  split_rejected: "internal",
  too_long: "tool_failed",
};

/**
 * The service answered, and the answer was empty.
 *
 * Nothing refused anything, so neither vocabulary above has a word for it:
 * the run finished with no reading to put on the node. It is a type rather
 * than a message because a message read back as a code is a sentence trusted
 * to stay spelled that way.
 */
export class AnsweredNothing extends ModelStopped {
  /** Builds the error a run with an empty answer throws. */
  public constructor() {
    super("stop", "the model answered nothing");
    this.name = "AnsweredNothing";
  }
}

/** A transcription stopped at the length it may write before it was done. */
export class CutShort extends ModelStopped {
  /** Builds the error a transcription that ran out of allowance throws. */
  public constructor() {
    super("length", "the transcript reached the output ceiling before it ended");
    this.name = "CutShort";
  }
}

/**
 * A transcription the service blocked: a content filter stopped the answer, or
 * the service refused the request as a content violation. Measured once in
 * three sends of the same audio, at no cost, so it is worth asking again.
 */
export class TranscriptionBlocked extends ModelStopped {
  /**
   * Builds the error a blocked transcription throws.
   * @param how - The stop reason or error type the block arrived as.
   * @param cause - The refusal it was read from, when it was one.
   */
  public constructor(how: string, cause?: unknown) {
    super("content-filter", `the transcription was blocked (${how})`, cause);
    this.name = "TranscriptionBlocked";
  }
}

/** A transcription the service stopped writing part way, for a reason of its own. */
export class StoppedPartWay extends ModelStopped {
  /**
   * Builds the error a transcription that stopped part way throws.
   * @param finishReason - The stop reason the service gave.
   */
  public constructor(finishReason: string) {
    super(finishReason, `the transcription stopped part way (${finishReason})`);
    this.name = "StoppedPartWay";
  }
}

/**
 * Whether a failed run settles now instead of going back to the queue.
 *
 * A repeat is not free here: it re-reads the media, up to the ceiling, and a
 * refusal from the service means the call was paid for. A failed read or
 * model call relies only on the transport's own sends, and the user starts
 * the reading again; an empty answer or a blocked transcription is a fresh
 * sample that another attempt may not repeat.
 * @param err - Whatever the run threw.
 * @param reading - Whether the task is an understanding or a transcription, rather than a model run.
 * @returns True when the run settles now.
 */
export function settlesNow(err: unknown, reading: boolean): boolean {
  // provider answered the run failed: an upstream refused or failed it, or none can take it. A redelivery reads the
  // same answer.
  if (err instanceof MediaRunFailed) return true;
  // An account's key failed, or its row is gone (inner#1953): our key is never tried instead. A reading or a
  // transcription settles now whatever the failure, relying only on the transport's own sends (inner#2072 design 4.13);
  // a model run settles a lasting failure and leaves a passing one (a 429, the upstream unreachable or a 5xx) to
  // another attempt (inner#2177).
  const keyFailure = accountKeyFailureIn(err);
  if (keyFailure !== undefined) return reading || keyFailure.lasting;
  // The job ended without its outputs, and a redelivery reads the same job; or a call to the ingest Worker still
  // failed after the transport's sends, and the user starts the run again.
  if (err instanceof ContainerJobFailed) return true;
  // The task's two hours do not come back.
  if (err instanceof DeadlinePassed) return true;
  // Every way a read or a model call fails stands: each relies only on the transport's own sends, a queue retry would
  // stack a second layer on them, and the user starts the reading again. A long-media rerun cannot repeat a batch
  // that was marked unknown either.
  if (
    err instanceof MediaUnavailable ||
    err instanceof UnderstandRefused ||
    err instanceof UnderstandInterrupted ||
    err instanceof LongMediaBatchFailureError ||
    // A long-media job that could not process the file ends the same way on a rerun (inner#2457).
    err instanceof LongMediaProcessingFailed
  ) return true;
  // The same output allowance applies on the next attempt.
  if (err instanceof CutShort) return true;
  return false;
}

/**
 * Read what a run threw as the code its row holds.
 * @param err - Whatever the run threw.
 * @returns The stored code, which the user is told in their own language.
 */
export function understandFailureCode(err: unknown): TaskFailureReason {
  const keyFailure = accountKeyFailureIn(err);
  if (keyFailure !== undefined) return keyFailure.kind;
  if (err instanceof MediaUnavailable) return UNAVAILABLE_AS[err.kind];
  // A content block can come as a 403, the status of a refused key too; only the upstream's own word tells them apart.
  if (err instanceof UnderstandRefused) return err.blocked ? "declined" : REFUSAL_AS[err.kind];
  if (err instanceof CutShort) return "cut_short";
  if (err instanceof TranscriptionBlocked) return "declined";
  if (err instanceof StoppedPartWay) return "internal";
  if (err instanceof AnsweredNothing) return "no_result";
  // A long-media job that could not process the file says so; one that ran out of time says that; a refused split
  // is ours (inner#2457).
  if (err instanceof LongMediaProcessingFailed) return LONG_MEDIA_FAILURE_AS[err.reason];
  // Something on our side broke, and which part is in the log rather than on
  // the node: a user has the same thing to do either way.
  return "internal";
}

/**
 * Which causes say something about the file itself.
 *
 * Every cause is named, so a cause added to the vocabulary does not compile
 * until somebody decides whether its sentence names a file — the user is
 * asking which of theirs this happened to, and a list of today's two would
 * answer that for two of them forever.
 */
const SAYS_SOMETHING_ABOUT_THE_FILE: Readonly<
  Record<TaskFailureReason, boolean>
> = {
  understand_unsupported_type: true,
  understand_over_cap: true,
  aborted: false,
  cancelled: false,
  over_cap: false,
  expired: false,
  no_result: false,
  source_unreachable: false,
  source_cut_off: false,
  unsupported_type: false,
  empty: false,
  internal: false,
  no_credits: false,
  credits_held: false,
  declined: false,
  content_blocked: false,
  generation_failed: false,
  media_refused: false,
  tool_failed: false,
  no_audio_track: false,
  cut_short: false,
  input_refused: false,
  model_not_configured: false,
  relaxed_moderation_not_allowed: false,
  relaxed_moderation_region: false,
  draft_missing: false,
  draft_unusable: false,
  draft_no_access: false,
  draft_expired: false,
  // About the account's key or its upstream, never the file (inner#1953).
  account_key_failed: false,
  account_key_missing: false,
  upstream_unavailable: false,
  upstream_not_offered: false,
  tool_not_offered: false,
  model_retired: false,
  track_missing: false,
  // About an erase, expand or tracking run's range, selection or frames, never the file (inner#2048).
  erase_rejected: false,
  erase_mismatch: false,
  expand_rejected: false,
  tracking_empty: false,
  tracking_rejected: false,
  // About a lip-sync run's person or its dialogue audio, never the file read (inner#2047).
  lipsync_no_face: false,
  lipsync_rejected: false,
  lipsync_model_failed: false,
  // About a segment retake's model, never the file read (inner#2262).
  retake_rejected: false,
  retake_model_failed: false,
  // About a proposal card's run step and why it never ran, never the file (inner#2193).
  upstream_failed: false,
  missing_source: false,
  prompt_not_taken: false,
  too_many_inputs: false,
  param_too_short: false,
  storage_full: false,
  spend_cap_reached: false,
  account_inactive: false,
  no_access: false,
};

/**
 * What a failed read's row holds: the code, and the file it was about.
 *
 * A refusal over a file leaves the user asking which of theirs this was,
 * and what about it we would not take. This run holds every part of that
 * answer at the moment it refuses — the address it was handed names the
 * asset, and the classification carries the type it judged and the size it
 * measured — so they are written down here rather than left for a surface
 * that cannot reach them (user 2026-09-20).
 *
 * A cause that says nothing about a file adds nothing; `encodeTaskFailure`
 * settles that, and stores the bare code.
 * Which reading failed travels whatever the cause: the sentence names the act
 * the user asked for, on the row and in the history alike (inner#856).
 * @param err - Whatever the run threw.
 * @param sourceUrl - The address this run was handed.
 * @param reading - Which reading this was, when it was not an understanding.
 * @returns What to store in the row's `error_message`.
 */
export function understandFailureMessage(
  err: unknown,
  sourceUrl: string | undefined,
  reading?: "transcribe",
): string {
  const reason = understandFailureCode(err);
  const about = err instanceof MediaUnavailable ? err : undefined;
  return encodeTaskFailure(reason, {
    ...(SAYS_SOMETHING_ABOUT_THE_FILE[reason] && {
      file: assetNameFromUrl(sourceUrl) ?? undefined,
      type: formatNameOf(about?.declaredType) ?? undefined,
      bytes: about?.bytes,
    }),
    ...(reading !== undefined && { reading }),
  });
}
