// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Completion messages (inner#2072 design 4.1, 4.2): what the ingest Worker's
 * sources write into a `CompletionOutbox` Durable Object when their work
 * changes state, and what our services pull back. The writer (the Worker) and
 * the readers (the worker service's pull loop, each server process's inbox)
 * read the same schema from here.
 *
 * A body carries where it goes and a small conclusion only: the kind, the
 * waiter the submitter named, the object and source it is about, a status and,
 * for uploads and link fetches, the storage reports the Worker
 * measured. Anything larger is read back from its source by id.
 *
 * The field names of the pull and acknowledge bodies follow the Cloudflare
 * Queues pull consumer API (`batch_size`, `visibility_timeout_ms`, `lease_id`,
 * `acks`, `retries[].delay_ms`).
 */

import { z } from "zod";

import {
  SERVER_INBOX_PREFIX,
  SHARED_COMPLETION_OUTBOX,
  completionWaiterSchema,
} from "@shared/upload/completion-waiter.js";
import { ingestMeasurements } from "@shared/upload/ingest-client.js";

/** Every source that writes a completion message, one kind each. */
export const COMPLETION_KINDS = [
  "mini_tool",
  "web_animation",
  "long_media",
  "media_read",
  "page_read",
  "upload_finished",
  "upload_media",
  "fetch_finished",
  "peaks_ready",
  "asset_media",
] as const;

/** What a completion message says about its object. */
export type CompletionKind = (typeof COMPLETION_KINDS)[number];

/**
 * The statuses a message carries: the outcomes of design 4.1, plus `progress`
 * for a state change that does not end the work (a web-animation phase, a
 * long-media segment measured).
 */
export const COMPLETION_STATUSES = [
  "done",
  "failed",
  "cancelled",
  "expired",
  "stopped",
  "refused",
  "progress",
] as const;

/** One message's status. */
export type CompletionStatus = (typeof COMPLETION_STATUSES)[number];

export {
  SERVER_INBOX_PREFIX,
  SHARED_COMPLETION_OUTBOX,
  completionOutboxName,
  completionWaiterSchema,
  type CompletionWaiter,
} from "@shared/upload/completion-waiter.js";

/**
 * What the Worker measured over one stored object, with the key it is stored
 * under. `mediaRead` says whether the media was read (`read`, also for a file
 * that holds none) or the read failed on our side (`failed`, inner#2379), which
 * still carries the numbers when only the cover was missed; a report no media
 * read stands behind carries none.
 */
export const storageReportSchema = ingestMeasurements.extend({
  storageKey: z.string().min(1).max(500),
  mediaRead: z.enum(["read", "failed"]).optional(),
});

/** One stored object's report. */
export type StorageReport = z.infer<typeof storageReportSchema>;

/** The media numbers a read after the report found, held to the report's own rules. */
const mediaNumbersSchema = ingestMeasurements.pick({ width: true, height: true, durationSeconds: true });

const statusSchema = z.enum(COMPLETION_STATUSES);

/** The fields every message carries. */
const common = {
  objectId: z.string().min(1).max(500),
  source: z.string().min(1).max(500),
  status: statusSchema,
  reason: z.string().min(1).max(200).optional(),
};

/** A message from a container Durable Object: every submission names its waiter. */
const containerMessageSchema = z.object({
  kind: z.enum(["mini_tool", "web_animation", "long_media", "media_read", "page_read"]),
  waiter: completionWaiterSchema,
  ...common,
});

/**
 * The planned tool's model step a pulled link lands on (inner#2048): `derived`
 * for an intermediate object pinned on the run, `staged` for a removal's
 * product staged on its generate step until the commit point registers it.
 * The Worker writes it back unchanged into the fetch_finished message, so the
 * pull loop writes that step instead of registering an asset.
 */
export const modelStepOutputSchema = z.strictObject({
  kind: z.enum(["derived", "staged"]),
  taskId: z.uuid(),
  stepId: z.uuid(),
});

/** Where a pulled model step's output lands. */
export type ModelStepOutput = z.infer<typeof modelStepOutputSchema>;

/**
 * How a picture is stored rolled half its width (inner#1696): `true` for the
 * picture as it is; `repairOf` for one a model repaired, naming the key of the
 * rolled picture it repaired, which keeps all but the strip about its middle.
 */
export const halfWidthRollSchema = z.union([z.literal(true), z.strictObject({ repairOf: z.string().min(1) })]);

/** How a picture is stored rolled half its width. */
export type HalfWidthRoll = z.infer<typeof halfWidthRollSchema>;

/**
 * Check a storage message: a stored object carries its report, a refusal or
 * failure carries its reason.
 * @param body - The parsed message.
 * @param body.status - Its status.
 * @param body.report - Its storage report, when it carries one.
 * @param body.reason - Its reason, when it names one.
 * @param ctx - The refinement context to report on.
 */
function checkStored(
  body: { status: CompletionStatus; report?: StorageReport; reason?: string },
  ctx: z.RefinementCtx,
): void {
  if (body.status === "done" && body.report === undefined) {
    ctx.addIssue({ code: "custom", path: ["report"], message: "A stored object carries its report" });
  }
  if ((body.status === "refused" || body.status === "failed") && body.reason === undefined) {
    ctx.addIssue({ code: "custom", path: ["reason"], message: "A refusal or failure names its reason" });
  }
}

/** A storage message from an up_ instance. */
const uploadFinishedMessageSchema = z
  .object({
    kind: z.literal("upload_finished"),
    waiter: completionWaiterSchema.optional(),
    ...common,
    report: storageReportSchema.optional(),
  })
  .superRefine(checkStored);

/** A storage message from an ft_ instance; only a pull lands on a model step. */
const fetchFinishedMessageSchema = z
  .object({
    kind: z.literal("fetch_finished"),
    waiter: completionWaiterSchema.optional(),
    ...common,
    report: storageReportSchema.optional(),
    stepOutput: modelStepOutputSchema.optional(),
  })
  .superRefine(checkStored);

/** The media-info message of an up_ instance: the report plus the numbers it read. */
const uploadMediaMessageSchema = z.object({
  kind: z.literal("upload_media"),
  waiter: completionWaiterSchema.optional(),
  ...common,
  report: storageReportSchema,
  media: mediaNumbersSchema,
});

/**
 * The message of a pk_ instance once an audio object's waveform stands beside
 * it: nobody waits on it, and the pull loop finds the asset rows by the key.
 */
const peaksReadyMessageSchema = z.object({
  kind: z.literal("peaks_ready"),
  waiter: completionWaiterSchema.optional(),
  ...common,
  status: z.literal("done"),
});

/**
 * The message of an md_ instance (inner#2379): what one more read of a stored
 * object found, numbers all null when the file holds none. `coverMissed` says
 * the cover could not be cut or stored on our side and is still owed. Nobody
 * waits on it, and the pull loop finds the asset rows by the key.
 */
const assetMediaMessageSchema = z.object({
  kind: z.literal("asset_media"),
  waiter: completionWaiterSchema.optional(),
  ...common,
  status: z.literal("done"),
  contentType: ingestMeasurements.shape.contentType,
  media: mediaNumbersSchema,
  cover: ingestMeasurements.shape.cover,
  coverMissed: z.boolean().optional(),
});

/** What one more read of a stored object found. */
export type AssetMediaMessage = z.infer<typeof assetMediaMessageSchema>;

/** Any completion message body. */
export const completionMessageSchema = z.union([
  containerMessageSchema,
  uploadFinishedMessageSchema,
  fetchFinishedMessageSchema,
  uploadMediaMessageSchema,
  peaksReadyMessageSchema,
  assetMediaMessageSchema,
]);

/** A completion message body. */
export type CompletionMessage = z.infer<typeof completionMessageSchema>;

/** The shared outbox or one server process's inbox, and nothing else. */
const outboxNameSchema = z.union([
  z.literal(SHARED_COMPLETION_OUTBOX),
  z.templateLiteral([SERVER_INBOX_PREFIX, z.uuid()]),
]);

/** `POST /completions/pull`: lease up to `batch_size` messages, holding an empty pull up to `wait_ms`. */
export const completionPullRequestSchema = z.strictObject({
  outbox: outboxNameSchema,
  batch_size: z.number().int().min(1).max(100),
  visibility_timeout_ms: z.number().int().positive(),
  wait_ms: z.number().int().nonnegative(),
});

/** A pull request body. */
export type CompletionPullRequest = z.infer<typeof completionPullRequestSchema>;

/** One leased message. Its body is kept as it came, so an unreadable one can still be acknowledged. */
const leasedMessageSchema = z.object({
  lease_id: z.string().min(1),
  id: z.string().min(1),
  timestamp_ms: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  body: z.unknown(),
});

/** What a pull answers. */
export const completionPullResponseSchema = z.object({ messages: z.array(leasedMessageSchema) });

/** One leased message as a pull answers it. */
export type LeasedCompletion = z.infer<typeof leasedMessageSchema>;

/** `POST /completions/ack`: remove the acknowledged leases, put the retried ones back after their delay. */
export const completionAckRequestSchema = z.strictObject({
  outbox: outboxNameSchema,
  acks: z.array(z.strictObject({ lease_id: z.string().min(1) })),
  retries: z.array(z.strictObject({ lease_id: z.string().min(1), delay_ms: z.number().int().nonnegative() })),
});

/** An acknowledge request body. */
export type CompletionAckRequest = z.infer<typeof completionAckRequestSchema>;
