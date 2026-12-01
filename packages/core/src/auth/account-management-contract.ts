// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { MEMBERSHIP_TIERS, SUBSCRIPTION_SITUATIONS } from "@breatic/shared";
import { enterpriseMembershipWriteSchema, enterpriseMembershipReadingSchema, enterpriseRecordSchema } from "@core/auth/enterprise-membership-contract.js";

const instant = z.string().datetime({ offset: true });
const revision = z.number().int().min(0).max(2147483647);
const expectedRevision = revision.max(2147483646);
const reason = z.string().trim().min(1).max(500).refine((value) => !value.includes("\u0000"));
const tier = z.enum(MEMBERSHIP_TIERS);
const command = z.enum(["freeze", "restore", "set_ordinary_grant", "revoke_ordinary_grant"]);
const accountEffectsProgressSchema = z.object({ sessions: z.boolean(), tasks: z.boolean(), agent: z.boolean(), connections: z.boolean() }).strict();
export type AccountEffectsProgress = z.infer<typeof accountEffectsProgressSchema>;
export const INITIAL_ACCOUNT_EFFECT_PROGRESS: Readonly<AccountEffectsProgress> = Object.freeze({ sessions: false, tasks: false, agent: false, connections: false });

export const accountManagementWriteSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("freeze"), reason, expectedRevision }).strict(),
  z.object({ command: z.literal("restore"), reason, expectedRevision }).strict(),
  z.object({
    command: z.literal("set_ordinary_grant"), reason,
    expectedRevision: expectedRevision.positive().nullable(),
    expectedStoredTier: tier, tier: z.enum(["pro", "team"]),
    expiresAt: enterpriseMembershipWriteSchema.shape.expiresAt,
    entryTimezone: enterpriseMembershipWriteSchema.shape.entryTimezone,
  }).strict(),
  z.object({ command: z.literal("revoke_ordinary_grant"), reason, expectedRevision: expectedRevision.positive() }).strict(),
]);

export const ordinaryMembershipGrantSchema = z.object({
  tier: z.enum(["pro", "team"]), expiresAt: instant,
  entryTimezone: enterpriseMembershipWriteSchema.shape.entryTimezone,
  revision: revision.positive(), grantedAt: instant,
  revokedAt: instant.nullable(), createdAt: instant, updatedAt: instant,
  lastOperationKey: z.string().regex(/^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
}).strict();

export const accountRestrictionSchema = z.object({
  frozenAt: instant.nullable(), reason: z.string().min(1).max(500).nullable(),
  accessVersion: revision, revision,
}).strict().refine((value) => (value.frozenAt === null) === (value.reason === null), { message: "Incomplete account restriction" });

export const accountManagementSnapshotSchema = z.object({
  userId: z.string().uuid(), storedTier: tier,
  restriction: accountRestrictionSchema,
  ordinaryGrant: ordinaryMembershipGrantSchema.nullable(),
}).strict();

const operation = z.object({
  key: z.string().regex(/^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  accountId: z.string().uuid(), adminId: z.string().min(1).max(255),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/), recordedAt: instant,
}).strict();

export const accountManagementDecisionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("applied"), command, operation, before: accountManagementSnapshotSchema, after: accountManagementSnapshotSchema }).strict(),
  z.object({
    status: z.literal("refused"), command, operation,
    code: z.enum(["revision_conflict", "account_not_found", "account_deleted", "already_frozen", "already_active", "ordinary_grant_unavailable", "grant_expired", "no_active_grant", "version_exhausted"]),
    before: accountManagementSnapshotSchema.nullable(), after: accountManagementSnapshotSchema.nullable(),
  }).strict(),
]).superRefine((value, ctx) => {
  let valid = [value.before, value.after].every((snapshot) => snapshot === null || snapshot.userId === value.operation.accountId);
  if (value.status === "refused") {
    valid &&= value.code === "account_not_found"
      ? value.before === null && value.after === null
      : value.before !== null && JSON.stringify(value.before) === JSON.stringify(value.after);
  } else {
    const { before, after } = value;
    valid &&= before.storedTier === after.storedTier;
    if (value.command === "freeze" || value.command === "restore") {
      valid &&= JSON.stringify(before.ordinaryGrant) === JSON.stringify(after.ordinaryGrant)
        && after.restriction.revision === before.restriction.revision + 1;
      valid &&= value.command === "freeze"
        ? before.restriction.frozenAt === null && after.restriction.frozenAt === value.operation.recordedAt
          && after.restriction.accessVersion === before.restriction.accessVersion + 1
        : before.restriction.frozenAt !== null && after.restriction.frozenAt === null
          && after.restriction.accessVersion === before.restriction.accessVersion;
    } else {
      valid &&= JSON.stringify(before.restriction) === JSON.stringify(after.restriction)
        && after.ordinaryGrant !== null
        && after.ordinaryGrant.revision === (before.ordinaryGrant?.revision ?? 0) + 1
        && after.ordinaryGrant.lastOperationKey === value.operation.key;
      if (value.command === "set_ordinary_grant") {
        valid &&= after.ordinaryGrant?.revokedAt === null;
      } else {
        valid &&= before.ordinaryGrant !== null && before.ordinaryGrant.revokedAt === null
          && after.ordinaryGrant?.revokedAt === value.operation.recordedAt
          && after.ordinaryGrant.tier === before.ordinaryGrant.tier
          && after.ordinaryGrant.expiresAt === before.ordinaryGrant.expiresAt
          && after.ordinaryGrant.entryTimezone === before.ordinaryGrant.entryTimezone
          && after.ordinaryGrant.grantedAt === before.ordinaryGrant.grantedAt;
      }
    }
  }
  if (!valid) ctx.addIssue({ code: "custom", message: "Invalid account decision relationship" });
});

export const accountManagementResultSchema = z.object({
  decision: accountManagementDecisionSchema,
  effects: z.object({ status: z.enum(["pending", "completed", "not_required"]), cutoffVersion: revision.positive().nullable(), progress: accountEffectsProgressSchema.optional() }).strict(),
}).strict().superRefine((value, ctx) => {
  const { decision, effects } = value;
  let valid = decision.status === "refused"
    ? effects.status === "not_required" && effects.cutoffVersion === null
    : decision.command === "freeze"
      ? effects.status !== "not_required" && effects.cutoffVersion === decision.after.restriction.accessVersion
      : effects.status === "completed" && effects.cutoffVersion === null;
  if (effects.progress !== undefined) valid &&= decision.status === "applied" && decision.command === "freeze"
    && (effects.status !== "completed" || Object.values(effects.progress).every(Boolean));
  if (!valid) ctx.addIssue({ code: "custom", message: "Invalid account effects relationship" });
});

export type AccountManagementWrite = z.infer<typeof accountManagementWriteSchema>;
export type OrdinaryMembershipGrant = z.infer<typeof ordinaryMembershipGrantSchema>;
export type AccountRestriction = z.infer<typeof accountRestrictionSchema>;
export type AccountManagementSnapshot = z.infer<typeof accountManagementSnapshotSchema>;
export type AccountManagementDecision = z.infer<typeof accountManagementDecisionSchema>;
export type AccountManagementResult = z.infer<typeof accountManagementResultSchema>;

const paging = { page: z.number().int().positive(), pageSize: z.number().int().positive() };
export const accountManagementHistorySchema = z.object({
  ...paging, operations: z.array(accountManagementResultSchema), hasMore: z.boolean(),
}).strict().refine((value) => value.operations.length <= value.pageSize && (!value.hasMore || value.operations.length === value.pageSize), { message: "Invalid account history page" });

export const accountManagementProfileSchema = z.object({
  account: z.object({ id: z.string().uuid(), email: z.string().email(), deletedAt: instant.nullable() }).strict(),
  snapshot: accountManagementSnapshotSchema,
  reading: enterpriseMembershipReadingSchema,
  enterprise: enterpriseRecordSchema.nullable(),
  subscription: z.object({ situation: z.enum(SUBSCRIPTION_SITUATIONS), tier: tier.nullable(), expiresAt: instant.nullable() }).strict(),
  history: accountManagementHistorySchema,
}).strict().refine((value) => value.account.id === value.snapshot.userId && value.history.operations.every((entry) => entry.decision.operation.accountId === value.account.id), { message: "Invalid account profile identity" });

export type AccountManagementProfile = z.infer<typeof accountManagementProfileSchema>;
export type AccountManagementHistory = z.infer<typeof accountManagementHistorySchema>;

export const ACCOUNT_MANAGEMENT_SORT_COLUMNS = ["created_at", "last_opened_at", "membership_tier"] as const;
export const managedAccountRowSchema = z.object({
  id: z.string().uuid(), email: z.string().email(), membershipTier: tier,
  name: z.string().nullable(), slug: z.string().nullable(), avatarUrl: z.string().nullable(),
  createdAt: instant, lastOpenedAt: instant.nullable(), frozenAt: instant.nullable(),
}).strict();
export const accountManagementListSchema = z.object({
  ...paging, accounts: z.array(managedAccountRowSchema), hasMore: z.boolean(), asOf: instant,
}).strict().refine((value) => value.accounts.length <= value.pageSize
  && (!value.hasMore || value.accounts.length === value.pageSize)
  && new Set(value.accounts.map((account) => account.id)).size === value.accounts.length,
{ message: "Invalid account management page" });

export type ManagedAccountRow = z.infer<typeof managedAccountRowSchema>;
export type AccountManagementList = z.infer<typeof accountManagementListSchema>;
/** Matching, paging and ordering applied to complete authoritative account facts. */
export interface AccountManagementListQuery {
  page: number;
  pageSize: number;
  email?: string;
  sort?: (typeof ACCOUNT_MANAGEMENT_SORT_COLUMNS)[number];
  dir?: "asc" | "desc";
}

/** Tables read by the endpoint itself and its synchronous cleanup orchestration. */
export const ACCOUNT_MANAGEMENT_READ_TABLES = {
  profile: ["users", "ordinary_membership_grants", "enterprise_memberships", "subscriptions", "account_management_operations"],
  list: ["users", "ordinary_membership_grants", "enterprise_memberships", "subscriptions", "studios", "project_last_opened"],
  history: ["account_management_operations"],
  operation: ["account_management_operations"],
  save: ["users", "ordinary_membership_grants", "enterprise_memberships", "subscriptions", "account_management_operations",
    "conversations", "tasks", "credit_holds", "node_tasks", "task_upstream_steps", "presentation_pins", "presentation_pin_objects", "storage_reclaim_queue", "upload_grants", "timeline_executions"],
} as const;
