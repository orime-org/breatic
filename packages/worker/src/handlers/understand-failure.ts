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

import { MediaUnavailable, UnderstandRefused } from "@breatic/domain";
import type { RefusalKind, UnavailableKind } from "@breatic/domain";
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

/**
 * The service answered, and the answer was empty.
 *
 * Nothing refused anything, so neither vocabulary above has a word for it:
 * the run finished with no reading to put on the node. It is a type rather
 * than a message because a message read back as a code is a sentence trusted
 * to stay spelled that way.
 */
export class AnsweredNothing extends Error {
  /** Builds the error a run with an empty answer throws. */
  public constructor() {
    super("the model answered nothing");
    this.name = "AnsweredNothing";
  }
}

/** A transcription stopped at the length it may write before it was done. */
export class CutShort extends Error {
  /** Builds the error a transcription that ran out of allowance throws. */
  public constructor() {
    super("the transcript reached the output ceiling before it ended");
    this.name = "CutShort";
  }
}

/**
 * A transcription the service blocked: a content filter stopped the answer, or
 * the service refused the request as a content violation. Measured once in
 * three sends of the same audio, at no cost, so it is worth asking again.
 */
export class TranscriptionBlocked extends Error {
  /**
   * Builds the error a blocked transcription throws.
   * @param how - The stop reason or error type the block arrived as.
   */
  public constructor(how: string) {
    super(`the transcription was blocked (${how})`);
    this.name = "TranscriptionBlocked";
  }
}

/** A transcription the service stopped writing part way, for a reason of its own. */
export class StoppedPartWay extends Error {
  /**
   * Builds the error a transcription that stopped part way throws.
   * @param finishReason - The stop reason the service gave.
   */
  public constructor(finishReason: string) {
    super(`the transcription stopped part way (${finishReason})`);
    this.name = "StoppedPartWay";
  }
}

/**
 * Kinds whose verdict a second attempt would only repeat.
 *
 * Each says something about the media or the question rather than about the
 * moment: the same bytes are the same size and the same format, and the same
 * question asked of the same service is refused the same way. The kinds left
 * out name the address, this deployment, or the draw itself — an answer that
 * came back empty is one a service sampled, and asking again genuinely
 * samples another. So {@link AnsweredNothing} is not one of these, and the
 * run's remaining attempts are spent on it.
 */
const MEDIA_ANSWER_STANDS: Readonly<Record<UnavailableKind, boolean>> = {
  unreachable: false,
  "unsupported-type": true,
  "too-large": true,
  slow: false,
  empty: true,
};

const REFUSAL_ANSWER_STANDS: Readonly<Record<RefusalKind, boolean>> = {
  media: true,
  unfetchable: false,
  deployment: false,
  transient: false,
  "content-filter": true,
};

/**
 * Whether running this job again would reach the same refusal.
 *
 * Worth asking because a repeat is not free here: it re-reads the media, up
 * to the ceiling, and a refusal from the service means the call was paid for.
 * @param err - Whatever the run threw.
 * @returns True when another attempt would land on the same answer.
 */
export function verdictStands(err: unknown): boolean {
  // provider answered the run failed: an upstream refused or failed it, or none can take it. A redelivery reads the
  // same answer.
  if (err instanceof MediaRunFailed) return true;
  // An account's key failed, or its row is gone (inner#1953): our key is never tried instead, so a lasting failure
  // reads the same on the next attempt, and a passing one (a 429, the upstream unreachable or a 5xx) may not.
  const keyFailure = accountKeyFailureIn(err);
  if (keyFailure !== undefined) return keyFailure.lasting;
  // A redelivery reads the same job, which has already ended.
  if (err instanceof ContainerJobFailed) return true;
  // The task's two hours do not come back.
  if (err instanceof DeadlinePassed) return true;
  if (err instanceof MediaUnavailable) return MEDIA_ANSWER_STANDS[err.kind];
  if (err instanceof UnderstandRefused) return REFUSAL_ANSWER_STANDS[err.kind];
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
  if (err instanceof UnderstandRefused) return REFUSAL_AS[err.kind];
  if (err instanceof CutShort) return "cut_short";
  if (err instanceof TranscriptionBlocked) return "declined";
  if (err instanceof StoppedPartWay) return "internal";
  if (err instanceof AnsweredNothing) return "no_result";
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
  media_refused: false,
  tool_failed: false,
  no_audio_track: false,
  cut_short: false,
  input_refused: false,
  model_not_configured: false,
  // About the account's key or its upstream, never the file (inner#1953).
  account_key_failed: false,
  account_key_missing: false,
  upstream_unavailable: false,
  // About an erase, expand or tracking run's range, selection or frames, never the file (inner#2048).
  erase_rejected: false,
  erase_mismatch: false,
  expand_rejected: false,
  tracking_empty: false,
  tracking_rejected: false,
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
