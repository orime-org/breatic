// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { CREDIT_SOURCE_KINDS, creditRowDecimalSchema, parseCreditDecimal } from "@breatic/shared";

export const CREDIT_LOT_INVALIDATION_REFUSAL_CODES = ["lot_not_found", "lot_deleted", "snapshot_changed", "already_invalidated", "refund_in_progress", "already_refunded"] as const;
export const creditLotInvalidationKeySchema = z.string().regex(/^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const amount = creditRowDecimalSchema.refine(value => parseCreditDecimal(value) >= 0n);

export const creditLotInvalidationSnapshotSchema = z.object({
  userId: z.string().uuid(),
  sourceId: z.string().uuid(),
  sourceKind: z.enum(CREDIT_SOURCE_KINDS),
  lifecycle: z.enum(["active", "depleted", "refund_pending", "refunding", "refunded", "invalidated"]),
  remainingCredits: amount,
  designatedStudioId: z.string().uuid().nullable(),
}).strict();

export const creditLotInvalidationWriteSchema = z.object({
  reason: z.string().trim().min(1).max(500).refine(value => !value.includes("\u0000")),
  expected: creditLotInvalidationSnapshotSchema,
}).strict();

export const creditLotInvalidationOperationSchema = z.object({
  key: creditLotInvalidationKeySchema,
  lotId: z.string().uuid(),
  adminId: z.string().uuid(),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  recordedAt: z.string().datetime({ offset: true }),
}).strict();

export const creditLotInvalidationResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("applied"),
    operation: creditLotInvalidationOperationSchema,
    before: creditLotInvalidationSnapshotSchema,
    after: creditLotInvalidationSnapshotSchema,
    invalidatedCredits: amount,
  }).strict(),
  z.object({
    status: z.literal("refused"),
    operation: creditLotInvalidationOperationSchema,
    code: z.enum(CREDIT_LOT_INVALIDATION_REFUSAL_CODES),
  }).strict(),
]).superRefine((value, ctx) => {
  if (ctx.issues.length > 0 || value.status !== "applied") return;
  const { before, after } = value;
  if ((before.lifecycle !== "active" && before.lifecycle !== "depleted")
    || after.lifecycle !== "invalidated" || after.designatedStudioId !== null
    || parseCreditDecimal(after.remainingCredits) !== 0n
    || parseCreditDecimal(value.invalidatedCredits) !== parseCreditDecimal(before.remainingCredits)
    || after.userId !== before.userId || after.sourceId !== before.sourceId || after.sourceKind !== before.sourceKind) {
    ctx.addIssue({ code: "custom", message: "Invalid credit lot invalidation relationship" });
  }
});

export const creditLotInvalidationProfileSchema = z.object({
  lotId: z.string().uuid(),
  account: z.object({ id: z.string().uuid(), email: z.string().email() }).strict(),
  source: z.object({ id: z.string().uuid(), kind: z.enum(CREDIT_SOURCE_KINDS), detail: z.string().nullable() }).strict(),
  purchasedCredits: amount,
  snapshot: creditLotInvalidationSnapshotSchema,
  canInvalidate: z.boolean(),
  reason: z.enum(CREDIT_LOT_INVALIDATION_REFUSAL_CODES).nullable(),
}).strict().superRefine((value, ctx) => {
  if (ctx.issues.length > 0) return;
  if (value.account.id !== value.snapshot.userId || value.source.id !== value.snapshot.sourceId
    || value.source.kind !== value.snapshot.sourceKind
    || parseCreditDecimal(value.purchasedCredits) < parseCreditDecimal(value.snapshot.remainingCredits)
    || (value.canInvalidate && (value.reason !== null || (value.snapshot.lifecycle !== "active" && value.snapshot.lifecycle !== "depleted")))
    || (!value.canInvalidate && value.reason === null)) {
    ctx.addIssue({ code: "custom", message: "Invalid credit lot invalidation profile relationship" });
  }
});

export type CreditLotInvalidationSnapshot = z.infer<typeof creditLotInvalidationSnapshotSchema>;
export type CreditLotInvalidationWrite = z.infer<typeof creditLotInvalidationWriteSchema>;
export type CreditLotInvalidationOperation = z.infer<typeof creditLotInvalidationOperationSchema>;
export type CreditLotInvalidationResult = z.infer<typeof creditLotInvalidationResultSchema>;
export type CreditLotInvalidationProfile = z.infer<typeof creditLotInvalidationProfileSchema>;
export type CreditLotInvalidationRefusal = typeof CREDIT_LOT_INVALIDATION_REFUSAL_CODES[number];
