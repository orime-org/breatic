// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Completion messages (#1532 design 4.1, 4.2): what the ingest Worker's
 * sources write into a `CompletionOutbox` Durable Object when their work
 * changes state, and what our services pull back. The writer (the Worker) and
 * the readers (the worker service's pull loop, each server process's inbox)
 * read the same schema from here.
 *
 * A body carries where it goes and a small conclusion only: the kind, the
 * waiter the submitter named, the object and source it is about, a status and,
 * for uploads, link fetches and AIGC runs, the storage reports the Worker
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
  "aigc_result",
  "aigc_cost",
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

/** What the Worker measured over one stored object, with the key it is stored under. */
export const storageReportSchema = ingestMeasurements.extend({
  storageKey: z.string().min(1).max(500),
});

/** One stored object's report. */
export type StorageReport = z.infer<typeof storageReportSchema>;

/** The media numbers a deferred media read found. */
const mediaNumbersSchema = z.object({
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  durationSeconds: z.number().positive().nullable(),
});

const statusSchema = z.enum(COMPLETION_STATUSES);

/**
 * The longest each free-text field of a message may be. A writer cuts what it
 * passes on from elsewhere (a provider's error) to these, or the whole message
 * would be unreadable.
 */
export const COMPLETION_TEXT_LIMITS = {
  reason: 200,
  servedBy: 100,
  notice: 200,
  upstreamMessage: 4_000,
} as const;

/** The fields every message carries. */
const common = {
  objectId: z.string().min(1).max(500),
  source: z.string().min(1).max(500),
  status: statusSchema,
  reason: z.string().min(1).max(COMPLETION_TEXT_LIMITS.reason).optional(),
};

/** A message from a container Durable Object: every submission names its waiter. */
const containerMessageSchema = z.object({
  kind: z.enum(["mini_tool", "web_animation", "long_media", "media_read", "page_read"]),
  waiter: completionWaiterSchema,
  ...common,
});

/**
 * A storage message from an up_ or ft_ instance: a stored object carries its
 * report, a refusal or failure carries its reason.
 */
const storedMessageSchema = z
  .object({
    kind: z.enum(["upload_finished", "fetch_finished"]),
    waiter: completionWaiterSchema.optional(),
    ...common,
    report: storageReportSchema.optional(),
  })
  .superRefine((body, ctx) => {
    if (body.status === "done" && body.report === undefined) {
      ctx.addIssue({ code: "custom", path: ["report"], message: "A stored object carries its report" });
    }
    if ((body.status === "refused" || body.status === "failed") && body.reason === undefined) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "A refusal or failure names its reason" });
    }
  });

/** The media-info message of an up_ instance: the report plus the numbers it read. */
const uploadMediaMessageSchema = z.object({
  kind: z.literal("upload_media"),
  waiter: completionWaiterSchema.optional(),
  ...common,
  report: storageReportSchema,
  media: mediaNumbersSchema,
});

/**
 * The conclusion of an ai_ run as provider returns it (design 4.9). The cost,
 * clone and warning entries are provider's own shapes, which this package
 * cannot import; the worker reads them with provider's schemas.
 */
const aigcResultFields = {
  waiter: completionWaiterSchema,
  ...common,
  outputs: z.array(storageReportSchema),
  costs: z.array(z.unknown()),
  passedOverCosts: z.array(z.unknown()),
  pending: z.array(z.unknown()),
  servedBy: z.string().min(1).max(COMPLETION_TEXT_LIMITS.servedBy).optional(),
  notice: z.string().max(COMPLETION_TEXT_LIMITS.notice).optional(),
  upstreamMessage: z.string().max(COMPLETION_TEXT_LIMITS.upstreamMessage).optional(),
  clones: z.array(z.unknown()),
  retiredClones: z.array(z.unknown()),
  warnings: z.array(z.unknown()),
};

/** The result message of an ai_ run. */
const aigcResultMessageSchema = z.object({ kind: z.literal("aigc_result"), ...aigcResultFields });

/** The cost message of an ai_ run: the whole result plus what each pending cost's lookup found. */
const aigcCostMessageSchema = z.object({
  kind: z.literal("aigc_cost"),
  ...aigcResultFields,
  lookedUpCosts: z.array(z.unknown()),
});

/** Any completion message body. */
export const completionMessageSchema = z.union([
  containerMessageSchema,
  storedMessageSchema,
  uploadMediaMessageSchema,
  aigcResultMessageSchema,
  aigcCostMessageSchema,
]);

/** A completion message body. */
export type CompletionMessage = z.infer<typeof completionMessageSchema>;

/** The result message of an ai_ run. */
export type AigcResultMessage = z.infer<typeof aigcResultMessageSchema>;

/** The cost message of an ai_ run. */
export type AigcCostMessage = z.infer<typeof aigcCostMessageSchema>;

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
