// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ModelStopped } from "@domain/provider/grade-failure.js";
import { groupLongMediaSegments } from "@domain/understand/segment-batches.js";
import { understandMedia } from "@domain/understand/understand.js";
import { understandMediaAt } from "@domain/understand/understand-at.js";
import { extractPromptText } from "@breatic/shared";
import type { UnderstandAt } from "@domain/understand/types.js";
import type { LongMediaSegmentReference } from "@domain/understand/segment-batches.js";
import type { UnderstandAtAnswer } from "@domain/understand/understand-at.js";
import { longMediaInputDigest } from "@domain/understand/long-media-checkpoint.js";

/** A model call a long-media reading needs, a batch or the merge, returned an answer that was not complete. */
export class LongMediaBatchIncompleteError extends ModelStopped {
  /**
   * Build the failure for one incomplete answer.
   * @param finishReason - The reason the model stopped before finishing.
   * @param model - The model that stopped, for the log.
   * @param upstream - The upstream that served it, for the log.
   */
  public constructor(finishReason: string, public readonly model?: string, public readonly upstream?: string) {
    super(finishReason, `Long-media call stopped before completion (${finishReason}).`);
    this.name = "LongMediaBatchIncompleteError";
  }
}

/** Source intervals completed before one required batch failed. */
export interface LongMediaBatchInterval {
  startUs: string;
  endUs: string;
}

/** The durable state returned before one batch may call the model. */
export type LongMediaBatchStart =
  | { kind: "prepared"; attemptId: string }
  | { kind: "ready"; answer: Pick<UnderstandAtAnswer, "text" | "kind" | "kinds"> }
  | { kind: "unknown" }
  | { kind: "busy" };

/** A durable attempt store for long-media batch requests. */
export interface LongMediaBatchCheckpoint {
  begin(
    batchKey: string,
    inputDigest: string,
    interval: LongMediaBatchInterval,
  ): Promise<LongMediaBatchStart>;
  markSending(batchKey: string, inputDigest: string, attemptId: string): Promise<void>;
  saveAttempt(
    batchKey: string,
    inputDigest: string,
    attemptId: string,
    answer: Pick<UnderstandAtAnswer, "text" | "kind" | "kinds">,
  ): Promise<void>;
  markUnknown(batchKey: string, inputDigest: string, attemptId: string): Promise<void>;
}

/** A call the reading needs failed after earlier source intervals completed: a batch, or the merge of their answers. */
export class LongMediaBatchFailureError extends Error {
  readonly completedIntervals: LongMediaBatchInterval[];
  readonly failedInterval: LongMediaBatchInterval | undefined;

  /**
   * Build a failure that identifies coverage without exposing partial answer text.
   * @param completedIntervals - Source intervals whose answers were checkpointed.
   * @param failedInterval - The source interval whose batch failed; undefined when the merge did.
   * @param cause - The underlying request or checkpoint error.
   */
  public constructor(
    completedIntervals: LongMediaBatchInterval[],
    failedInterval: LongMediaBatchInterval | undefined,
    cause: unknown,
  ) {
    const completed = completedIntervals.map(formatInterval).join(", ");
    super(
      `Long-media ${failedInterval ? "batch" : "merge"} failed. Completed intervals: ${completed || "none"}.` +
        (failedInterval ? ` Failed interval: ${formatInterval(failedInterval)}.` : ""),
      { cause },
    );
    this.name = "LongMediaBatchFailureError";
    this.completedIntervals = completedIntervals;
    this.failedInterval = failedInterval;
  }
}

/** A caller's request for one ordered long-media source. */
export interface UnderstandMediaInBatchesRequest extends Omit<UnderstandAt, "items"> {
  /** The caller's maximum media items in one model request. */
  maxItems: number;
  checkpoint?: LongMediaBatchCheckpoint;
  /**
   * Answer once about the whole file: several batches' answers go back to the model with the question to be written as
   * one, and a single batch's answer carries no time label. Without it, each batch's answer stands under its times.
   */
  oneAnswer?: boolean;
}

/** What a checkpoint keeps of one model call's answer. */
type StepAnswer = Pick<UnderstandAtAnswer, "text" | "kind" | "kinds">;

/** The checkpoint key of the call that writes the batches' answers as one; no batch key is a bare word. */
const MERGE_KEY = "merge";

/**
 * Make one model call of a long-media reading at most once: a saved answer is returned without calling, and a call
 * whose outcome was lost is never repeated.
 * @param checkpoint - Where the reading keeps its calls' answers; none runs the call every time.
 * @param key - The step this call is.
 * @param inputDigest - What the call is made with.
 * @param interval - The source interval it covers.
 * @param call - Makes the call, telling the checkpoint first when it is given the way to.
 * @returns The answer, saved or fresh.
 * @throws {Error} When the call fails, or the checkpoint says it may not be made.
 */
async function answerOnce(
  checkpoint: LongMediaBatchCheckpoint | undefined,
  key: string,
  inputDigest: string,
  interval: LongMediaBatchInterval,
  call: (sending: { onRequestSending?: () => Promise<void> }) => Promise<StepAnswer>,
): Promise<StepAnswer> {
  if (!checkpoint) return call({});
  const start = await checkpoint.begin(key, inputDigest, interval);
  if (start.kind === "ready") return start.answer;
  if (start.kind === "unknown") throw new Error("The long-media call's outcome is unknown; the model request was not repeated.");
  if (start.kind === "busy") throw new Error("The long-media call is already owned by another active attempt.");
  try {
    const { text, kind, kinds } = await call({
      onRequestSending: () => checkpoint.markSending(key, inputDigest, start.attemptId),
    });
    await checkpoint.saveAttempt(key, inputDigest, start.attemptId, { text, kind, kinds });
    return { text, kind, kinds };
  } catch (cause) {
    await checkpoint.markUnknown(key, inputDigest, start.attemptId);
    throw cause;
  }
}

/**
 * Understand source-ordered media segments in byte-limited multi-item requests.
 * @param request - The question, model and caller's request limits.
 * @param segments - Registered segments in source-time order with measured sizes.
 * @returns The ordered text and media kinds from the completed requests, or the one answer when it was asked for.
 * @throws {RangeError} When the segment list or its request limits are invalid.
 * @throws {LongMediaBatchFailureError} When a request the reading needs fails or stops before completion.
 * @throws {Error} When the caller stops the operation.
 */
export async function understandMediaInBatches(
  request: UnderstandMediaInBatchesRequest,
  segments: readonly LongMediaSegmentReference[],
): Promise<UnderstandAtAnswer> {
  if (segments.length === 0) throw new RangeError("Long media understanding requires at least one segment.");

  const batches = groupLongMediaSegments(segments, {
    maxBytes: request.maxBytes,
    maxItems: request.maxItems,
  });
  const { maxItems: _maxItems, checkpoint, oneAnswer, ...callerRequest } = request;
  let servedBy: string | undefined;
  const understandRequest = {
    ...callerRequest,
    onBilled: (...billed: Parameters<typeof request.onBilled>): void => {
      servedBy = billed[1];
      request.onBilled(...billed);
    },
  };
  const texts: string[] = [];
  const kinds: UnderstandAtAnswer["kinds"] = [];
  let kind: UnderstandAtAnswer["kind"] | undefined;
  let answered = false;

  const completedIntervals: LongMediaBatchInterval[] = [];
  for (const [batchIndex, batch] of batches.entries()) {
    request.signal?.throwIfAborted();
    const interval = { startUs: batch[0]!.startUs, endUs: batch[batch.length - 1]!.endUs };
    const inputDigest = longMediaInputDigest({
      question: request.question,
      model: request.model,
      maxOutputTokens: request.maxOutputTokens,
      promptVersion: "long-media-batch-v1",
      batch: batch.map(({ url, ledgerType, sizeBytes, startUs, endUs }) => ({
        url, ledgerType, sizeBytes, startUs, endUs,
      })),
    });
    const timeline = batch.map((segment, index) => `item ${String(index + 1)}: ${formatInterval(segment)}`).join("; ");
    const batchKey = `${String(batchIndex)}:${interval.startUs}:${interval.endUs}`;
    let answer: StepAnswer;
    try {
      answer = await answerOnce(checkpoint, batchKey, inputDigest, interval, async (sending) => {
        const fresh = await understandMediaAt({
          ...understandRequest,
          ...sending,
          question: extractPromptText(
            "These ordered media items are segments from one original media file. Their original source-time " +
              `intervals, in item order, are: ${timeline}. Use the original timeline when referring to times; ` +
              "each segment's local 00:00 is not the source's 00:00.\n\nQuestion: " + request.question,
          ),
          items: batch.map(({ url, ledgerType }) => ledgerType === undefined ? { url } : { url, ledgerType }),
        });
        if (fresh.finishReason !== "stop") throw new LongMediaBatchIncompleteError(fresh.finishReason, request.model, servedBy);
        return fresh;
      });
    } catch (cause) {
      throw new LongMediaBatchFailureError(completedIntervals, interval, cause);
    }
    kind ??= answer.kind;
    kinds.push(...answer.kinds);
    answered ||= answer.text !== "";
    texts.push(oneAnswer && batches.length === 1
      ? answer.text
      : `[${formatClockTime(interval.startUs)}–${formatClockTime(interval.endUs)}]\n${answer.text}`);
    completedIntervals.push(interval);
  }

  if (kind === undefined) throw new RangeError("Long media understanding did not produce a media batch.");
  const joined = { text: texts.join("\n\n"), kind, kinds };
  if (!oneAnswer || batches.length === 1) return { ...joined, finishReason: "stop" };
  // Time labels over nothing are not an answer.
  if (!answered) return { ...joined, text: "", finishReason: "stop" };

  request.signal?.throwIfAborted();
  const whole = { startUs: completedIntervals[0]!.startUs, endUs: completedIntervals.at(-1)!.endUs };
  const question = mergeQuestion(request.question, joined.text);
  const mergeDigest = longMediaInputDigest({ question, model: request.model, maxOutputTokens: request.maxOutputTokens });
  try {
    const merged = await answerOnce(checkpoint, MERGE_KEY, mergeDigest, whole, async (sending) => {
      const fresh = await understandMedia({
        ...understandRequest,
        ...sending,
        media: [],
        question,
      });
      // An answer that did not fit is no whole answer, and is kept as none.
      if (fresh.finishReason === "length") return { ...joined, text: "" };
      if (fresh.finishReason !== "stop") throw new LongMediaBatchIncompleteError(fresh.finishReason, request.model, servedBy);
      return { ...joined, text: fresh.text };
    });
    // Every batch was answered in full, so without one answer about the whole file its parts still stand.
    return { ...joined, text: merged.text || joined.text, finishReason: "stop" };
  } catch (cause) {
    throw new LongMediaBatchFailureError(completedIntervals, undefined, cause);
  }
}

/**
 * Ask for the batches' answers to be written as one answer about the whole file. The answers are the model's own
 * words, whose markup and indentation belong to them, so only the user's request is cleaned.
 * @param question - What the user asked of the file.
 * @param answers - Each batch's answer under its times, in order.
 * @returns The question for the model.
 * @throws {never} Never.
 */
function mergeQuestion(question: string, answers: string): string {
  return "One media file was too long to read at once, so it was read in consecutive parts, and each part was asked the " +
    "same request. Below are the answers for the parts, in order, each under the part's time range. Write the one " +
    "answer to the request for the whole file, using only what these answers say and keeping their detail. When " +
    "the request asks for a list or a timeline, keep every entry in time order. Do not mention the parts.\n\n" +
    `Request: ${extractPromptText(question)}\n\nAnswers:\n\n${answers}`;
}

/**
 * Format an integer microsecond timestamp as the whole-second clock time a user reads beside an answer: `mm:ss`, or
 * `h:mm:ss` from an hour on. Digits only, so it reads the same in every interface language; a start a moment before
 * the source's zero reads as 00:00.
 * @param value - The source timestamp in integer microseconds.
 * @returns The clock time.
 * @throws {RangeError} When the timestamp is not an integer string.
 */
function formatClockTime(value: string): string {
  const us = sourceUs(value);
  const totalSeconds = us < 0n ? 0n : us / 1_000_000n;
  const hours = totalSeconds / 3600n;
  const minutes = (totalSeconds / 60n) % 60n;
  const seconds = totalSeconds % 60n;
  const mmss = `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  return hours > 0n ? `${hours.toString()}:${mmss}` : mmss;
}

/**
 * Format a source interval as its two timecodes, the end excluded.
 * @param interval - The interval.
 * @returns The text.
 * @throws {RangeError} When a timestamp is not an integer string.
 */
function formatInterval(interval: LongMediaBatchInterval): string {
  return `[${formatSourceTimeUs(interval.startUs)}, ${formatSourceTimeUs(interval.endUs)})`;
}

/**
 * Format an integer microsecond timestamp as a signed source-timeline timecode.
 * @param value - The source timestamp in integer microseconds.
 * @returns A timecode with six fractional digits.
 * @throws {RangeError} When the timestamp is not an integer string.
 */
function formatSourceTimeUs(value: string): string {
  const timestampUs = sourceUs(value);
  const sign = timestampUs < 0n ? "-" : "";
  const absoluteUs = timestampUs < 0n ? -timestampUs : timestampUs;
  const hours = absoluteUs / 3_600_000_000n;
  const minutes = (absoluteUs / 60_000_000n) % 60n;
  const seconds = (absoluteUs / 1_000_000n) % 60n;
  const microseconds = absoluteUs % 1_000_000n;
  return `${sign}${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}:` +
    `${seconds.toString().padStart(2, "0")}.${microseconds.toString().padStart(6, "0")}`;
}

/**
 * Read a source timestamp written as integer microseconds.
 * @param value - The timestamp text.
 * @returns The timestamp.
 * @throws {RangeError} When the text is not an integer.
 */
function sourceUs(value: string): bigint {
  if (!/^(0|-?[1-9][0-9]*)$/.test(value)) throw new RangeError("Source timestamps must be integer microseconds.");
  return BigInt(value);
}
