// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { MEMBERSHIP_TIERS, tierLimitsSchema } from "@breatic/shared";
import { backOfficeOperationKeySchema, renewalStopReceiptSchema } from "@core/commerce/contract.js";

const tier = z.enum(MEMBERSHIP_TIERS);
const instant = z.string().datetime({ offset: true });
const count = z.number().int().min(0).max(2147483647);

/**
 * The current IANA zone names accepted by the date input contract.
 * @param value - A zone supplied by the operator.
 * @returns Whether the runtime knows the zone.
 */
function validZone(value: string): boolean {
  if (value !== "UTC" && !/^[A-Za-z]+(?:\/[A-Za-z_-]+){1,2}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

export const enterpriseMembershipLimitsSchema = z.object({
  team_studios: count,
  projects_per_studio: count,
  concurrent_editors: count,
  studio_members: count,
  project_members: count,
  storage_bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  // Optional (inner#1968): a result stored before it existed is re-parsed
  // strictly by findOperation and replayed as stored, so it has no default.
  // A save that leaves it out keeps the value already agreed.
  running_tasks_per_user: z.number().int().min(1).max(30).optional(),
}).strict();

/**
 * Tasks one person may have running at once on an enterprise account without
 * a saved agreement, and what the agreement column defaults to (migration 0128).
 */
export const MISSING_AGREEMENT_RUNNING_TASKS = 10;

/**
 * The one answer to "how many running tasks a person" for a reading: an active
 * agreement's, the 10 of an enterprise account without one, or the effective
 * tier's configured value. Never goes through the throwing enterprise limits lookup.
 * @param reading - One membership reading.
 * @param reading.limits - The limits it resolved, null for an enterprise account without an agreement.
 * @returns Tasks one person may have running at once.
 */
export function runningTasksPerUserOf(reading: { readonly limits: { readonly running_tasks_per_user?: number } | null }): number {
  return reading.limits?.running_tasks_per_user ?? MISSING_AGREEMENT_RUNNING_TASKS;
}

export const enterpriseMembershipWriteSchema = z.object({
  targetTier: z.literal("enterprise"),
  expiresAt: instant.refine((value) => {
    const at = new Date(value);
    return Number.isFinite(at.getTime()) && at.getUTCFullYear() >= 1 && at.getUTCFullYear() <= 9999;
  }, { message: "Expiry must be within UTC years 0001 through 9999" }),
  entryTimezone: z.string().max(64).refine(validZone),
  contractNumber: z.string().trim().min(1).max(128).refine((s) => !s.includes("\u0000")),
  limits: enterpriseMembershipLimitsSchema,
  expectedRevision: z.number().int().positive().max(2147483646).nullable(),
  expectedStoredTier: tier,
}).strict();

export const enterpriseRecordSchema = z.object({
  expiresAt: instant,
  entryTimezone: enterpriseMembershipWriteSchema.shape.entryTimezone,
  contractNumber: enterpriseMembershipWriteSchema.shape.contractNumber,
  limits: enterpriseMembershipLimitsSchema,
  fallbackTier: z.enum(["base", "self_hosted"]),
  revision: z.number().int().positive().max(2147483647),
  createdAt: instant,
  updatedAt: instant,
}).strict();

export const rawMembershipSnapshotSchema = z.object({
  userId: z.string().uuid(),
  storedTier: tier,
  enterprise: enterpriseRecordSchema.nullable(),
}).strict();

const operation = z.object({
  key: backOfficeOperationKeySchema,
  accountId: z.string().uuid(),
  adminId: z.string().min(1).max(255),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  recordedAt: instant,
}).strict();

/** Where stopping a converted account's self-service renewal stands (inner#2537). */
export const RENEWAL_STOP_STATUSES = ["pending", "confirmed", "needs_reconciliation"] as const;

/** Why a renewal stop needs reconciliation: no receipt by the deadline, or the billing service could not confirm. */
export const RENEWAL_STOP_REASONS = ["no_receipt", "billing_failed"] as const;

/**
 * The `renewalStop` the back office reads beside an enterprise conversion's
 * stored result, version 1 (inner#2537 §5.4): the current round, its receipt
 * and how its alert went. `alert` is null until the round opens one.
 */
export const enterpriseRenewalStopSchema = z.object({
  version: z.literal(1),
  status: z.enum(RENEWAL_STOP_STATUSES),
  reason: z.enum(RENEWAL_STOP_REASONS).nullable(),
  attempt: z.number().int().positive(),
  convertedAt: instant,
  deadlineAt: instant,
  receipt: renewalStopReceiptSchema.nullable(),
  alert: z.object({ openedAt: instant, mailedAt: instant.nullable(), lastError: z.string().max(500).nullable() }).strict().nullable(),
  retryable: z.boolean(),
}).strict();

/** The back office's request to open a new renewal-stop round; it carries nothing beyond its key. */
export const enterpriseRenewalStopRetrySchema = z.object({}).strict();

export type EnterpriseRenewalStop = z.infer<typeof enterpriseRenewalStopSchema>;

const appliedResult = z.object({ status: z.literal("applied"), operation, before: rawMembershipSnapshotSchema, after: rawMembershipSnapshotSchema }).strict();
const refusedResult = z.object({ status: z.literal("refused"), operation, code: z.enum(["revision_conflict", "account_not_found"]), before: rawMembershipSnapshotSchema.nullable(), after: rawMembershipSnapshotSchema.nullable() }).strict();

/**
 * Check that a stored result's snapshots belong to its account and agree with its status.
 * @param value - The parsed result.
 * @param ctx - The refinement context the issue is added to.
 */
function checkResultRelationship(value: z.infer<typeof appliedResult> | z.infer<typeof refusedResult>, ctx: z.RefinementCtx): void {
  const identity = [value.before, value.after].every((s) => s === null || s.userId === value.operation.accountId);
  let valid = identity;
  if (value.status === "applied") {
    valid = valid && value.after.storedTier === "enterprise" && value.after.enterprise !== null && value.after.enterprise.revision === (value.before.enterprise?.revision ?? 0) + 1;
  } else if (value.code === "account_not_found") {
    valid = valid && value.before === null && value.after === null;
  } else {
    valid = valid && value.before !== null && JSON.stringify(value.before) === JSON.stringify(value.after);
  }
  if (!valid) ctx.addIssue({ code: "custom", message: "Invalid membership operation relationship" });
}

export const enterpriseMembershipResultSchema = z.discriminatedUnion("status", [appliedResult, refusedResult]).superRefine(checkResultRelationship);

/**
 * `GET /internal/v1/enterprise-membership-operations/:key`: the stored result
 * as it was committed, with the conversion's renewal stop beside it when the
 * save opened one (inner#2537 §5.4).
 */
export const enterpriseMembershipOperationReadSchema = z.discriminatedUnion("status", [
  appliedResult.extend({ renewalStop: enterpriseRenewalStopSchema.optional() }).strict(),
  refusedResult.extend({ renewalStop: enterpriseRenewalStopSchema.optional() }).strict(),
]).superRefine(checkResultRelationship);

export type EnterpriseMembershipOperationRead = z.infer<typeof enterpriseMembershipOperationReadSchema>;

export const enterpriseMembershipReadingSchema = z.object({
  asOf: instant,
  enterpriseState: z.enum(["ordinary", "missing", "active", "expired"]),
  effectiveTier: tier,
  limits: tierLimitsSchema.strict().nullable(),
  storageBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  revision: z.number().int().positive().nullable(),
  expiresAt: instant.nullable(),
  fallbackTier: z.enum(["base", "self_hosted"]).nullable(),
  settlementProtected: z.boolean(),
}).strict().refine(
  (reading) => reading.enterpriseState !== "active" || enterpriseMembershipLimitsSchema.safeParse(reading.limits).success,
  { path: ["limits"], message: "Invalid active enterprise limits" },
);

export const enterpriseMembershipProfileSchema = z.object({
  account: z.object({ id: z.string().uuid(), email: z.string().email() }).strict(),
  snapshot: rawMembershipSnapshotSchema,
  reading: enterpriseMembershipReadingSchema,
}).strict().superRefine((value, ctx) => {
  if (value.account.id !== value.snapshot.userId || value.reading.revision !== (value.snapshot.enterprise?.revision ?? null) || value.reading.expiresAt !== (value.snapshot.enterprise?.expiresAt ?? null) || value.reading.fallbackTier !== (value.snapshot.enterprise?.fallbackTier ?? null)) ctx.addIssue({ code: "custom", message: "Invalid membership profile relationship" });
});

const enterprisePagingFields = {
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
};

export const enterpriseMembershipPageSchema = z.object(enterprisePagingFields).strict().refine(
  (value) => Number.isSafeInteger(value.page * value.pageSize + 1),
  { message: "Unsafe enterprise membership page offset" },
);

export const enterpriseMembershipListSchema = z.object({
  ...enterprisePagingFields,
  accounts: z.array(enterpriseMembershipProfileSchema),
  hasMore: z.boolean(),
}).strict().superRefine((value, ctx) => {
  const validPage = enterpriseMembershipPageSchema.safeParse({ page: value.page, pageSize: value.pageSize }).success;
  const accounts = value.accounts;
  const validAccounts = accounts.length <= value.pageSize
    && (!value.hasMore || accounts.length === value.pageSize)
    && new Set(accounts.map((profile) => profile.account.id)).size === accounts.length
    && accounts.every((profile) => profile.reading.effectiveTier === "enterprise" && profile.reading.asOf === accounts[0]?.reading.asOf);
  if (!validPage || !validAccounts) ctx.addIssue({ code: "custom", message: "Invalid enterprise membership page relationship" });
});

export type EnterpriseMembershipWrite = z.infer<typeof enterpriseMembershipWriteSchema>;
export type EnterpriseRecord = z.infer<typeof enterpriseRecordSchema>;
export type RawMembershipSnapshot = z.infer<typeof rawMembershipSnapshotSchema>;
export type EnterpriseMembershipResult = z.infer<typeof enterpriseMembershipResultSchema>;
export type EnterpriseMembershipProfile = z.infer<typeof enterpriseMembershipProfileSchema>;
export type EnterpriseMembershipList = z.infer<typeof enterpriseMembershipListSchema>;
