// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Drizzle ORM schema definitions for all database tables.
 *
 * Migrated from Python SQLAlchemy ORM models. All tables use UUID
 * primary keys and timestamp with timezone columns.
 */

import { desc, sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  doublePrecision,
  numeric,
  integer,
  bigint,
  smallint,
  timestamp,
  json,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
  check,
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";
// A self-referencing FK needs its column type spelled out, since the table is
// still being defined at the point the reference is written.
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type {
  AccountActivityKind,
  Attribution,
  ConsentRecord,
  MessagePart,
  RequestFailedReason,
} from "@breatic/shared";
import type { AdsConversionJob } from "@core/ads/ads-types.js";
import type { CreditGrantResult, CreditGrantWrite } from "@core/credit/credit-grant-contract.js";
import type { CreditLotInvalidationResult, CreditLotInvalidationWrite } from "@core/credit/credit-lot-invalidation-contract.js";
import type { EnterpriseCreditPurchaseResult, EnterpriseCreditPurchaseWrite } from "@core/credit/enterprise-credit-purchase-contract.js";
import type { EnterpriseMembershipResult, EnterpriseMembershipWrite } from "@core/auth/enterprise-membership-contract.js";
import type { RenewalStopReceipt } from "@core/commerce/contract.js";
import type { AccountManagementWrite, AccountManagementDecision, AccountEffectsProgress } from "@core/auth/account-management-contract.js";
import type { ReclaimScope, ReclaimDecision, ReclaimControlDecision, ReclaimItemResult, ReclaimRun } from "@core/maintenance/types.js";
import { PROJECT_NAME_MAX_CHARS } from "@breatic/shared";

// ── Helpers ──────────────────────────────────────────────────────────

/** Reusable timestamp columns (created_at + updated_at). */
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
};

// ── 1. Users ─────────────────────────────────────────────────────────

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Stored trimmed and lower-cased, so `users_email_idx` makes one mailbox
    // one account. The CHECK `users_email_normalized` holding it to that form
    // is in migration 0086 (hand-written CHECKs live only in their migration);
    // an integration case writes an unnormalized address and expects it
    // refused.
    email: varchar("email", { length: 255 }).notNull(),
    // No business-identity columns here — a user's display name, URL handle,
    // and avatar all live on their personal studio (studios.name /
    // studios.slug / studios.avatar_url). `users` is the pure auth/account
    // table (email registration rewrite 2026-06-06; avatar moved 2026-07-22,
    // #1808).
    hashedPassword: varchar("hashed_password", { length: 255 }),
    emailVerified: boolean("email_verified").default(false).notNull(),
    googleId: varchar("google_id", { length: 255 }),
    // The terms this account agreed to when it was created (0089, #302): the
    // version from `config/legal.yaml` and the moment of creation. Accounts
    // made before the columns existed hold null.
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    termsVersion: varchar("terms_version", { length: 32 }),
    // Membership tier (0052). One of the five in `MEMBERSHIP_TIERS`, and a
    // CHECK constraint in the database lists exactly those five — added by
    // hand in migration 0053, when the column gained a writer. It is not
    // declared here: this repo hand-writes its migrations, so a drizzle
    // `check()` beside the column would be a second copy that no tool
    // compares against the first. What keeps the two in step is the
    // integration case that stores every tier in `MEMBERSHIP_TIERS` and fails
    // on one the migration does not allow.
    //
    // Configured ceilings live in `config/membership.yaml`. Enterprise
    // ceilings, validity and agreement identity live in enterprise_memberships.
    // A tier added to the enum without a migration widening the constraint
    // would be storable in TypeScript and rejected by the database.
    //
    // It sits on the account because the tier follows the person. Which tier
    // governs a studio's ceilings is a separate question with a settled
    // answer — the tier of that studio's current admin — so transferring a
    // studio moves it onto the new admin's tier without touching this column.
    //
    // Enterprise validity is read alongside this raw tier. Ordinary paid
    // validity is interpreted from subscription facts.
    //
    // Credits live in `credit_lots`, one row per funding source.
    membershipTier: varchar("membership_tier", { length: 16 })
      .default("base")
      .notNull(),
    frozenAt: timestamp("frozen_at", { withTimezone: true }),
    freezeReason: text("freeze_reason"),
    accessVersion: integer("access_version").default(0).notNull(),
    accountRevision: integer("account_revision").default(0).notNull(),
    // The Agent model this account last picked (0114, #1363). Only a new
    // conversation reads it, as its starting model; each conversation keeps
    // its own pick in `conversations.agent_model`. Null until the first pick.
    agentModel: varchar("agent_model", { length: 100 }),
    // Recovery code (GitHub backup-codes pattern, PR-a 2026-05-26):
    // bcrypt-hashed single-use code shown once at registration so users
    // can reset their password without an SMTP backend (self-host
    // friendly). After successful consumption, used_at is set and a
    // fresh code is generated + re-shown.
    recoveryCodeHash: text("recovery_code_hash"),
    recoveryCodeUsedAt: timestamp("recovery_code_used_at", { withTimezone: true }),
    // The Stripe customer this account paid through before billing moved to
    // the billing service (0055, #106; inner#1993). The billing service keeps
    // customers in its own database now; nothing here reads or writes this
    // column, which a later migration drops with the moved billing tables.
    stripeCustomerId: varchar("stripe_customer_id", { length: 255 }),
    // The account's language (0084, #286): every email to this account is
    // rendered in it. Written at sign-up from the language the request was
    // negotiated in, and changed only when the user switches the interface
    // language.
    locale: varchar("locale", { length: 10 }).default("en").notNull(),
    // The consent a signed-in browser last reported (0097, inner#1442 §4.4.6),
    // read by events no browser is behind.
    consentSeen: jsonb("consent_seen").$type<ConsentRecord>(),
    // First-touch and last-touch campaign source, written at sign-up from
    // what the browser kept after consent (0097, inner#1442).
    attribution: jsonb("attribution").$type<Attribution>(),
    // The influencer whose site this account signed up on (0142, inner#2157),
    // `official` for the official site. Written once at sign-up and never
    // changed; revenue share is settled by it.
    influencerCode: varchar("influencer_code", { length: 32 })
      .default("official")
      .notNull()
      .references(() => influencers.code, { onDelete: "restrict" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("users_email_idx").on(table.email),
    uniqueIndex("users_google_id_idx").on(table.googleId),
    index("users_influencer_code_idx").on(table.influencerCode),
  ],
);

// ── 1a. Influencers ──────────────────────────────────────────────────

/**
 * One influencer code per row (0142, inner#2157): the site it owns
 * (`<label>.partner.<COOKIE_DOMAIN>`, lower case; null for `official`) and
 * whether it is disabled. The code and host CHECKs live in the migration.
 *
 * Never deleted: every account points at a code with a RESTRICT foreign key,
 * and disabling is `disabled_at`.
 */
export const influencers = pgTable(
  "influencers",
  {
    code: varchar("code", { length: 32 }).primaryKey(),
    host: varchar("host", { length: 253 }),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [uniqueIndex("influencers_host_idx").on(table.host)],
);

/** Every decision of the influencer internal endpoints, kept under its key (0142). */
export const influencerOperations = pgTable("influencer_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  requestedBy: varchar("requested_by", { length: 255 }).notNull(),
  requestBody: jsonb("request_body").$type<Record<string, unknown>>().notNull(),
  result: jsonb("result").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── 1b. Membership Tier Changes ──────────────────────────────────────

/**
 * Every move of an account from one membership tier to another (0053).
 *
 * The column on `users` answers "what is this account on"; this table answers
 * "how did it get there", which the column cannot. A tier is what somebody
 * paid for, so months later "why am I on base" and "when did my team plan
 * start" have to be answerable from stored fact rather than from a Stripe
 * dashboard that may have been reconciled since.
 *
 * Same shape as `credit_ledger` and for the same reason: the current
 * value is a scalar somewhere else, and every change to it is appended here.
 *
 * Append-only, so `created_at` alone rather than the `timestamps` pair — a row
 * is written once and never edited. Nothing has to be declared for that:
 * `schema-timestamps` requires `created_at` and `deleted_at`, never
 * `updated_at`. The missing `deleted_at` does need declaring, and its reason
 * sits in that rule's allowlist: deleting a row would leave a history that no
 * longer adds up to the value on the account.
 *
 * `reference_id` holds whatever the trigger was identified by upstream: the
 * Stripe event id, or the checkout, recheck, reconcile or user action the
 * billing service read the subscription for (`checkout:<sessionId>`,
 * `action:cancel:<subId>`, …). It is deliberately
 * NOT what makes a redelivered webhook safe: comparing tiers converges on the
 * last call and cannot tell a replay from a new event, so subscription facts
 * are keyed on their delivery id through `commerce_requests`, the way
 * `creditLotService.chargeOnce` keys a charge.
 */
export const membershipTierChanges = pgTable(
  "membership_tier_changes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // Both carry a tier name, and both have the same CHECK constraint the
    // account column does — in migration 0053, not declared here; see the
    // note on `users.membershipTier`.
    fromTier: varchar("from_tier", { length: 16 }).notNull(),
    toTier: varchar("to_tier", { length: 16 }).notNull(),
    // What caused the move: `subscription_activated`, `subscription_ended`,
    // `registration`, or `manual`. Registration is represented by the first
    // row's from_tier; manual membership changes append through the same writer.
    reason: varchar("reason", { length: 32 }).notNull(),
    referenceId: varchar("reference_id", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("membership_tier_changes_user_id_idx").on(table.userId)],
);

// ── 2. Studios ───────────────────────────────────────────────────────
//
// V1 = personal Studio: every user has exactly one studio row, written
// at registration. The table exists in V1 only as a foreign-key target
// for `projects.studio_id`; it is otherwise an empty record. Asset
// management (`studio_assets`, `asset_models`) is deferred to V2.

export const studios = pgTable(
  "studios",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // The studio's URL handle. Globally unique across personal + team
    // (they share the /studio/{slug} namespace). For a personal studio the
    // slug is chosen at registration (2nd onboarding step); for a team
    // studio it is entered at creation. Slug-format validation is
    // application-level.
    slug: varchar("slug", { length: 40 }).notNull(),
    // 'personal' (one per user, auto-created at registration) | 'team'.
    type: varchar("type", { length: 16 }).notNull(),
    // Display name (editable). Initially equals the slug; for a personal
    // studio this is the user's display name (edited via studio settings).
    name: varchar("name", { length: 255 }).notNull(),
    // Avatar URL (nullable). For a personal studio this is the user's avatar;
    // for a team studio, the team logo. Moved off `users` 2026-07-22 (#1808),
    // same pointer model as `name`. Set via UI upload (#1809); Google OAuth
    // never imports it.
    avatarUrl: text("avatar_url"),
    // Storage key of the avatar upload this studio waits for (0140, inner#2072):
    // its registration points `avatar_url` at it only while this still names it.
    avatarPendingKey: text("avatar_pending_key"),
    // Self-description shown on the studio's front door (nullable = unset).
    // The API stores NULL for a cleared bio, so "no bio" has one representation.
    bio: varchar("bio", { length: 500 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    // Global-unique slug — personal + team studios share the /studio/{slug}
    // URL namespace. Partial unique lets a soft-deleted slug be reused.
    uniqueIndex("studios_slug_idx")
      .on(table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    // One personal studio per user (renamed from studios_owner_user_id_idx,
    // now scoped to type='personal' so a user may also own team studios).
    uniqueIndex("studios_owner_personal_idx")
      .on(table.createdByUserId)
      .where(sql`${table.type} = 'personal' AND ${table.deletedAt} IS NULL`),
  ],
);

// ── 3. Projects ──────────────────────────────────────────────────────
//
// v10 schema: project belongs to a studio (the studio that pays for /
// houses it). Owner / role information lives in `project_members`,
// not on the project row. `created_by_user_id` is an immutable audit
// field - used for "creator" UI labels, never for permission decisions.
//
// `canvas_data` (legacy JSONB snapshot) was dropped: live canvas state
// lives in Yjs documents (`project-{id}/canvas-{spaceId}`) and the
// `yjs_documents` table.

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: varchar("name", { length: PROJECT_NAME_MAX_CHARS }).notNull(),
    description: text("description"),
    thumbnailUrl: text("thumbnail_url"),
    // Storage key of the cover upload this project waits for (0140, inner#2072):
    // its registration points `thumbnail_url` at it only while this still names it.
    coverPendingKey: text("cover_pending_key"),
    // URL slug for /project/{slug}-{uuid}. Format-validated app-side, NOT
    // unique (same-name projects disambiguate by uuid; URL design §5.7).
    slug: varchar("slug", { length: 120 }).notNull(),
    // Initial Space type seeded on first open. Stored as a varchar;
    // accepted Space types are validated by the shared schema.
    initialSpaceType: varchar("initial_space_type", { length: 16 })
      .default("canvas")
      .notNull(),
    // The first Space's name in its creator's interface language (0163,
    // inner#2384); null on a Project made before it, named by its type.
    initialSpaceName: varchar("initial_space_name", { length: 80 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Archive (0090, #1222): an archived project is read-only for every
    // member until its studio's admin restores it. The two move together —
    // the CHECK `projects_archived_pair` saying so is hand-written in 0090.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByUserId: uuid("archived_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    // Copy status (0138, inner#1706): the duplicate request writes the source, collab writes the completion once the
    // documents are copied. A source with no completion means the copy is still being copied and does not open.
    duplicatedFromId: uuid("duplicated_from_id").references((): AnyPgColumn => projects.id, { onDelete: "restrict" }),
    duplicateCompletedAt: timestamp("duplicate_completed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [index("projects_studio_id_idx").on(table.studioId, table.deletedAt)],
);

// ── 4. Project Members ───────────────────────────────────────────────
//
// Four roles: `owner` (unique per project, partial unique index) /
// `editor` / `commenter` / `viewer`. The owner row is written in the same transaction as
// the project insert - `addedBy` is null for that row (creator has no
// inviter). `transfer-owner` is intentionally not implemented in V1
// (v10 spec §7.2.5) - the partial unique index would have to be dance-
// stepped through; deferring saves complexity for the team-Studio phase.

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: varchar("role", { length: 16 }).notNull(),
    /** Null for the creator's row; set to inviter's id for invited members. */
    addedBy: uuid("added_by").references(() => users.id, {
      onDelete: "restrict",
    }),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index("project_members_user_id_idx").on(table.userId),
    index("project_members_project_id_idx").on(
      table.projectId,
      table.deletedAt,
    ),
    // Drizzle does not (as of 0.30) emit partial unique indexes via the
    // table builder; see migrations/<NNNN>_studios_and_project_members.sql
    // for the `project_members_one_owner_per_project` partial unique
    // index that backs the "one active owner per project" invariant.
  ],
);

// ── 4c. Project Last Opened ──────────────────────────────────────────
//
// Per-user "when did I last open this project" tracker, backing the
// cross-studio "Recent" landing feed (`GET /studios/recent`). One row per
// (user, project): opening a project again UPSERTs `last_opened_at = now()`
// in place (composite PK), so re-opening floats the project to the top of the
// viewer's own recent list. Ordering is per-user — another user's opens never
// touch this user's rows (spec §2.1, 2026-06-05).
//
// A project-specific table (not a generic polymorphic "recently viewed"),
// so both FKs are real `onDelete: restrict` references and integrity holds.
// No `deleted_at`: it carries no soft-delete semantics — a row for a deleted
// or now-inaccessible project is simply filtered out by the recent query's
// JOIN (`projects.deleted_at IS NULL`) + access predicate, so a leftover row
// is harmless. `created_at` (first-open time) is kept per the "every table has
// created_at" rule; there is no `updated_at` (the mutable timestamp IS
// `last_opened_at`). Recent-landing design §3.

export const projectLastOpened = pgTable(
  "project_last_opened",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    /** The viewer's most-recent open time (UPSERTed to now() on each open). */
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.projectId] }),
    // Hot index for the recent feed: a user's opens, newest first.
    index("project_last_opened_user_idx").on(
      table.userId,
      table.lastOpenedAt,
    ),
  ],
);

// ── 4d. Project Edits ────────────────────────────────────────────────
//
// When a project's content was last changed, backing the studio list's
// "last edited" sort. Canvas and document content lives in the separate yjs
// database, so it can never be joined from here; collab writes this row after
// a Space document's store that holds an edit lands (a format upgrade on load
// and a late media read are none) and after a Space is created, renamed,
// locked, deleted or restored, and the server writes it with a rename,
// description or cover change. One row per project, moved forward in place.
//
// No `deleted_at`, for the same reason as `project_last_opened`: a row for a
// deleted project is filtered out by the list's join, so a leftover row is
// harmless. `created_at` is the first recorded edit; the mutable timestamp is
// `last_edited_at`, so there is no `updated_at`.

export const projectEdits = pgTable("project_edits", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "restrict" }),
  lastEditedAt: timestamp("last_edited_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ── 4b. Studio Members ───────────────────────────────────────────────
//
// Studio-level membership + role (Admin / Member). The admin role lives
// HERE (not on the studios row) so a team studio can have members beyond
// its creator. One active admin per studio is enforced by a partial
// unique index in the migration. `addedBy` is null for the creator's own
// admin row (no inviter). All FKs are `onDelete: restrict` — the project
// is soft-delete only (rows never physically vanish, so a reference can
// never dangle; hard delete goes through a dedicated GDPR flow). See
// packages/core/AGENTS.md#soft-delete-only.

export const studioMembers = pgTable(
  "studio_members",
  {
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: varchar("role", { length: 16 }).notNull(),
    /** Null for the creator's admin row (no inviter); inviter's id otherwise. */
    addedBy: uuid("added_by").references(() => users.id, {
      onDelete: "restrict",
    }),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.studioId, table.userId] }),
    index("studio_members_user_id_idx").on(table.userId),
    index("studio_members_studio_id_idx").on(table.studioId, table.deletedAt),
    // One active admin per studio is enforced by a partial unique index
    // (`studio_members_one_admin_per_studio`) in the migration — Drizzle's
    // table builder does not emit partial unique indexes.
  ],
);

// ── 5. Conversations ─────────────────────────────────────────────────

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // Null while the conversation has no name of its own. What the user
    // sees in that case is decided where their language is known, which is
    // not here.
    title: varchar("title", { length: 200 }),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    lastConsolidatedTurn: integer("last_consolidated_turn").default(0).notNull(),
    // The Agent model this conversation is answered by (0114, #1363). Null
    // for a conversation from before the picker until its next message.
    agentModel: varchar("agent_model", { length: 100 }),
    // The conversation as an Agent on the icon rail (0157, inner#2250). The
    // CHECKs on the role and the colour live in the migration, as elsewhere.
    avatarEmoji: varchar("avatar_emoji", { length: 16 }),
    // An uploaded picture, which wins over the emoji.
    avatarAssetId: uuid("avatar_asset_id").references(() => studioAssets.id, { onDelete: "restrict" }),
    // The storage key of an upload on its way; its registration lands only
    // while this still matches, as `studios.avatar_pending_key` does.
    avatarPendingKey: text("avatar_pending_key"),
    // The role template this Agent's role was copied from (one of
    // `AGENT_ROLE_TEMPLATE_KEYS`; a label only), and the role text it holds,
    // which the user may rewrite or empty. No defaults: every insert names both.
    rolePreset: varchar("role_preset", { length: 32 }).notNull(),
    rolePrompt: text("role_prompt").notNull(),
    // The default avatar's palette hue, picked at creation to differ from the
    // Agent below it and kept, like a picture.
    avatarColor: varchar("avatar_color", { length: 16 }).default("red").notNull(),
    // The user's own order within a project, smallest on top.
    sortOrder: integer("sort_order").default(0).notNull(),
    // The newest turn the user has seen; a newer answered turn is a new result.
    readTurnIndex: integer("read_turn_index").default(0).notNull(),
    // Where the Agent runs (0169, inner#2487): "online", or "local" on one of
    // the user's computers, which a local one always names. The CHECKs live
    // in the migration.
    runsOn: varchar("runs_on", { length: 16 }).default("online").notNull(),
    computerId: uuid("computer_id"),
    computerName: varchar("computer_name", { length: 255 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("conversations_user_id_idx").on(table.userId),
    index("conversations_project_id_idx").on(table.projectId),
    index("conversations_user_project_sort_idx")
      .on(table.userId, table.projectId, table.sortOrder)
      .where(sql`${table.deletedAt} IS NULL`),
    index("conversations_user_computer_idx")
      .on(table.userId, table.computerId)
      .where(sql`${table.computerId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
  ],
);

/**
 * One row per message. Replaces the `conversations.messages` JSONB array,
 * where every append rewrote and re-compressed the whole document and took a
 * lock on the conversation row — cost that grows with the square of the
 * conversation length.
 *
 * `parts` holds the pieces of a single message (prose, reasoning, tool calls),
 * which is the granularity Postgres asks for: a JSON document should be an
 * atomic datum, and a message is exactly that — a conversation is not.
 */
export const conversationMessages = pgTable(
  "conversation_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "restrict" }),
    /**
     * Denormalised owner, so cross-tenant reads and audits do not have to
     * join back through `conversations` on every query.
     */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: varchar("role", { length: 16 }).notNull(),
    /** Increments on each user message; half of the billing idempotency key. */
    turnIndex: integer("turn_index").notNull(),
    /** Position within its turn. */
    seq: integer("seq").notNull(),
    parts: jsonb("parts").$type<MessagePart[]>().default([]).notNull(),
    /**
     * The message as it was sent to the model, replayed as it is on later
     * turns so the provider's cached prefix still matches. `json`, because
     * `jsonb` reorders object keys. Null on rows written before it existed;
     * the server validates what it reads back.
     */
    forModel: json("for_model"),
    closedProducerOriginKey: varchar("closed_producer_origin_key", { length: 255 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("conversation_messages_turn_seq_key").on(
      table.conversationId,
      table.turnIndex,
      table.seq,
    ),
  ],
);

// ── Long media operations ────────────────────────────────────────────

export const mediaUnderstandingOperations = pgTable(
  "media_understanding_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
    originKind: varchar("origin_kind", { length: 24 }).notNull(),
    originKey: varchar("origin_key", { length: 255 }).notNull(),
    requestDigest: varchar("request_digest", { length: 128 }).notNull(),
    sources: jsonb("sources").$type<Record<string, unknown>[]>().notNull(),
    question: text("question").notNull(),
    mode: varchar("mode", { length: 32 }).notNull(),
    locale: varchar("locale", { length: 16 }).notNull(),
    model: varchar("model", { length: 100 }).notNull(),
    promptVersion: varchar("prompt_version", { length: 64 }).notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    status: varchar("status", { length: 16 }).default("queued").notNull(),
    recoveryGroupId: uuid("recovery_group_id").notNull(),
    logicalRequestId: uuid("logical_request_id").notNull(),
    logicalRootOperationId: uuid("logical_root_operation_id").references((): AnyPgColumn => mediaUnderstandingOperations.id, { onDelete: "restrict" }),
    userActionId: uuid("user_action_id").notNull(),
    requestInputRevision: integer("request_input_revision").default(1).notNull(),
    revision: integer("revision").default(1).notNull(),
    rootDeadlineAt: timestamp("root_deadline_at", { withTimezone: true }).notNull(),
    newIntentReceipt: jsonb("new_intent_receipt").$type<Record<string, unknown>>(),
    deliveryBindings: jsonb("delivery_bindings").$type<Record<string, unknown>[]>().default([]).notNull(),
    leaseEpoch: bigint("lease_epoch", { mode: "number" }).default(0).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    cancelAppliedAt: timestamp("cancel_applied_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("media_understanding_operations_actor_action_key").on(table.actorUserId, table.userActionId, table.logicalRequestId),
    index("media_understanding_operations_recovery_group_idx").on(table.recoveryGroupId, table.createdAt),
  ],
);

export const mediaUnderstandingSteps = pgTable(
  "media_understanding_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    operationId: uuid("operation_id").notNull().references(() => mediaUnderstandingOperations.id, { onDelete: "restrict" }),
    stepKey: varchar("step_key", { length: 255 }).notNull(),
    kind: varchar("kind", { length: 24 }).notNull(),
    subtype: varchar("subtype", { length: 32 }),
    sourceIndex: integer("source_index"),
    mediaInputId: varchar("media_input_id", { length: 255 }),
    mediaInputDescriptor: jsonb("media_input_descriptor").$type<Record<string, unknown>>(),
    segmentIndex: integer("segment_index"),
    planVersion: integer("plan_version"),
    inputDigest: varchar("input_digest", { length: 128 }).notNull(),
    contextDependencies: jsonb("context_dependencies").$type<Record<string, unknown>[]>().default([]).notNull(),
    status: varchar("status", { length: 24 }).default("pending").notNull(),
    activeAttemptId: uuid("active_attempt_id"),
    acceptedAttemptId: uuid("accepted_attempt_id"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    jobId: varchar("job_id", { length: 255 }),
    manifestRevision: integer("manifest_revision"),
    parentManifestRevision: integer("parent_manifest_revision"),
    manifestDigest: varchar("manifest_digest", { length: 128 }),
    parentManifestDigest: varchar("parent_manifest_digest", { length: 128 }),
    requiredMediaInputs: jsonb("required_media_inputs").$type<Record<string, unknown>[]>(),
    requiredMediaInputsDigest: varchar("required_media_inputs_digest", { length: 128 }),
    selectedLeaves: jsonb("selected_leaves").$type<Record<string, unknown>[]>(),
    sealedSnapshot: jsonb("sealed_snapshot").$type<Record<string, unknown>>(),
    candidateId: varchar("candidate_id", { length: 255 }),
    targetSegmentId: varchar("target_segment_id", { length: 255 }),
    canonicalCheckpoint: jsonb("canonical_checkpoint").$type<Record<string, unknown>>(),
    controlMutationId: uuid("control_mutation_id"),
    controlMutationDigest: varchar("control_mutation_digest", { length: 128 }),
    controlExpectedVersion: integer("control_expected_version"),
    controlReceipt: jsonb("control_receipt").$type<Record<string, unknown>>(),
    controlEffectState: varchar("control_effect_state", { length: 16 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("media_understanding_steps_operation_step_key").on(table.operationId, table.stepKey),
    uniqueIndex("media_understanding_steps_candidate_key").on(table.operationId, table.sourceIndex, table.candidateId),
    index("media_understanding_steps_operation_status_idx").on(table.operationId, table.status, table.sourceIndex, table.segmentIndex),
  ],
);

export const mediaUnderstandingAttempts = pgTable(
  "media_understanding_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    operationId: uuid("operation_id").notNull().references(() => mediaUnderstandingOperations.id, { onDelete: "restrict" }),
    stepId: uuid("step_id").notNull().references(() => mediaUnderstandingSteps.id, { onDelete: "restrict" }),
    attemptNo: integer("attempt_no").notNull(),
    inputDigest: varchar("input_digest", { length: 128 }).notNull(),
    epoch: bigint("epoch", { mode: "number" }).notNull(),
    requestState: varchar("request_state", { length: 24 }).notNull(),
    provider: varchar("provider", { length: 50 }),
    generationId: varchar("generation_id", { length: 255 }),
    response: jsonb("response").$type<Record<string, unknown>>(),
    finishReason: varchar("finish_reason", { length: 40 }),
    costState: varchar("cost_state", { length: 24 }).default("unknown").notNull(),
    priceSnapshot: jsonb("price_snapshot").$type<Record<string, unknown>>(),
    costUsd: numeric("cost_usd", { precision: 28, scale: 12 }),
    credits: numeric("credits", { precision: 20, scale: 6 }),
    usageRecordId: uuid("usage_record_id"),
    modelPermitState: varchar("model_permit_state", { length: 16 }).default("waiting").notNull(),
    modelPermitExpiresAt: timestamp("model_permit_expires_at", { withTimezone: true }),
    sendAuthorityEpoch: bigint("send_authority_epoch", { mode: "number" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    supersededByAttemptId: uuid("superseded_by_attempt_id"),
    localAbortRequested: boolean("local_abort_requested").default(false).notNull(),
    approvalRequestId: uuid("approval_request_id"),
    approvalActorUserId: uuid("approval_actor_user_id").references(() => users.id, { onDelete: "restrict" }),
    approvalWarningVersion: varchar("approval_warning_version", { length: 64 }),
    approvedUnknownDigest: varchar("approved_unknown_digest", { length: 128 }),
    approvedInputRevision: integer("approved_input_revision"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("media_understanding_attempts_step_number_key").on(table.stepId, table.attemptNo),
    uniqueIndex("media_understanding_attempts_usage_record_key").on(table.usageRecordId),
    uniqueIndex("media_understanding_attempts_generation_key").on(table.provider, table.generationId),
  ],
);

export const usageSettlementEnvelopes = pgTable(
  "usage_settlement_envelopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    originKind: varchar("origin_kind", { length: 24 }).notNull(),
    originKey: varchar("origin_key", { length: 255 }).notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
    producerClosedAt: timestamp("producer_closed_at", { withTimezone: true }),
    settlementMode: varchar("settlement_mode", { length: 16 }).default("durable").notNull(),
    canvasExecutionTerminalAt: timestamp("canvas_execution_terminal_at", { withTimezone: true }),
    terminalOperationRevision: integer("terminal_operation_revision"),
    holdReleaseReceiptId: uuid("hold_release_receipt_id"),
    exactCumulativeUsd: numeric("exact_cumulative_usd", { precision: 28, scale: 12 }).default("0").notNull(),
    roundedCumulativeCredits: numeric("rounded_cumulative_credits", { precision: 20, scale: 6 }).default("0").notNull(),
    settledExactUsd: numeric("settled_exact_usd", { precision: 28, scale: 12 }).default("0").notNull(),
    settledRoundedCredits: numeric("settled_rounded_credits", { precision: 20, scale: 6 }).default("0").notNull(),
    revision: integer("revision").default(0).notNull(),
    settlementPending: boolean("settlement_pending").default(false).notNull(),
    settlementDueAt: timestamp("settlement_due_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("usage_settlement_envelopes_actor_origin_key").on(table.actorUserId, table.originKind, table.originKey),
    index("usage_settlement_envelopes_pending_idx").on(table.settlementDueAt, table.createdAt),
  ],
);

export const creditSettlementReceipts = pgTable(
  "credit_settlement_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    envelopeId: uuid("envelope_id").notNull().references(() => usageSettlementEnvelopes.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    revision: integer("revision").notNull(),
    refKey: varchar("ref_key", { length: 255 }).notNull(),
    exactCumulativeUsd: numeric("exact_cumulative_usd", { precision: 28, scale: 12 }).notNull(),
    roundedCumulativeCredits: numeric("rounded_cumulative_credits", { precision: 20, scale: 6 }).notNull(),
    exactDeltaUsd: numeric("exact_delta_usd", { precision: 28, scale: 12 }).notNull(),
    creditDelta: numeric("credit_delta", { precision: 20, scale: 6 }).notNull(),
    outcome: jsonb("outcome").$type<Record<string, unknown>>().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("credit_settlement_receipts_envelope_revision_key").on(table.envelopeId, table.revision),
    uniqueIndex("credit_settlement_receipts_actor_ref_key").on(table.actorUserId, table.refKey),
    index("credit_settlement_receipts_envelope_created_idx").on(table.envelopeId, table.createdAt),
  ],
);

// ── 6. Tasks ─────────────────────────────────────────────────────────

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    admittedAccessVersion: integer("admitted_access_version").default(0).notNull(),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    /**
     * Space within the project that the task targets. v10 multi-doc:
     * worker writes results back into `project-{projectId}/canvas-{spaceId}`,
     * so the worker MUST know which Space's doc to open.
     *
     * No FK - Spaces live in the Yjs `meta` doc (not in PG), so there
     * is no FK target. Stored as plain UUID for round-tripping through
     * the BullMQ payload + worker handler. v10 spec impl §1.2.1.
     */
    spaceId: uuid("space_id").notNull(),
    taskType: varchar("task_type", { length: 50 }).notNull(),
    /**
     * Execution mode (spec §10.13 + §10.15).
     *
     * - `append`: produces a new sibling node. No lock - the new nodeId
     *   is freshly generated, no contention possible.
     * - `overwrite`: replaces an existing node's data. Server SETNX-locks
     *   the target node; concurrent overwrites get 409 ConflictLocked.
     *
     * Required (no default) - every task creator must declare intent
     * explicitly. Mini-tools and AIGC direct flows pass `'append'`.
     */
    mode: varchar("mode", { length: 16 }).notNull(),
    model: varchar("model", { length: 100 }),
    status: varchar("status", { length: 20 }).default("pending").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().default({}),
    result: jsonb("result").$type<Record<string, unknown>>(),
    errorMessage: text("error_message"),
    arqJobId: varchar("arq_job_id", { length: 255 }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    creditsUsed: doublePrecision("credits_used").default(0).notNull(),
    durationMs: integer("duration_ms"),
    source: varchar("source", { length: 20 }).default("canvas").notNull(),
    /**
     * URL returned by the AIGC provider, before persistence to permanent
     * storage. Set as the "point of no return" - once this column is not
     * null, the Worker must NOT re-invoke the provider (business policy:
     * only one successful provider call per task).
     */
    providerResultUrl: text("provider_result_url"),
    /**
     * Vendor task id for async (submit → ask) generation. Persisted right
     * after submit; every later pickup of the job asks about this id instead
     * of re-submitting (prevents duplicate vendor generation, #1628).
     */
    providerTaskId: text("provider_task_id"),
    /**
     * provider's ticket for this task's media run (inner#1743): opaque to us,
     * stored before every paid request and handed back on every pickup.
     * Never read by anything but the worker's dispatch, and never sent to a
     * browser.
     */
    providerTicket: jsonb("provider_ticket").$type<Record<string, unknown>>(),
    /** The stored ticket's version: a ticket is written only over an older one. */
    providerTicketVersion: integer("provider_ticket_version"),
    /** Set while a send of the stored ticket is in flight; a pickup that finds it set recovers instead of sending. */
    providerSendingAt: timestamp("provider_sending_at", { withTimezone: true }),
    /**
     * Set by the CAS that completes the task once its file is persisted.
     * Only the attempt that sets it records the task's charge request
     * (`credit_charge_requests`), in the same transaction, so BullMQ retries,
     * stalled-job redelivery or a duplicate worker cannot record a second.
     */
    billedAt: timestamp("billed_at", { withTimezone: true }),
    /**
     * What the run consumed, for audit and reconciliation.
     *
     * The whole bill, whether or not the studio's lots covered it: the ledger
     * rows sharing this task's reference id add up to exactly this, with the
     * uncovered part written as debt.
     */
    billedCredits: doublePrecision("billed_credits"),
    /**
     * The `account_provider_keys` row the task's media runs on, fixed when the
     * task is accepted (inner#1953); null is the deployment's keys. A key row is
     * retired, never removed, so this keeps naming its upstream.
     */
    keyId: uuid("key_id").references(() => accountProviderKeys.id, { onDelete: "restrict" }),
    /** The key row of a language-model step inside the task, as `keyId`; null when none or on our keys. */
    llmKeyId: uuid("llm_key_id").references(() => accountProviderKeys.id, { onDelete: "restrict" }),
    /** First time the running-task gate held this task back (inner#1968); never changed after. */
    slotWaitSince: timestamp("slot_wait_since", { withTimezone: true }),
    /** When the gate last judged this waiting task. */
    slotCheckedAt: timestamp("slot_checked_at", { withTimezone: true }),
    /** The running-task limit the gate used at that judgement. */
    slotWaitLimit: integer("slot_wait_limit"),
    /**
     * The tasks a step of a proposal card's run waits on, whose results it takes (inner#2193, 0158); empty for every
     * other task, and emptied in the transaction that admits the step.
     */
    waitsOn: uuid("waits_on").array().default(sql`'{}'::uuid[]`).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("tasks_user_id_idx").on(table.userId),
    index("tasks_waits_on_idx").using("gin", table.waitsOn),
    index("tasks_user_running_idx")
      .on(table.userId, table.startedAt)
      .where(sql`${table.status} = 'running'`),
    index("tasks_user_slot_wait_idx")
      .on(table.userId, table.slotWaitLimit, table.createdAt)
      .where(sql`${table.status} = 'pending' AND ${table.slotWaitSince} IS NOT NULL`),
    index("tasks_project_id_idx").on(table.projectId),
    index("tasks_project_space_idx").on(table.projectId, table.spaceId),
    index("tasks_task_type_idx").on(table.taskType),
    index("tasks_status_idx").on(table.status),
    index("tasks_mini_tool_delivery_pending_idx").on(table.id)
      .where(sql`${table.source} = 'mini_tool' AND ${table.status} IN ('completed', 'failed')
        AND ${table.params}->'miniToolExecution' IS NOT NULL
        AND jsonb_path_exists(${table.result}, '$.miniToolExecution.outputs[*] ? (@.result.status == "registered")')
        AND (${table.result}->'miniToolDelivery' IS NULL
          OR jsonb_path_exists(${table.result}, '$.miniToolDelivery.outputs[*] ? (@.state == "pending")'))`),
    index("tasks_mini_tool_settlement_due_idx")
      .on(sql`mini_tool_settlement_due_at(${table.result})`, table.id)
      .where(sql`${table.source} = 'mini_tool' AND ${table.billedAt} IS NULL
        AND jsonb_typeof(${table.result}->'settlement'->'version') = 'number'
        AND ${table.result}->'settlement'->>'state' IN ('waiting', 'checking')`),
  ],
);

// ── Task upstream steps ──────────────────────────────────────────────

/**
 * The upstream calls one task makes, in order (#2156): a Mureka upload, a
 * cloned voice or vocal, then the model's own call (one result step per
 * request when a canvas generation asks for several results, inner#2037, or makes a
 * second call, inner#1696, with one more step per request for its first), and after it the
 * speech for Voice Cloning or the rig for a 3D generation asked to rig a skeleton. Written by the worker on the task's first run
 * and advanced only by its step executor, so a redelivered job resumes from
 * the first step that is not done and never submits a step twice.
 *
 * The kind CHECK was last redefined by migration 0123 (0085 added it, 0092
 * extended it); the status CHECK lives in 0085.
 */
export const taskUpstreamSteps = pgTable(
  "task_upstream_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    position: integer("position").notNull(),
    /** What the step does, which decides what it reads off the answer. */
    kind: varchar("kind", { length: 24 }).notNull(),
    /** The WaveSpeed model path the step posts to. */
    endpoint: varchar("endpoint", { length: 200 }).notNull(),
    /** A container job step's place in the step list; null on other steps (older element rows hold the item they served). */
    itemIndex: integer("item_index"),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    /** The WaveSpeed prediction id, stored before the first question about it. */
    predictionId: text("prediction_id"),
    /** What the step answered: an upload id, a clone id, an output url; a result step's ticket and its cell's outcome. */
    output: jsonb("output").$type<Record<string, unknown>>(),
    /** What the step cost outside its prediction, in USD. */
    inlineCostUsd: doublePrecision("inline_cost_usd").default(0).notNull(),
    ...timestamps,
  },
  (table) => [uniqueIndex("task_upstream_steps_task_position_key").on(table.taskId, table.position)],
);

// ── Studio upstream clones ───────────────────────────────────────────

/**
 * The voices and vocals a studio has had cloned upstream, by the
 * source they were cloned from (#2156): the first run on a source clones it,
 * every later run reuses the id. Read and written only by the worker.
 *
 * At most one live row per (studio, upstream, kind, source, key owner): the partial unique index
 * is what settles two runs cloning the same source at once — the first insert
 * wins and the second keeps its own id for its own run.
 */
export const studioUpstreamClones = pgTable(
  "studio_upstream_clones",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    /** The upstream that made the clone; a source has at most one live clone on each. */
    upstream: text("upstream").notNull(),
    kind: varchar("kind", { length: 16 }).notNull(),
    /** The source asset's sha256 (older element rows add a name after a colon). */
    sourceKey: text("source_key").notNull(),
    upstreamId: text("upstream_id").notNull(),
    /** Whose upstream account holds the clone: `deployment` for our keys, else the `account_provider_keys` row it was made with (0131, inner#1953). */
    keyOwner: text("key_owner").default("deployment").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("studio_upstream_clones_live_key")
      .on(table.studioId, table.upstream, table.kind, table.sourceKey, table.keyOwner)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

// ── Node History ─────────────────────────────────────────────────────

/**
 * Per-node content timeline.
 *
 * Records every content change on a canvas node: successful/failed
 * AIGC generations, user uploads, and the copies a user asks to keep.
 * Queried by frontend to show version history and support restore. Node
 * soft-deletes don't cascade - history is preserved until the project is
 * deleted.
 */
export const nodeHistory = pgTable(
  "node_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    nodeId: uuid("node_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),

    entryType: varchar("entry_type", { length: 20 }).notNull(), // 'generation' | 'upload' | 'snapshot'
    status: varchar("status", { length: 20 }).notNull(),         // 'success' | 'failed'
    content: text("content"),                                    // URL or text (null if failed)
    thumbnailUrl: text("thumbnail_url"),                         // cover for video, self for image
    errorMessage: text("error_message"),                         // if failed

    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /**
     * Upload idempotency key: the storage key the upload was granted (#173).
     * Null on generations, and null on the first-pass dedup hit, which records
     * an upload without ever issuing a grant.
     *
     * A video's history row is written from inside a BullMQ job that gets
     * replayed whole (design §6.4.1), so the write needs a key that identifies
     * the upload rather than the attempt. One upload is one storage key —
     * `upload_grants_storage_key_unique` already holds that — so it doubles as
     * this one. The partial UNIQUE lives in migration 0071, like the
     * generation key above.
     */
    uploadStorageKey: text("upload_storage_key"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}),
    /**
     * The media numbers of this content (#2184), so a restore can put them
     * back: those it landed on the node with, or those a later media read
     * filled in (inner#2379). Null when the medium has no such number, when no
     * read has found it, and on rows written before 0088 that none filled.
     * Types follow the matching studio_assets columns (width / height,
     * duration_seconds, mime_type, size_bytes).
     */
    mediaWidth: integer("media_width"),
    mediaHeight: integer("media_height"),
    durationSeconds: numeric("duration_seconds", { precision: 12, scale: 3, mode: "number" }),
    mimeType: varchar("mime_type", { length: 100 }),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    /**
     * The result's place in its run (inner#2037): a run asking for several
     * results records one success row per result on the same node. Zero for a
     * run of one and for every row other than a generation's.
     */
    resultIndex: smallint("result_index").default(0).notNull(),

    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Soft-delete, per packages/core/AGENTS.md#soft-delete-only.
    // Only data migrations stamp it today (duplicate cleanup).
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("node_history_node_idx").on(
      table.projectId,
      table.nodeId,
      table.createdAt,
    ),
    // Every row holding one address, for a media read that came late (inner#2379).
    index("node_history_content_idx").using("hash", table.content),
    // Generation idempotency (#1618): a partial UNIQUE (task_id, node_id,
    // result_index) WHERE entry_type='generation' AND status='success' AND
    // deleted_at IS NULL lives in migration 0154 (Drizzle's builder does not
    // emit partial unique indexes — same note as project_activities /
    // project_invitations). Double-live executions and a billed-redelivery
    // re-record of one result collapse to one row through it.
    //
    // Content uniqueness (#2186): a partial UNIQUE (project_id, node_id,
    // md5(content)) WHERE status='success' AND content IS NOT NULL AND
    // deleted_at IS NULL lives in migration 0087, so a node's history holds
    // each content once whichever entry point writes it. The repo's success
    // inserts use a target-less ON CONFLICT DO NOTHING so either index
    // resolves to the row already there.
  ],
);

// ── Node Tasks ───────────────────────────────────────────────────────

/**
 * One row per task running on a canvas node (#186).
 *
 * A node used to carry a single handling lease, so "busy" was a boolean and
 * the second upload had to wait. A row per task replaces that, which is why
 * nothing here caps how many rows a node may have in `running`: a partial
 * unique index over `node_id` would read as a sensible guard and would put
 * the single lease straight back.
 *
 * The result of a finished task is NOT stored here. `node_history_id` points
 * at the row that already holds it, so one result has one home and the task
 * list and the history panel read the same thing. A task whose deadline
 * passed before its report arrived keeps `expired` and still takes this
 * column — the bytes really landed, and the user has to be able to reach them.
 */
export const nodeTasks = pgTable(
  "node_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    // Rides the event so collab can name the document. Not a foreign key:
    // spaces live in Yjs, not in a table.
    spaceId: uuid("space_id").notNull(),
    // Same: the node lives in the canvas document. Null on a 3D Space's
    // model upload (inner#1690) or generation (inner#1691), which belong to
    // the Space's own list; 0113 and 0117 allow that for the scene import and
    // generate actions only.
    nodeId: uuid("node_id"),

    kind: varchar("kind", { length: 20 }).notNull(), // 'upload' | 'generation'
    // What the row's first line names: 'upload' | 'generate' | 'understand'
    // | 'mini_tool' (inner#888) | 'transcribe' (inner#856) | 'scene_import'
    // (inner#1690). Its CHECK lives in 0092, widened in 0101 and 0113.
    action: varchar("action", { length: 20 }).notNull(),
    // 'running' | 'done' | 'failed' | 'expired'
    status: varchar("status", { length: 20 }).notNull(),

    startedByUserId: uuid("started_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // Server clock, stamped when the row is written. The countdown the user
    // sees is derived from this and `budget_ms`, and so is the harvest that
    // judges the row dead when somebody reads this node's task list — one
    // source, so they cannot disagree.
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /**
     * When this task reached one of its three end states (#186).
     *
     * Written once, by the transition that settled it, and left alone by the
     * report that lands afterwards on a task already judged dead — that one
     * fills in `node_history_id` and nothing else. `updated_at` cannot answer
     * this question for the same reason: it moves again on that write.
     *
     * Null while a task runs.
     */
    settledAt: timestamp("settled_at", { withTimezone: true }),
    /**
     * Set while the task waits for a running-task slot (inner#1968), cleared
     * when it is let through. The status stays `running` meanwhile; the two
     * deadline harvests skip a waiting row.
     */
    waitingSince: timestamp("waiting_since", { withTimezone: true }),

    // The conservative allowance: within it the task certainly finishes, and
    // past it something outside what we promise has gone wrong.
    budgetMs: integer("budget_ms").notNull(),

    // Filename or model name — what the user reads in the list.
    label: text("label").notNull(),
    errorMessage: text("error_message"),

    nodeHistoryId: uuid("node_history_id").references(() => nodeHistory.id, {
      onDelete: "restrict",
    }),
    // The AIGC job this task runs as; null on uploads.
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    // The upload grant this task was opened for; null on generations.
    storageKey: text("storage_key"),
    // The registered model a Space-level row holds (inner#1690): written once,
    // when a dedup hit opens the row already done, by the settle into `done`,
    // or onto an expired row its result outlived.
    assetId: uuid("asset_id").references(() => studioAssets.id, { onDelete: "restrict" }),
    // Where a 3D Space's generation was started from (inner#1691): 'space'
    // (the Space's own dialog) or 'agent' (a proposal card). Set on those rows
    // only, null on every other row; its CHECK lives in 0117.
    origin: varchar("origin", { length: 16 }),
    // What the user is told beside a done 3D generation (inner#1692):
    // 'rig_failed' when the model was delivered without the skeleton it was
    // asked for. Null on every other row; its CHECK lives in 0123.
    notice: varchar("notice", { length: 24 }),

    ...timestamps,
    // Stamped when the user clears the record. The row stays: the system only
    // ever moves status, and a record disappearing always means someone asked.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("node_tasks_node_idx").on(table.projectId, table.nodeId),
    // The list endpoint's live rows.
    index("node_tasks_live_idx")
      .on(table.nodeId, table.status)
      .where(sql`${table.deletedAt} IS NULL`),
    // The two lookups a settle starts from: a report names a storage key, a
    // generation names its job and the node it landed on.
    index("node_tasks_storage_key_idx")
      .on(table.storageKey)
      .where(sql`${table.storageKey} IS NOT NULL`),
    index("node_tasks_job_node_idx")
      .on(table.taskId, table.nodeId)
      .where(sql`${table.taskId} IS NOT NULL`),
    // A Space's own list.
    index("node_tasks_space_live_idx")
      .on(table.projectId, table.spaceId, table.startedAt)
      .where(sql`${table.nodeId} IS NULL AND ${table.deletedAt} IS NULL`),
  ],
);

// ── Conversation Attachments ─────────────────────────────────────────

/**
 * Per-conversation attachment pool.
 *
 * Users upload files once and reference them across multiple messages
 * in the same conversation via @ syntax (resolved client-side before
 * sending). Soft-deleted via deletedAt - records stay in DB, files
 * stay in storage.
 */
export const conversationAttachments = pgTable(
  "conversation_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),

    url: text("url").notNull(),
    thumbnailUrl: text("thumbnail_url"),
    name: varchar("name", { length: 255 }).notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    size: integer("size").notNull(),
    kind: varchar("kind", { length: 20 }).notNull(), // image | video | audio | 3d | document

    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("conv_attachments_conv_idx").on(
      table.conversationId,
      table.createdAt,
    ),
  ],
);

// ── 7. Credit sources ────────────────────────────────────────────────

/**
 * What a lot of credits came from (0079, #259).
 *
 * Every lot points at one row here, and `kind` says what sort of receipt it
 * is. The column this replaced was called `payment_id` and was NOT NULL, which
 * spelled "a lot always comes from a payment" into the schema — and a
 * back-office compensation has a compensation record and no payment at all.
 *
 * Each kind keeps its details in its own child table, sharing this row's
 * primary key: `payments.id` IS its source id, so no child carries a second
 * column pointing here and the two cannot drift apart. `UNIQUE (id, kind)`
 * adds nothing in row terms — `id` is already the key — and exists to give
 * those children something composite to reference, which is what stops a
 * payment from being filed under `gift`.
 *
 * Append-only: `created_at` and no `deleted_at`. A receipt outlives the
 * credits it opened, and one that could vanish would leave lots pointing at
 * nothing — the written reason this table is waived from the soft-delete
 * mandate.
 *
 * The CHECK on `kind` lives in the migration, as the lifecycle one does, for
 * the reason 0061 gives: a `check()` beside the column would be a second copy
 * no tool compares against the first.
 */
export const creditSources = pgTable(
  "credit_sources",
  {
    id: uuid("id").primaryKey(),
    /** A credit source kind, constrained by the product migration. */
    kind: varchar("kind", { length: 16 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [unique("credit_sources_id_kind_key").on(table.id, table.kind)],
);

/** Immutable original decisions retain absent logical accounts and their request keys. */
export const creditGrantOperations = pgTable("credit_grant_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  targetUserId: uuid("target_user_id").notNull(),
  requestedBy: uuid("requested_by").notNull(),
  requestBody: jsonb("request_body").$type<CreditGrantWrite>().notNull(),
  result: jsonb("result").$type<CreditGrantResult>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Original invalidation decisions retain their keys even for absent logical lots. */
export const creditLotInvalidationOperations = pgTable("credit_lot_invalidation_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  lotId: uuid("lot_id").notNull(),
  requestedBy: uuid("requested_by").notNull(),
  requestBody: jsonb("request_body").$type<CreditLotInvalidationWrite>().notNull(),
  result: jsonb("result").$type<CreditLotInvalidationResult>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Original enterprise purchase decisions retain keys after membership changes. */
export const enterpriseCreditPurchaseOperations = pgTable("enterprise_credit_purchase_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  targetUserId: uuid("target_user_id").notNull(),
  requestedBy: uuid("requested_by").notNull(),
  requestBody: jsonb("request_body").$type<EnterpriseCreditPurchaseWrite>().notNull(),
  result: jsonb("result").$type<EnterpriseCreditPurchaseResult>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Corporate purchase evidence shares the original source identity permanently. */
export const creditEnterprisePurchases = pgTable("credit_enterprise_purchases", {
  id: uuid("id").primaryKey(),
  sourceKind: varchar("source_kind", { length: 16 }).default("enterprise").notNull(),
  targetUserId: uuid("target_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  credits: numeric("credits", { precision: 20, scale: 6 }).notNull(),
  contractNumber: text("contract_number").notNull(),
  reason: text("reason").notNull(),
  operationKey: text("operation_key").notNull().unique(),
  requestedBy: uuid("requested_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => [foreignKey({ name: "credit_enterprise_purchases_source_fk", columns: [table.id, table.sourceKind], foreignColumns: [creditSources.id, creditSources.kind] }).onDelete("restrict")]);

// ── Accounts' own provider keys (inner#1953) ─────────────────────────

/**
 * An account's own key for one upstream, sealed (`secrets/provider-key-box.ts`); the only place a saved key is kept.
 * A live row always has its sealed text; replacing, deleting or erasing the key clears it and soft-deletes the row in
 * one write. One live row per account and upstream; the partial unique index and the CHECKs live in 0131.
 */
export const accountProviderKeys = pgTable(
  "account_provider_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    upstream: text("upstream").notNull(),
    /** Null once the row is retired. */
    ciphertext: text("ciphertext"),
    displayHint: text("display_hint").notNull(),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastConnected: boolean("last_connected"),
    lastBalanceAmount: numeric("last_balance_amount"),
    lastBalanceCurrency: varchar("last_balance_currency", { length: 8 }),
    lastBalanceState: text("last_balance_state").$type<"known" | "unsupported" | "forbidden" | "no_cap">(),
    lastFailure: text("last_failure"),
    /** What the key has spent in USD, in all and this month, where its upstream states it (OpenRouter); null otherwise (0149). */
    lastUsageTotal: numeric("last_usage_total"),
    lastUsageMonth: numeric("last_usage_month"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("account_provider_keys_live_key").on(table.userId, table.upstream).where(sql`${table.deletedAt} IS NULL`),
  ],
);

/**
 * The upstream an account chose for a catalog model that is not a language model (inner#1953); one live choice per
 * account and model, and a model without one runs on the deployment's keys. Index and CHECKs live in 0131.
 */
export const accountModelUpstreams = pgTable(
  "account_model_upstreams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    model: text("model").notNull(),
    upstream: text("upstream").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("account_model_upstreams_live_key").on(table.userId, table.model).where(sql`${table.deletedAt} IS NULL`),
  ],
);

/** Compensation evidence outlives its lot; kind and deferred operation FK live in 0109. */
export const creditCompensations = pgTable("credit_compensations", {
  id: uuid("id").primaryKey(),
  sourceKind: varchar("source_kind", { length: 16 }).default("compensation").notNull(),
  targetUserId: uuid("target_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  personalStudioId: uuid("personal_studio_id").notNull().references(() => studios.id, { onDelete: "restrict" }),
  credits: numeric("credits", { precision: 20, scale: 6 }).notNull(),
  reason: text("reason").notNull(),
  operationKey: text("operation_key").notNull().unique(),
  requestedBy: uuid("requested_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [foreignKey({ name: "credit_compensations_source_fk", columns: [table.id, table.sourceKind], foreignColumns: [creditSources.id, creditSources.kind] }).onDelete("restrict")]);

/** Registration claims and operator gifts retain distinct, immutable provenance. */
export const creditGifts = pgTable("credit_gifts", {
  id: uuid("id").primaryKey(),
  sourceKind: varchar("source_kind", { length: 16 }).default("gift").notNull(),
  origin: varchar("origin", { length: 16 }).notNull(),
  targetUserId: uuid("target_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  personalStudioId: uuid("personal_studio_id").notNull().references(() => studios.id, { onDelete: "restrict" }),
  credits: numeric("credits", { precision: 20, scale: 6 }).notNull(),
  /** Explicit confirmation of a pre-existing manual gift, never a new funding instruction. */
  legacyConfirmation: jsonb("legacy_confirmation").$type<Record<string, unknown>>(),
  reason: text("reason"),
  operationKey: text("operation_key").unique(),
  requestedBy: uuid("requested_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [foreignKey({ name: "credit_gifts_source_fk", columns: [table.id, table.sourceKind], foreignColumns: [creditSources.id, creditSources.kind] }).onDelete("restrict")]);

/**
 * The product's record of a completed payment (inner#1993 §4.2): written when
 * the billing service grants the payment, shaped like the gift and
 * compensation receipts so a lot's source reads without the billing tables.
 * CHECKs, the backfill and the index live in 0131.
 */
export const paymentReceipts = pgTable("payment_receipts", {
  id: uuid("id").primaryKey(),
  sourceKind: varchar("source_kind", { length: 16 }).default("payment").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  amountCents: integer("amount_cents").notNull(),
  taxCents: integer("tax_cents"),
  totalCents: integer("total_cents"),
  currency: varchar("currency", { length: 10 }).notNull(),
  creditsGranted: numeric("credits_granted", { precision: 20, scale: 6 }).notNull(),
  /** When the payment was ordered; the purchase history sorts by it. */
  orderedAt: timestamp("ordered_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("payment_receipts_user_ordered_idx").on(table.userId, table.orderedAt, table.id),
  foreignKey({ name: "payment_receipts_source_fk", columns: [table.id, table.sourceKind], foreignColumns: [creditSources.id, creditSources.kind] }).onDelete("restrict"),
]);

// ── 7b. Subscriptions ────────────────────────────────────────────────

/**
 * Every subscription an account has ever held (0055, #106 §5.2).
 *
 * Not one row per account. A subscription that ends stays here as a ledger
 * entry and a new one is inserted alongside it, so "does this account
 * subscribe" is a question about `status`, never about whether a row exists.
 * The unique constraint is therefore on the Stripe id and NOT on `user_id`:
 * one there would refuse the second subscription of anybody who cancelled and
 * came back, and the refusal would land on somebody who had already paid.
 *
 * The same reasoning rules out a partial one over the live statuses, which
 * 0057 added and 0059 removed. This table mirrors Stripe, so the only
 * constraints it can carry are the ones Stripe guarantees — and Stripe will
 * hold two live subscriptions for one customer. A constraint cannot prevent
 * that; it can only decide what happens when it reaches us, and its only
 * available answer is to fail the write. "One account, at most one live
 * subscription" is a business rule, enforced where checkouts start and by
 * Stripe's own setting for it, and the reading in `subscription-state.ts`
 * decides which row governs when two arrive anyway.
 *
 * `status` holds Stripe's own word, unchanged. Which tier that word earns has
 * already been reworked once during design; storing the conclusion instead
 * would have made every historical row wrong the moment it changed.
 *
 * `has_pending_update` cannot be inferred from `payable_invoice_url`: an
 * account behind on payment carries a payable invoice too, and an unpaid
 * upgrade and an unpaid renewal are different situations offering different
 * actions (`subscription-state.ts`).
 *
 * `payments` next door is the other leg of the product and unrelated: credit
 * packs are bought once, in `mode: payment`, and grant a balance.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    stripeSubscriptionId: varchar("stripe_subscription_id", {
      length: 255,
    }).notNull(),
    // The tier this subscription was bought for. Same CHECK constraint as
    // `users.membership_tier`, added by hand in 0055 for the same reason the
    // one there is not declared in drizzle: migrations here are hand-written,
    // so a `check()` beside the column would be a second copy nothing compares
    // against the first.
    tier: varchar("tier", { length: 16 }).notNull(),
    // How often this subscription is billed. The tier alone no longer says
    // what somebody pays: PRO monthly and PRO yearly are the same tier at two
    // prices. CHECK constraint added by hand in 0081, same reason as `tier`'s.
    //
    // No default, so a writer that forgets the column fails rather than
    // landing the account silently on the cheaper period.
    period: varchar("period", { length: 8 }).notNull(),
    status: varchar("status", { length: 30 }).notNull(),
    // From `items.data[0].current_period_end`. Stripe moved it off the
    // subscription object in the 2025-03-31 release; nullable because a
    // subscription whose first invoice never settled has no period.
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    // When this subscription first came into force (0097, inner#1442).
    // Written once in the same transaction that first lifts the account off
    // `base`; `subscription_started` is sent only on that write, so a lapsed
    // subscription that recovers does not count as a new start.
    firstActiveAt: timestamp("first_active_at", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end")
      .default(false)
      .notNull(),
    // Changing which tier a subscription sells means replacing the price on
    // its item, and that requires naming the item: omitting the id ADDS a
    // price instead, leaving the account holding two memberships.
    stripeItemId: varchar("stripe_item_id", { length: 255 }),
    hasPendingUpdate: boolean("has_pending_update").default(false).notNull(),
    pendingTier: varchar("pending_tier", { length: 16 }),
    // The period a waiting change moves to. Null whenever nothing is waiting,
    // and separate from `period` because a change can move the period without
    // moving the tier — PRO monthly to PRO yearly is one of the moves the
    // product sells.
    pendingPeriod: varchar("pending_period", { length: 8 }),
    payableInvoiceUrl: text("payable_invoice_url"),
    // When the snapshot this row was written from was taken (0058).
    //
    // Each write is the billing service's snapshot of what Stripe said, and
    // deliveries can arrive out of order, so the one read first can still
    // commit last while holding the older answer. Comparing
    // this decides which view is newer, which is what lets them fetch outside
    // any lock: whoever saw Stripe more recently wins, whatever the commit
    // order.
    observedAt: timestamp("observed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // How the membership is paid for (0164, inner#2158): `auto_renewing` or
    // `prepaid`, a term bought once that ends at its period end. CHECK
    // constraint added by hand in 0164, same reason as `tier`'s.
    planKind: varchar("plan_kind", { length: 16 }).default("auto_renewing").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("subscriptions_user_id_idx").on(table.userId),
    uniqueIndex("subscriptions_stripe_subscription_id_idx").on(
      table.stripeSubscriptionId,
    ),
  ],
);

/**
 * One row per prepaid end date already reminded (0164, inner#2158). The insert
 * is the claim: the reminder round whose insert lands writes the bell and
 * sends the mail, every later round finds `(user_id, period_end)` taken. A
 * renewal moves the end date, so the new end is reminded once more.
 */
export const membershipExpiryReminders = pgTable(
  "membership_expiry_reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("membership_expiry_reminders_user_period_end_idx").on(table.userId, table.periodEnd),
  ],
);

// ── 8c. Credit Lots & Ledger ─────────────────────────────────────────

/**
 * One top-up (0061, task #11).
 *
 * A row is credits granted once, and it tracks that grant for the rest of its
 * life: how much of it is left, which studio may spend it, and
 * whether it is on its way back to the buyer. Credits are spent lot by lot,
 * oldest first, which is why the remainder lives per purchase rather than as
 * one number per account — a refund returns a purchase, so a purchase has to
 * be a thing that can still be pointed at.
 *
 * `source_id` is NOT NULL and unique, and that is the whole of "a payment
 * grants credits exactly once": a repeated payment grant from the billing
 * service reaches the same source and is refused here, at the insert.
 *
 * `payment_receipts` and this table hold different facts about the same
 * payment: the receipt records what was paid, `lifecycle` says whether the
 * credits still exist. Putting them in one row would give one row two state
 * machines written by two paths, and every state in the design has a single
 * writer.
 *
 * `designated_studio_id` NULL means unassigned, which means unspendable — a
 * lot has to be pointed at a studio before anything can be charged to it. A
 * lot pointing at a soft-deleted studio reads as unassigned too, so both
 * conditions travel together in one shared predicate rather than being
 * spelled out per query.
 *
 * `user_id` is the buyer and never changes: it is where the money came from,
 * not where it goes. It is copied from `payments.user_id` so that taking the
 * next lot to spend, and paging the account overview, need no join.
 *
 * `refund_attempts` is the only trace of a refund that was refused — the
 * lifecycle returns to `active` afterwards, so that column plus a
 * `refund_rejected` ledger row is what keeps the history visible.
 *
 * The lifecycle CHECK is added by hand in the migration, as the tier ones
 * are, because migrations here are hand-written and a drizzle `check()`
 * beside the column would be a second copy nothing compares against the
 * first.
 */
export const creditLots = pgTable(
  "credit_lots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceId: uuid("source_id").notNull(),
    /**
     * Half of the composite key below, and the only column that says where
     * these credits came from.
     *
     * Read off the row rather than joined for, because every reader that
     * turns on it holds a lot and nothing else: re-designation and refunds
     * see only what `lockLot` returns, and that read takes a row lock the
     * charge loop runs per candidate lot on every generation. Paired with
     * `source_id` it is what makes the database refuse a lot filed under a
     * kind its receipt does not claim. No default: which kind opened a lot is
     * the caller's to state.
     */
    sourceKind: varchar("source_kind", { length: 16 }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // A charge is a fraction of a cent and is summed across lots, so binary
    // floating point would strand a residue that cannot be spent or refunded.
    purchasedCredits: numeric("purchased_credits", {
      precision: 20,
      scale: 6,
    }).notNull(),
    // A materialised projection of the ledger, not a second source of truth:
    // it must always equal sum(credit_ledger.amount) over this lot. It is
    // stored because spending takes lots in order and locks them, which a
    // sum-on-read cannot do.
    remainingCredits: numeric("remaining_credits", {
      precision: 20,
      scale: 6,
    }).notNull(),
    designatedStudioId: uuid("designated_studio_id").references(
      () => studios.id,
      { onDelete: "restrict" },
    ),
    // One of `active` / `depleted` / `refund_pending` / `refunding` /
    // `refunded` / `invalidated`. CHECK widened in 0155.
    lifecycle: varchar("lifecycle", { length: 16 }).notNull(),
    refundAttempts: integer("refund_attempts").default(0).notNull(),
    /**
     * When the buyer asked for the refund (0094). Written only by the
     * request (`markRefundPending`); `updated_at` moves on every change and
     * cannot answer that question.
     */
    refundRequestedAt: timestamp("refund_requested_at", { withTimezone: true }),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("credit_lots_source_id_idx").on(table.sourceId),
    index("credit_lots_user_id_created_at_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("credit_lots_studio_lifecycle_idx").on(
      table.designatedStudioId,
      table.lifecycle,
      table.createdAt,
    ),
    // Composite, so the database refuses a lot filed under a kind its receipt
    // does not claim. It replaces the single-column key the `source_id` column
    // carried before 0080: that one implied nothing about `source_kind`, and
    // the kind is what decides whether these credits may be re-designated or
    // refunded.
    foreignKey({
      name: "credit_lots_source_fk",
      columns: [table.sourceId, table.sourceKind],
      foreignColumns: [creditSources.id, creditSources.kind],
    }).onDelete("restrict"),
  ],
);

/**
 * Append-only credit ledger (0061, task #11) — what actually happened.
 *
 * Every top-up, charge and refund is one row, and a lot's remaining balance
 * is this table summed over that lot. It replaces `credit_transactions`,
 * which had no notion of which purchase a charge came out of.
 *
 * Two people, two columns. `payer_user_id` is whose credits moved;
 * `actor_user_id` is who did the spending, and in a team they are routinely
 * different — a studio's guest can be an editor on a project and spends the
 * admin's credits there. One column could serve only one of the two views
 * that have to work: the buyer seeing where their money went, and the
 * spender seeing what they used.
 *
 * `lot_id` is nullable for the three situations where usage is recorded but
 * no purchase is drawn down: charging switched off (`CHARGING_ENABLED`), a route that carries no
 * project to pick a pool from, and a studio with nothing spendable left.
 * `payer_user_id` is absent on `debt_incurred` alone (0064, with a CHECK
 * requiring it everywhere else): a debt is what a studio owes, recorded
 * before anyone has paid it. The account ledger reads by payer and reports
 * what left this account's purchases, so a debt is not one of its rows —
 * the studio's own page reports it.
 *
 * `created_at` only. No `updated_at`, because nothing here is ever edited,
 * and no `deleted_at`, which is the repository's soft-delete mandate being
 * waived with its reason stated: a row says something already happened, and
 * removing it would make that thing repeatable — which is the single reason
 * this table exists.
 *
 * `balance_after` from the old table is deliberately not carried over: the
 * balance is derived now, and freezing an account-wide total into a row would
 * be storing the scalar this model just removed.
 */
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Whose money this row moved. Null on `debt_incurred`: a debt is what a
    // studio owes, recorded before anyone has paid for it — the payment comes
    // later, as the `debt_repayment` row of whoever assigns a purchase. A
    // CHECK in 0064 requires it on every other type.
    payerUserId: uuid("payer_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    lotId: uuid("lot_id").references(() => creditLots.id, {
      onDelete: "restrict",
    }),
    studioId: uuid("studio_id").references(() => studios.id, {
      onDelete: "restrict",
    }),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "restrict",
    }),
    // One of `topup` / `spend` / `refund` / `refund_rejected` (0061),
    // `debt_incurred` / `debt_repayment` (0063), `refund_reversed` (0094) or
    // `rounding_adjustment` (0100). CHECK in 0100.
    entryType: varchar("entry_type", { length: 24 }).notNull(),
    // Positive in, negative out.
    amount: numeric("amount", { precision: 20, scale: 6 }).notNull(),
    model: varchar("model", { length: 100 }),
    provider: varchar("provider", { length: 50 }),
    tokensUsed: integer("tokens_used"),
    description: text("description"),
    referenceId: varchar("reference_id", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Newest-first is the only order any of these are read in, and the
    // studio indexes are partial because a row with no studio belongs to no
    // studio's page. Declared exactly as their migrations create them: this
    // file is what a reader consults to know what the table has.
    index("credit_ledger_payer_created_idx").on(
      table.payerUserId,
      desc(table.createdAt),
    ),
    index("credit_ledger_studio_created_idx")
      .on(table.studioId, desc(table.createdAt))
      .where(sql`${table.studioId} IS NOT NULL`),
    index("credit_ledger_lot_idx").on(table.lotId),
    // The one read that asks by actor across studios: which studios this
    // account has run up debt in. Partial, because only `debt_incurred` rows can answer it, and
    // 0064 cleared the payer on exactly those rows so the payer index cannot
    // serve it. Declared as 0065 creates it.
    index("credit_ledger_actor_debt_idx")
      .on(table.actorUserId, table.studioId)
      .where(sql`${table.entryType} = 'debt_incurred'`),
    // A Project's usage, and a Studio's ledger narrowed to one Project or one person (0168).
    index("credit_ledger_project_created_idx")
      .on(table.projectId, desc(table.createdAt))
      .where(sql`${table.projectId} IS NOT NULL`),
    index("credit_ledger_studio_actor_created_idx")
      .on(table.studioId, table.actorUserId, desc(table.createdAt))
      .where(sql`${table.studioId} IS NOT NULL`),
    index("credit_ledger_payer_studio_created_idx")
      .on(table.payerUserId, table.studioId, desc(table.createdAt))
      .where(sql`${table.studioId} IS NOT NULL`),
  ],
);

// ── 8d. Credit-pack refund disposition (0094, inner#1410) ────────────

/**
 * One paid call the agent made (#296): a model call, a search, a media read,
 * a decision query. Written where the call happens, one row each, so every
 * dollar spent can be traced to the call that spent it.
 *
 * `operation_key` groups a turn, a consolidation, a text-tool run or a task;
 * it is the same key handed to the credit engine, so what was charged for an
 * operation is the `credit_ledger` rows whose `reference_id` equals it, plus
 * one row per later-looked-up model call under
 * `<operation_key>:lookup:<sha256 of its lookup>` (a job queued before
 * provider keeps `<operation_key>:gen:<generation id>`). This
 * table records cost; it does not record whether a charge was made.
 *
 * `created_at` only, and no `deleted_at`: an append-only usage record, the
 * same carve-out as `credit_ledger`.
 */
export const agentUsageRecords = pgTable(
  "agent_usage_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    operationKey: varchar("operation_key", { length: 255 }).notNull(),
    // `chat_turn` / `memory_consolidation` / `text_tool` / `canvas_understand`
    // / `canvas_transcribe` / `mini_tool`.
    feature: varchar("feature", { length: 40 }).notNull(),
    // `model`, `tool:<name>` for a paid call a tool made, or `container` for
    // a mini-tool container run.
    source: varchar("source", { length: 40 }).notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "restrict",
    }),
    model: varchar("model", { length: 100 }).notNull(),
    provider: varchar("provider", { length: 50 }).notNull(),
    inputTokens: integer("input_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    // Reasoning tokens are part of output.
    outputTokens: integer("output_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    requestCount: integer("request_count"),
    costUsd: numeric("cost_usd", { precision: 20, scale: 8 }).notNull(),
    // What the upstream itself charged, before our top-up fee raised
    // `cost_usd` (inner#2160); equal to it where no fee applied, null on rows
    // written before 0149.
    upstreamCostUsd: numeric("upstream_cost_usd", { precision: 20, scale: 8 }),
    // `provider` / `price_table` / `generation_lookup` / `computed` /
    // `missing`.
    costSource: varchar("cost_source", { length: 20 }).notNull(),
    credits: numeric("credits", { precision: 20, scale: 6 }).notNull(),
    settlementEnvelopeId: uuid("settlement_envelope_id").references(() => usageSettlementEnvelopes.id, { onDelete: "restrict" }),
    settlementReceiptId: uuid("settlement_receipt_id").references(() => creditSettlementReceipts.id, { onDelete: "restrict" }),
    costIdentity: varchar("cost_identity", { length: 255 }),
    // The `account_provider_keys` row that paid for the call (inner#1953);
    // null is the deployment's keys.
    keyId: uuid("key_id").references(() => accountProviderKeys.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("agent_usage_records_operation_key_idx").on(table.operationKey),
    uniqueIndex("agent_usage_records_cost_identity_key").on(table.costIdentity),
    index("agent_usage_records_settlement_envelope_idx").on(table.settlementEnvelopeId),
    // Every attempt of a container run computes the same cost; one row per task.
    uniqueIndex("agent_usage_records_container_operation_key")
      .on(table.operationKey)
      .where(sql`${table.source} = 'container'`),
  ],
);

/**
 * What a studio owes (0063, task #11) — one row per studio, at most.
 *
 * The precheck reads what is spendable and freezes nothing, and what it asks
 * for is a floor rather than the bill: every mini-tool asks for
 * `MIN_TASK_CREDIT_COST`, and a model with no `cost_per_call` falls back to
 * the same number. The worker then charges what the run actually used. So a
 * studio near the bottom of its balance finishes a generation owing credits,
 * with no concurrency involved at all. That shortfall is this row.
 *
 * A mutable current value, not a sum over the ledger. Two paths write it —
 * a charge that could not be covered, and a designation paying it down — and
 * they have to be serialised against each other, which a sum cannot be. It is
 * the same trade `credit_lots.remaining_credits` makes, and it reconciles
 * against the ledger the same way: `amount` equals
 * `sum(debt_repayment) - sum(debt_incurred)` minus the `rounding_adjustment`
 * rows with no lot (migration 0100 raising old debts to whole cents).
 *
 * Its own table rather than a column on `studios`, because both writers lock
 * it and `studios` is read on the way into every project — locking there would
 * queue a charge behind a rename.
 *
 * No `deleted_at`, which is the repository's soft-delete mandate waived with
 * its reason stated: hiding a debt row is the debt vanishing, and preventing
 * exactly that is why the table exists. What becomes of a debt when its studio
 * is deleted is a business decision, not a hidden row.
 *
 * The CHECK is added by hand in the migration, as `credit_lots`' are, because
 * a drizzle `check()` beside the column would be a second copy nothing
 * compares against the first.
 */
export const studioCreditDebts = pgTable(
  "studio_credit_debts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    // What is owed right now, never negative. CHECK in 0063.
    amount: numeric("amount", { precision: 20, scale: 6 })
      .default("0")
      .notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("studio_credit_debts_studio_id_idx").on(table.studioId),
  ],
);

/**
 * Credits reserved for work that has started and is not yet charged
 * (inner#1611, 0099). An admission counts the studio's purchases less its debt
 * less every hold still counted; the charge that settles the work releases its
 * hold in the same transaction. A hold stops counting at `expires_at` without
 * the row changing. The CHECKs live in the migration, as `credit_lots`' do.
 */
export const creditHolds = pgTable(
  "credit_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // The task id of the run held for. Used once.
    referenceId: varchar("reference_id", { length: 255 }).notNull(),
    // Never negative. CHECK in 0099.
    amount: numeric("amount", { precision: 20, scale: 6 }).notNull(),
    // 'held' | 'released'. CHECK in 0099.
    status: varchar("status", { length: 16 }).$type<"held" | "released">().default("held").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Set exactly when released. CHECK in 0099.
    releasedAt: timestamp("released_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("credit_holds_reference_id_idx").on(table.referenceId),
    index("credit_holds_studio_held_idx")
      .on(table.studioId, table.expiresAt)
      .where(sql`${table.status} = 'held'`),
  ],
);

// ── 8f. Credit charge requests (0121, inner#1617) ─────────────────────

export const creditChargeRequests = pgTable(
  "credit_charge_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // 'task' | 'timeline_execution' | 'operation'. CHECK in 0121.
    kind: varchar("kind", { length: 24 }).$type<"task" | "timeline_execution" | "operation">().notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // What the settlement's ledger rows carry as their reference.
    referenceId: varchar("reference_id", { length: 255 }).notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
    // The studio the charge is counted against (0128, inner#1968): backfilled
    // from the project, and written on every new request that has a project. The
    // monthly spend limits sum spending by it; which studio pays still follows
    // the project.
    studioId: uuid("studio_id").references(() => studios.id, { onDelete: "restrict" }),
    // Above zero. CHECK in 0121.
    amount: numeric("amount", { precision: 20, scale: 6 }).notNull(),
    description: text("description"),
    model: varchar("model", { length: 100 }),
    provider: varchar("provider", { length: 50 }),
    tokensUsed: integer("tokens_used"),
    // The credit hold the settlement releases, if any.
    releaseHold: varchar("release_hold", { length: 255 }),
    // 'pending' | 'settled'. CHECK in 0121.
    status: varchar("status", { length: 16 }).$type<"pending" | "settled">().default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    // Set exactly when settled. CHECK in 0121.
    settledAt: timestamp("settled_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("credit_charge_requests_key_idx").on(table.kind, table.actorUserId, table.referenceId),
    index("credit_charge_requests_pending_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} = 'pending'`),
    index("credit_charge_requests_studio_created_idx").on(table.studioId, table.createdAt),
    index("credit_charge_requests_release_hold_idx")
      .on(table.releaseHold)
      .where(sql`${table.status} = 'pending' AND ${table.releaseHold} IS NOT NULL`),
  ],
);

// ── 8g. Spend limits (0128, inner#1968) ──────────────────────────────

/** A studio's monthly spend limits: the per-member default and the studio total. Null means not set. */
export const studioSpendLimits = pgTable("studio_spend_limits", {
  studioId: uuid("studio_id").primaryKey().references(() => studios.id, { onDelete: "restrict" }),
  memberDefaultCredits: numeric("member_default_credits", { precision: 20, scale: 6 }),
  studioMonthlyCredits: numeric("studio_monthly_credits", { precision: 20, scale: 6 }),
  updatedByUserId: uuid("updated_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/** One member's monthly spend limit in a studio, overriding the default; null means unlimited. */
export const studioMemberSpendLimits = pgTable(
  "studio_member_spend_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id").notNull().references(() => studios.id, { onDelete: "restrict" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    monthlyCredits: numeric("monthly_credits", { precision: 20, scale: 6 }),
    updatedByUserId: uuid("updated_by_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("studio_member_spend_limits_live_key")
      .on(table.studioId, table.userId)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

// ── 9. Conversation Memories ─────────────────────────────────────────

export const conversationMemories = pgTable(
  "conversation_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "restrict" }),
    content: text("content").default("").notNull(),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("conv_memories_conv_id_idx").on(table.conversationId),
  ],
);

// ── 10. Memory History Entries ───────────────────────────────────────

export const memoryHistoryEntries = pgTable(
  "memory_history_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "restrict" }),
    entry: text("entry").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("mem_history_conv_id_idx").on(table.conversationId),
  ],
);

// ── 11. Project Memories ─────────────────────────────────────────────

/**
 * The block of memory each member's agent kept about one project before
 * memory entries (#1363). Migration 0115 copied every row into
 * `agent_memories` word for word; nothing reads or writes this table now, and
 * it stays as that migration's source.
 */
export const projectMemories = pgTable(
  "project_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    content: text("content").default("").notNull(),
    version: integer("version").default(1).notNull(),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("project_memories_user_project_idx").on(
      table.userId,
      table.projectId,
    ),
  ],
);

// ── 11b. Agent Memories ──────────────────────────────────────────────

/**
 * The Agent's memory, one fact per row (0114, #1363).
 *
 * A row with no conversation belongs to the member's Project and is read in
 * every conversation of theirs there; a row with one belongs to that
 * conversation alone. `origin` says who wrote it: the Agent through its
 * memory tools, a consolidation, or the migration that carried each earlier
 * block of memory over word for word. The scope rule (a conversation or a
 * Project, at least one) and the three origins are CHECK constraints written
 * in 0114 only.
 */
export const agentMemories = pgTable(
  "agent_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "restrict" }),
    sourceConversationId: uuid("source_conversation_id").references(() => conversations.id, {
      onDelete: "restrict",
    }),
    title: varchar("title", { length: 200 }).notNull(),
    content: text("content").notNull(),
    origin: varchar("origin", { length: 20 }).notNull(),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("agent_memories_project_idx")
      .on(table.userId, table.projectId, desc(table.updatedAt))
      .where(sql`${table.deletedAt} IS NULL AND ${table.conversationId} IS NULL`),
    index("agent_memories_conversation_idx")
      .on(table.conversationId, desc(table.updatedAt))
      .where(sql`${table.deletedAt} IS NULL AND ${table.conversationId} IS NOT NULL`),
  ],
);

/**
 * A Project's instructions for the Agent (0122, #1400): one row per Project,
 * sent at the end of the system prompt on every request there. Clearing sets
 * `deleted_at`; a later save brings the same row back.
 */
export const projectAgentInstructions = pgTable("project_agent_instructions", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "restrict" }),
  content: text("content").notNull(),
  updatedByUserId: uuid("updated_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/**
 * One Timeline execution the user accepted (0119, inner#1711).
 *
 * `status` moves only through `timelineExecutionRepo.transition`; `fence`
 * names the attempt allowed to finish it and `billed_at` lets it be charged
 * at most once. `space_id` has no foreign key, as with `tasks.space_id`. The
 * kind, engine, status and phase CHECKs are written in 0119 only; the index
 * declarations below mirror 0119, which is what runs.
 */
export const timelineExecutions = pgTable(
  "timeline_executions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    spaceId: uuid("space_id").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    admittedAccessVersion: integer("admitted_access_version").default(0).notNull(),
    kind: text("kind").notNull(),
    actionId: text("action_id").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    inputHash: text("input_hash").notNull(),
    /** Empty for an export, which calls no model (0133, #1490). */
    engine: text("engine"),
    /** `awaiting_landing` is held only by rows written before #1490 (0133). */
    status: text("status").notNull().default("queued"),
    /** Where it was asked for: `web_animation_space`, or `timeline` before #1490 (0133). */
    origin: text("origin").notNull(),
    phase: text("phase"),
    /** How far a running export's render got, as a whole percent (0133, #1490). */
    progress: smallint("progress"),
    steps: jsonb("steps").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    attempt: integer("attempt").notNull().default(0),
    fence: uuid("fence"),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    resultSourceVersionId: uuid("result_source_version_id"),
    /** An export's registered video (0133, #1490). */
    resultAssetId: uuid("result_asset_id").references(() => studioAssets.id, { onDelete: "restrict" }),
    failureReason: text("failure_reason"),
    /** The upstream a failure of the payer's own key names (0131, inner#1953); null for any other failure. */
    failureUpstream: text("failure_upstream"),
    /** Why that upstream refused the payer's own key (0131, inner#1953); null for any other failure. */
    failureKeyReason: text("failure_key_reason"),
    billedCredits: numeric("billed_credits"),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    /** The account key row its language-model calls run on (0131, inner#1953); null is the deployment's keys. */
    llmKeyId: uuid("llm_key_id").references(() => accountProviderKeys.id, { onDelete: "restrict" }),
    /** First time the running-task gate held this execution back (inner#1968). */
    slotWaitSince: timestamp("slot_wait_since", { withTimezone: true }),
    /** When the gate last judged it. */
    slotCheckedAt: timestamp("slot_checked_at", { withTimezone: true }),
    /** The limit the gate used at that judgement. */
    slotWaitLimit: integer("slot_wait_limit"),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("timeline_executions_action_idx")
      .on(table.projectId, table.spaceId, table.actionId)
      .where(sql`${table.deletedAt} IS NULL`),
    index("timeline_executions_space_idx")
      .on(table.projectId, table.spaceId, table.status, desc(table.createdAt))
      .where(sql`${table.deletedAt} IS NULL`),
    index("timeline_executions_actor_running_idx")
      .on(table.actorUserId, table.deadlineAt)
      .where(sql`${table.status} IN ('running', 'cancelling')`),
    index("timeline_executions_actor_slot_wait_idx")
      .on(table.actorUserId, table.slotWaitLimit, table.createdAt)
      .where(sql`${table.status} = 'queued' AND ${table.slotWaitSince} IS NOT NULL`),
    index("timeline_executions_open_idx")
      .on(table.createdAt)
      .where(sql`${table.deletedAt} IS NULL AND ${table.status} IN ('awaiting_landing', 'queued', 'running', 'cancelling')`),
    index("timeline_executions_space_order_idx")
      .on(table.spaceId, desc(table.createdAt), desc(table.id))
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("timeline_executions_export_source_idx")
      .on(table.projectId, table.spaceId, sql`(${table.input}->>'sourceVersionId')`)
      .where(sql`${table.kind} = 'web_animation_export' AND ${table.status} NOT IN ('failed', 'cancelled', 'expired') AND ${table.deletedAt} IS NULL`),
  ],
);

/**
 * The immutable source version a web-animation execution produced (0120, inner#1711).
 *
 * At most one per execution: every settlement of the same terminal report
 * lands on the row the first wrote. Insert-only, so `created_at` alone.
 */
export const timelineWebAnimationSources = pgTable(
  "timeline_web_animation_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    executionId: uuid("execution_id")
      .notNull()
      .unique("timeline_web_animation_sources_execution_id_key")
      .references(() => timelineExecutions.id, { onDelete: "restrict" }),
    packageKey: text("package_key").notNull(),
    manifestKey: text("manifest_key").notNull(),
    packageSha256: text("package_sha256").notNull(),
    packageBytes: bigint("package_bytes", { mode: "number" }).notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    runtimeVersion: text("runtime_version").notNull(),
    fontSetVersion: integer("font_set_version").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    fpsNum: integer("fps_num").notNull(),
    fpsDen: integer("fps_den").notNull(),
    durationFrames: integer("duration_frames").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
);

/**
 * A snapshot a user keeps of a document Space's body (0124, inner#1129).
 *
 * `content` is the editor's ProseMirror JSON with comment marks, so a restore
 * puts comments back where they stood. `space_id` has no foreign key: Spaces
 * live in Yjs. The list index is declared in 0124, which is what runs.
 */
export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    spaceId: uuid("space_id").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: text("name"),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    schemaVersion: text("schema_version").notNull(),
    contentBytes: integer("content_bytes").notNull(),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByUserId: uuid("deleted_by_user_id").references(() => users.id, { onDelete: "restrict" }),
  },
  (table) => [
    index("document_versions_space_list_idx")
      .on(table.projectId, table.spaceId, table.createdAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

/**
 * Which Projects may resolve and preview an execution's result (0120, inner#1711).
 *
 * One live row per execution and Project; duplicating a Project copies every
 * live row of its source.
 */
export const timelineExecutionGrants = pgTable(
  "timeline_execution_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => timelineExecutions.id, { onDelete: "restrict" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    /** Its execution's creation time and origin, copied on insert so a Project's list reads in order (0133, #1490). */
    executionCreatedAt: timestamp("execution_created_at", { withTimezone: true }).notNull(),
    executionOrigin: text("execution_origin").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("timeline_execution_grants_order_idx")
      .on(table.projectId, desc(table.executionCreatedAt), desc(table.executionId))
      .where(sql`${table.deletedAt} IS NULL`),
    index("timeline_execution_grants_origin_order_idx")
      .on(table.projectId, table.executionOrigin, desc(table.executionCreatedAt), desc(table.executionId))
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("timeline_execution_grants_live_idx")
      .on(table.executionId, table.projectId)
      .where(sql`${table.deletedAt} IS NULL`),
    index("timeline_execution_grants_project_idx")
      .on(table.projectId)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

// ── 12. Project Memory Entries ───────────────────────────────────────

export const projectMemoryEntries = pgTable(
  "project_memory_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    content: text("content").notNull(),
    sourceConversationId: uuid("source_conversation_id").references(
      () => conversations.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("project_mem_entries_project_id_idx").on(table.projectId),
  ],
);

// ── 17. Yjs Documents ────────────────────────────────────────────────
//
// MOVED: the `yjs_documents` table now lives in its own database +
// schema file `@core/db/yjs-schema.ts` (see `yjsDb` in client.ts). It is
// migrated by the independent `migrations-yjs/` set, not the business
// migrations here. The business DB drops its abandoned copy (migration
// 0022). The query repository lives in `@breatic/collab`.

// ── 17.1 Project Lifecycle Outbox ────────────────────────────────────
//
// Transactional outbox bridging the business DB to the separate yjs DB.
// Since the two databases cannot share a transaction, a project duplicate /
// archive / restore writes one command row HERE inside the same business tx (so
// the command's existence is atomic with the business write). A relay
// loop forwards unsent rows to the `project-lifecycle` Redis Stream;
// collab consumes them and performs the yjs-DB side idempotently. Rows
// are retained (sent_at stamped) as an audit trail, never deleted —
// hence no deleted_at (this is an internal command queue, not a business
// entity); append + mark-sent only.
export const projectLifecycleOutbox = pgTable(
  "project_lifecycle_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Discriminator: "project:duplicated" | "project:archived" |
    // "project:restored" (see @breatic/shared ProjectLifecycleEvent).
    kind: text("kind").notNull(),
    // Full ProjectLifecycleEvent payload (projectId / sourceId+newId / ts).
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // NULL until the relay has forwarded the row to the stream.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Relay attempt counter (incremented on each forward attempt).
    attempts: integer("attempts").notNull().default(0),
  },
  (table) => [
    // Rows are retained after send, so the relay's "unsent" scan must
    // stay cheap as the table grows — a partial index over just the
    // unsent rows keeps it index-only.
    index("project_lifecycle_outbox_unsent_idx")
      .on(table.createdAt)
      .where(sql`${table.sentAt} IS NULL`),
  ],
);

/**
 * One write the billing service asked of the product, claimed in the same
 * transaction as the write and holding its answer, so a repeat of the key
 * replays it (inner#1993 §3.3). The status CHECK lives in 0131.
 */
export const commerceRequests = pgTable("commerce_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  kind: text("kind").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  status: text("status").$type<"applied" | "refused">().notNull(),
  answer: jsonb("answer").$type<unknown>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Events for the billing service, appended in the business transaction and
 * sent by the relay (inner#1993 §5.1). `id` is the delivery id the receiver
 * keys on; `seq` orders the rows of one aggregate.
 */
export const commerceOutbox = pgTable(
  "commerce_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seq: bigint("seq", { mode: "bigint" }).generatedAlwaysAsIdentity().notNull().unique(),
    aggregateKey: text("aggregate_key").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    index("commerce_outbox_unsent_idx").on(table.aggregateKey, table.seq).where(sql`${table.sentAt} IS NULL`),
  ],
);

/** Outbox rows given up for good (refused, answered `permanent_failure`, or out of attempts), kept for a person to look at and requeue. */
export const commerceOutboxDeadLetters = pgTable("commerce_outbox_dead_letters", {
  id: uuid("id").primaryKey(),
  seq: bigint("seq", { mode: "bigint" }).notNull().unique(),
  aggregateKey: text("aggregate_key").notNull(),
  type: text("type").notNull(),
  payload: jsonb("payload").$type<unknown>().notNull(),
  attempts: integer("attempts").notNull(),
  lastError: text("last_error"),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  failedAt: timestamp("failed_at", { withTimezone: true }).defaultNow().notNull(),
  /** When it was last put back into the outbox; a requeue by reason skips it then. */
  requeuedAt: timestamp("requeued_at", { withTimezone: true }),
});

// ── Notifications ──────────────────────────────────────────────────
//
// Per-user inbox for role-upgrade requests / approvals + studio / project
// invite-confirm events. PG is the source of truth; collab broadcasts a
// stateless invalidate signal to attached clients so the React Query cache
// refetches via REST.
//
// Design: see `access-permission design (2026-05-28)` § 7.
// per-user private + cross-project + offline catchup → PG, not Yjs.

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /**
     * Notification type. Allowed values (CHECK enforced at SQL level):
     * - 'access.role_upgrade_request' - viewer or commenter asks owner for editor role
     * - 'access.role_upgrade_approved' - owner approved the requester's request
     * - 'access.role_upgrade_rejected' - owner rejected the requester's request
     * - 'studio.transfer_request' - admin asks the user to take admin (TTL)
     * - 'studio.transfer_approved' - user accepted; old admin is notified
     * - 'studio.invite_request' - admin invites the user to a studio (TTL; answered on the decision page)
     * - 'studio.invite_accepted' - invitee accepted; the inviting admin is notified
     * - 'project.invite_request' - owner invites the user to a project (TTL; answered on the decision page)
     * - 'project.invite_accepted' - invitee accepted; the inviting owner is notified
     * - 'project.transfer_request' - owner asks the user to take the project (TTL) (0039)
     * - 'project.transfer_approved' - user accepted; the old owner is notified (0039)
     * - 'project.join_request' - a studio member asks the owner to join a project (TTL) (0082)
     * - 'project.join_approved' - the owner let the requester in (0082)
     * - 'project.join_rejected' - the owner turned the request down (0082)
     * - 'membership.ended' - the account fell back to the free tier (0056)
     * - 'membership.expiring' - a prepaid term ends within the reminder window (0164)
     * - 'membership.renewing' - an automatic membership charge is coming (0167)
     * - 'membership.subscription_settled' - event-time subscription and entitlement facts
     * - 'membership.upgrade_incomplete' - an upgrade's invoice went unpaid (0056)
     * - 'storage.quota_exceeded' - the admin's account is out of storage, met
     *   by a write or by an entry that asked first (0060)
     * - 'credit.refund_completed' / 'credit.refund_rejected' / 'credit.refund_restored' -
     *   a credit-pack refund's outcome for the buyer (0094)
     * - 'annotation.mention' / 'annotation.reply' - someone mentioned the user in an
     *   annotation, or replied to one the user is part of (0160)
     */
    type: varchar("type", { length: 64 }).notNull(),
    /**
     * Type-specific payload. Examples:
     * - role_upgrade_request: { requesterUserId, projectName, requestedRole, message? }
     * - role_upgrade_approved/rejected: { projectName, newRole? }
     */
    payload: jsonb("payload").notNull(),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    readAt: timestamp("read_at", { withTimezone: true }),
    /**
     * Actionable-notification deadline — the decision window from
     * `config/limits.yaml`, stamped when the row is created. null means no
     * deadline: informational notices never carry one, and neither do
     * actionable rows created before the window covered their flow (nothing
     * migrates those, so they stay decidable for good). Expired actionable
     * rows are filtered out of the unread list / count.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    // Hot index for BellMenu (unread list per user, newest first).
    index("notifications_user_unread_idx").on(
      table.userId,
      table.createdAt,
      table.readAt,
      table.deletedAt,
    ),
    // The deadline sweep's window across every user (#1580).
    index("notifications_expires_at_idx")
      .on(table.expiresAt)
      .where(sql`${table.expiresAt} IS NOT NULL AND ${table.deletedAt} IS NULL`),
  ],
);

// ── Studio Invitations (invite-confirm handshake, 2026-06-14) ─────────
//
// Pending studio-member invitations. A studio invite no longer takes effect
// immediately: the admin creates a `pending` row here, the invitee confirms
// via the bell notification or an email link, and ONLY THEN is a
// `studio_members` row written. Keeping pending invites in their OWN table
// (not a `status` column on `studio_members`) means `studio_members` stays
// "active members only" — studio auth / member-list / member-count queries
// need zero status filter, and a pending invitee can never be mistaken for a
// real member (the rejected-by-design rationale, DD §2). `status` flows pending
// → accepted | declined | revoked | failed (append-only lifecycle; rows are
// soft-deleted only). A pending invite that times out keeps `status = 'pending'`
// until it is reaped to `failed` with reason `expired`: the `one_pending` partial index ignores
// `expires_at`, so re-invite (`expireStalePending`) flips the stale row before
// taking the slot (#1769). All FKs are `onDelete: restrict` except
// `notification_id` (`set null` — the bell row may be GC'd). One LIVE pending
// invite per (studio, invitee) is enforced by a partial unique index in the
// migration. See the studio invite-confirmation DD (2026-06-14).

export const studioInvitations = pgTable(
  "studio_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    invitedUserId: uuid("invited_user_id")
      .references(() => users.id, { onDelete: "restrict" }),
    /** Normalized recipient address until a verified account claims the invite. */
    invitedEmail: varchar("invited_email", { length: 320 }),
    /** Starts the recipient decision window after email verification. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** Granted studio role — 'maintainer' | 'guest' (admin is never invited). */
    role: varchar("role", { length: 16 }).notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Lifecycle: 'pending' | 'accepted' | 'declined' | 'failed' | 'revoked'. */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    /**
     * The bell notification that surfaces this invite, so settling it can mark
     * that row read in the same transaction — whether the recipient answered
     * on the decision page or the sender revoked the invite. Nothing is
     * answered in the bell itself any more, so without this the row would
     * linger after the fact. Null when no notification was created, and
     * `set null` if the notice is GC'd.
     */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Invite times out after this; expired pendings self-void in queries. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Names this request in the `/decision?token=` link. Minted when the
     * request is filed and never rotated, so the LINK stays valid for as long
     * as the row exists — what expires is the request, not the URL. Shared by
     * both channels that can reach the request: the email and the bell entry.
     */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    check("studio_invitations_invitee_one_of", sql`(${table.invitedUserId} IS NULL) <> (${table.invitedEmail} IS NULL)`),
    uniqueIndex("studio_invitations_share_token_key").on(table.shareToken),
    index("studio_invitations_studio_id_idx").on(
      table.studioId,
      table.deletedAt,
    ),
    index("studio_invitations_invited_user_id_idx").on(table.invitedUserId),
    // One LIVE pending invite per (studio, invitee) is enforced by a partial
    // unique index (`studio_invitations_one_pending`) in the migration —
    // Drizzle's table builder does not emit partial unique indexes.
  ],
);

// ── Project Invitations (invite-confirm handshake, 2026-06-18) ────────
//
// Pending project-member invitations — the direct mirror of
// `studio_invitations` for the project membership layer (#1337). A project
// invite no longer takes effect immediately (the old `share_links` model let a
// link consumer join on click, with no decline state and no invitee-side
// handshake): the inviter creates a `pending` row here, the invitee confirms
// via the bell notification or an email link, and ONLY THEN is a
// `project_members` row written. Keeping pending invites in their OWN table
// (not a `status` column on `project_members`) means `project_members` stays
// "active members only" — project auth (`loadProjectRole`) / member-list /
// member-count queries need zero status filter, and a pending invitee can never
// be mistaken for a real member. `status` flows pending → accepted | declined |
// revoked | failed (append-only lifecycle; rows are soft-deleted only). A
// pending invite that times out keeps `status = 'pending'` until it is reaped to
// `failed` with reason `expired`: the `one_pending` partial index ignores `expires_at`, so re-invite
// (`expireStalePending`) flips the stale row before taking the slot (#1769). All
// FKs are `onDelete: restrict` except `notification_id` (`set null` — the bell
// row may be GC'd). The granted `role` is `editor` | `commenter` | `viewer` only (never
// `owner` — owner is granted at project creation / transfer, never invited). One
// LIVE pending invite per (project, invitee) is enforced by a partial unique
// index in the migration. See the project-invite parity spec (2026-06-18).

export const projectInvitations = pgTable(
  "project_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    invitedUserId: uuid("invited_user_id")
      .references(() => users.id, { onDelete: "restrict" }),
    /** Normalized recipient address until a verified account claims the invite. */
    invitedEmail: varchar("invited_email", { length: 320 }),
    /** Starts the recipient decision window after email verification. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** Granted project role — 'editor' | 'commenter' | 'viewer' (owner is never invited). */
    role: varchar("role", { length: 16 }).notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Lifecycle: 'pending' | 'accepted' | 'declined' | 'failed' | 'revoked'. */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    /**
     * The bell notification that surfaces this invite, so settling it can mark
     * that row read in the same transaction — whether the recipient answered
     * on the decision page or the sender revoked the invite. Nothing is
     * answered in the bell itself any more, so without this the row would
     * linger after the fact. Null when no notification was created, and
     * `set null` if the notice is GC'd.
     */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Invite times out after this; expired pendings self-void in queries. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Names this request in the `/decision?token=` link. Minted when the
     * request is filed and never rotated, so the LINK stays valid for as long
     * as the row exists — what expires is the request, not the URL. Shared by
     * both channels that can reach the request: the email and the bell entry.
     */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    check("project_invitations_invitee_one_of", sql`(${table.invitedUserId} IS NULL) <> (${table.invitedEmail} IS NULL)`),
    uniqueIndex("project_invitations_share_token_key").on(table.shareToken),
    index("project_invitations_project_id_idx").on(
      table.projectId,
      table.deletedAt,
    ),
    index("project_invitations_invited_user_id_idx").on(table.invitedUserId),
    // One LIVE pending invite per (project, invitee) is enforced by a partial
    // unique index (`project_invitations_one_pending`) in the migration —
    // Drizzle's table builder does not emit partial unique indexes.
  ],
);

// ── Deferred-decision requests (2026-07-31) ──────────────────────────
//
// Role upgrades, project transfers and studio transfers: three flows where
// someone asks and someone else answers later. They used to live as rows in
// `notifications`, a table built to ANNOUNCE things — it has `read_at` and
// nothing else: no status, no uniqueness, no expiry. So all three inherited
// the same three defects: a request could never time out, the same person
// could file it any number of times, and "already decided" was indistinguishable
// from "already read". The two invite flows above own tables and consequently
// have all three; these three owned nothing and kept breaking.
//
// They are modelled on `studio_invitations` / `project_invitations` on purpose —
// same lifecycle shape, same partial-unique-index trick, same reaping rule:
//
//   - `status` is append-only through the lifecycle; rows are soft-deleted only.
//   - A timed-out row KEEPS `status = 'pending'` and holds its uniqueness slot
//     until something flips it. A partial index predicate must be immutable, so
//     it cannot reference `now()` — the create path fails stale pendings as
//     `expired` before inserting, exactly as `expireStalePending` does (#1769).
//   - All FKs are `onDelete: restrict` except `notification_id` (`set null` —
//     the bell row may be GC'd).
//
// Uniqueness GRAIN differs by table and is deliberate: a role upgrade is one
// live request per (project, requester), so two requesters may each ask; a
// transfer is one live request per CONTAINER, since a project has exactly one
// owner and can never be offered to two people at once. All three partial
// unique indexes live in the migration.

export const roleUpgradeRequests = pgTable(
  "role_upgrade_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    requesterUserId: uuid("requester_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Role being asked for — 'editor'. */
    requestedRole: varchar("requested_role", { length: 16 }).notNull(),
    /**
     * The role the requester held when asking: 'viewer' | 'commenter' (CHECK
     * in 0162). Approval writes the new role only while they still hold it.
     */
    fromRole: varchar("from_role", { length: 16 }).$type<"viewer" | "commenter">().notNull(),
    /** Optional note the requester wrote for the decider. */
    message: text("message"),
    /**
     * Lifecycle: 'pending' | 'approved' | 'rejected' | 'failed' | 'cancelled'.
     * 'approved' / 'rejected' rather than the transfers' 'accepted' /
     * 'declined': an upgrade is decided FOR you, a transfer is one you accept.
     */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    /** Who decided. Null while pending, and stays null when the request fails or is cancelled. */
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /**
     * The bell notification that surfaces this request, so deciding / cancelling
     * / reaping can mark it read in the same transaction — the bell entry then
     * disappears with the request instead of outliving it.
     */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Request times out after this; the decision path refuses expired rows. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Names this request in the `/decision?token=` link. Minted when the
     * request is filed and never rotated, so the LINK stays valid for as long
     * as the row exists — what expires is the request, not the URL. Shared by
     * both channels that can reach the request: the email and the bell entry.
     */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("role_upgrade_requests_share_token_key").on(table.shareToken),
    index("role_upgrade_requests_project_id_idx").on(
      table.projectId,
      table.deletedAt,
    ),
    index("role_upgrade_requests_requester_user_id_idx").on(
      table.requesterUserId,
    ),
    // One LIVE pending request per (project, requester) is enforced by a partial
    // unique index (`role_upgrade_requests_one_pending`) in the migration.
  ],
);

/**
 * A studio member who is not on a project asks its owner to let them in (#96).
 *
 * Mirrors `role_upgrade_requests`. The requester asks for membership, not for
 * a role: the owner picks viewer, commenter or editor when approving, and that
 * choice is `granted_role`, set exactly when `status = 'approved'` (CHECK in
 * 0082, commenter added in 0161). One
 * live pending request per (project, requester) is the partial unique index
 * `project_join_requests_one_pending` in the migration.
 */
export const projectJoinRequests = pgTable(
  "project_join_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    requesterUserId: uuid("requester_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Optional note the requester wrote for the owner. */
    message: text("message"),
    /** Lifecycle: 'pending' | 'approved' | 'rejected' | 'failed' | 'cancelled'. */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    /** The role the owner granted: 'viewer' | 'commenter' | 'editor'; non-null iff approved. */
    grantedRole: varchar("granted_role", { length: 16 }),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /**
     * The owner's bell entry for this request. It follows the owner: an owner
     * change retires it and points this column at the new owner's entry.
     */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Names this request in the `/decision?token=` link; never rotated. */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("project_join_requests_share_token_key").on(table.shareToken),
    index("project_join_requests_project_id_idx").on(
      table.projectId,
      table.deletedAt,
    ),
    index("project_join_requests_requester_user_id_idx").on(
      table.requesterUserId,
    ),
  ],
);

export const projectTransfers = pgTable(
  "project_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    /** The current owner, offering the project away. */
    fromUserId: uuid("from_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** The member being offered ownership. */
    toUserId: uuid("to_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Lifecycle: 'pending' | 'accepted' | 'declined' | 'failed' | 'cancelled'. */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Bell row for the recipient; marked read in the deciding transaction. */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Offer times out after this; the decision path refuses expired rows. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Names this request in the `/decision?token=` link. Minted when the
     * request is filed and never rotated, so the LINK stays valid for as long
     * as the row exists — what expires is the request, not the URL. Shared by
     * both channels that can reach the request: the email and the bell entry.
     */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("project_transfers_share_token_key").on(table.shareToken),
    index("project_transfers_project_id_idx").on(
      table.projectId,
      table.deletedAt,
    ),
    index("project_transfers_to_user_id_idx").on(table.toUserId),
    // One LIVE pending transfer per PROJECT (not per recipient) is enforced by a
    // partial unique index (`project_transfers_one_pending`) in the migration.
  ],
);

export const studioTransfers = pgTable(
  "studio_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    /** The current admin, offering the studio away. */
    fromUserId: uuid("from_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** The member being offered adminship. */
    toUserId: uuid("to_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Lifecycle: 'pending' | 'accepted' | 'declined' | 'failed' | 'cancelled'. */
    status: varchar("status", { length: 16 }).notNull(),
    /**
     * Why a `failed` request ended: 'expired' (nobody answered before its
     * deadline) or 'invalidated' (what it was about stopped holding). Null on
     * every other status (CHECK in 0098).
     */
    failedReason: varchar("failed_reason", { length: 16 }).$type<RequestFailedReason>(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Bell row for the recipient; marked read in the deciding transaction. */
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Offer times out after this; the decision path refuses expired rows. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Names this request in the `/decision?token=` link. Minted when the
     * request is filed and never rotated, so the LINK stays valid for as long
     * as the row exists — what expires is the request, not the URL. Shared by
     * both channels that can reach the request: the email and the bell entry.
     */
    shareToken: varchar("share_token", { length: 64 }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("studio_transfers_share_token_key").on(table.shareToken),
    index("studio_transfers_studio_id_idx").on(table.studioId, table.deletedAt),
    index("studio_transfers_to_user_id_idx").on(table.toUserId),
    // One LIVE pending transfer per STUDIO (not per recipient) is enforced by a
    // partial unique index (`studio_transfers_one_pending`) in the migration.
  ],
);

// ── Project Activities ───────────────────────────────────────────────
//
// Unified project activity feed (ADR 2026-07-04 project-activity-feed):
// asset uploads/deletes, generation outcomes, space lifecycle, member
// changes - one append-only table replacing the meta-doc
// `projectMessages` Y.Array (retired; a CRDT array never shrinks, so a
// high-frequency feed there would bloat the meta doc irreversibly).
//
// APPEND-ONLY: no deleted_at / updated_at (same exemption as
// project_lifecycle_outbox - immutable audit log, not a business
// entity). The single mutable column is `restored`, consumed by
// space:restore to mark a space:deleted row's snapshot as used.
// Written by server (assets, members), worker (generation) and collab
// (space lifecycle) through the core-owned repo.

export const projectActivities = pgTable(
  "project_activities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    /**
     * Pointer to the acting user (display name resolved by a users join
     * at read time so renames propagate retroactively). Null for
     * system-originated rows (e.g. lazy-seed bootstrap entries).
     */
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    /**
     * Event type. Allowed values (CHECK enforced at SQL level, 0034):
     * asset:uploaded | asset:deleted | generation:succeeded |
     * generation:failed | space:created | space:deleted |
     * space:restored | space:locked | space:unlocked | space:renamed |
     * member:joined | member:removed | member:role-changed |
     * member:ownership-transferred
     */
    type: varchar("type", { length: 64 }).notNull(),
    spaceId: uuid("space_id"),
    nodeId: uuid("node_id"),
    /**
     * Generation idempotency key - one activity row per task even when
     * BullMQ redelivers a billed job and worker Stage 4 re-runs
     * (partial UNIQUE in migration 0034; INSERT .. ON CONFLICT DO
     * NOTHING). Null for non-generation rows and frontend-executed
     * mini-tools (which have no task).
     */
    taskId: uuid("task_id"),
    /**
     * Type-specific payload. Shapes (zod-validated in the shared package):
     * - asset:uploaded/deleted: { fileUrl, kind }
     * - generation:*: { source, toolName?, model?, outputCount?,
     *   executedOn?, errorMessage? }
     * - space:deleted: { spaceName, spaceSnapshot } (snapshot rebuilds
     *   the meta directory entry on restore)
     * - space:renamed: { spaceName, oldSpaceName }
     * - member:*: { role?, previousRole? }
     */
    payload: jsonb("payload").notNull(),
    /**
     * Restore-consumption marker, meaningful only on space:deleted rows
     * (space:restore flips it so the same snapshot is never consumed
     * twice). Always false on every other type.
     */
    restored: boolean("restored").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Soft-delete, per the project-wide "soft delete only" rule; rows are
    // never user-deleted. Feed queries filter deleted_at IS NULL.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // Hot feed index for keyset pagination (partial on live rows):
    // WHERE project_id = ? AND deleted_at IS NULL AND (created_at, id) < (?, ?)
    // ORDER BY created_at DESC, id DESC.
    index("project_activities_feed_idx")
      .on(table.projectId, table.createdAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    // The task_id partial UNIQUE lives in migration 0034 (Drizzle's
    // builder does not emit partial unique indexes - same note as
    // project_invitations).
  ],
);

// ── Studio assets ────────────────────────────────────────────────────
//
// Physical asset registry (spec 2026-07-04-asset-layer-v1). One row per
// unique stored object PER STUDIO: the same bytes uploaded twice inside
// one studio dedup to one row (within-studio dedup); across studios they
// are independent rows (each studio owns its own physical copy). The
// content hash is a DEDUP COLUMN ONLY - it never enters the storage key
// or URL (those stay random + unguessable; a content-hash URL would be a
// content-existence oracle). Registration happens off the canvas hot
// path (server /assets/uploaded handshake + worker generation Stage 4),
// never on Yjs node edits.
//
// V1 has no delete flow (assets accumulate); `deleted_at` is reserved
// for a future GDPR deletion flow.

export const studioAssets = pgTable(
  "studio_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Owner studio (storage usage + dedup scope). */
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    /**
     * sha256 hex of the bytes as received - the dedup key (never in the URL).
     * A picture turned upright keeps the received bytes' hash, not its upright
     * copy's (inner#1367).
     */
    contentHash: varchar("content_hash", { length: 64 }).notNull(),
    /**
     * Random storage key (unchanged format; NOT the hash). A picture turned
     * upright is filed under its upright copy's key, `uprightKeyFor` of the
     * ticket's; the received bytes stay at the key without `_upright`.
     */
    storageKey: text("storage_key").notNull(),
    /** Public URL (adapter.publicUrl(key)) - the value embedded in Yjs. */
    fileUrl: text("file_url").notNull(),
    /** Byte size as the ingest Worker measured what it wrote. */
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    /** image | video | audio | document | file (`detectAssetKind`). */
    kind: varchar("kind", { length: 20 }).notNull(),
    /**
     * What the media container reports about these bytes (#209): pixel
     * dimensions and running time, read when they are stored.
     *
     * All three are nullable because no medium carries all three — audio has
     * no dimensions, a still image has no duration — and because a read can
     * fail: the row then owes one (`mediaReadDueAt`) that fills them later, and
     * until then the node measures the loaded media itself.
     *
     * Dimensions come off the first video stream that is not attached album
     * art; duration comes off the container format (`pickMediaMetadata`).
     */
    width: integer("width"),
    height: integer("height"),
    /**
     * Fractional: ffprobe answers 5.043265, and rounding to whole seconds
     * would make a five-second clip and a five-and-a-bit one the same row.
     * Milliseconds are as fine as any reader needs.
     */
    durationSeconds: numeric("duration_seconds", {
      precision: 12,
      scale: 3,
      mode: "number",
    }),
    /**
     * 'ai' (worker-generated) | 'upload' (user upload) | 'cover' (#1826 §4.5:
     * a video's first-class cover asset — a normal row that counts toward
     * storage, kind judged from the cover itself) | 'project_cover' /
     * 'studio_avatar' / 'conversation_avatar' (a picture uploaded to be a
     * project's cover, a studio's avatar or an Agent's avatar, inner#2250) | 'agent' (a link the chat agent saved for the user,
     * inner#1315; usually a picture, but the row keeps whatever uploadable
     * type the link held). A dedup hit keeps the first uploader's value, so this
     * does not say what a row is used as. varchar, no schema change.
     */
    source: varchar("source", { length: 20 }).notNull(),
    /**
     * Who FIRST brought this content into the studio (#1839). Distinct from
     * `studioId`, which says who OWNS it: attribution follows the project's
     * studio for personal and team studios alike, so the producer is no
     * longer recoverable from the owner studio the way it was while a
     * personal-studio project attributed to the acting user's own studio.
     *
     * On a dedup HIT the existing row wins and keeps its original producer —
     * "who first brought it in" is the meaningful answer for storage
     * accounting, abuse triage and GDPR erasure. A later uploader of the same
     * bytes is not recorded here (their upload deduped away).
     */
    producedByUserId: uuid("produced_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /**
     * The generation task that produced an AI asset - links to cost via
     * tasks.billed_credits + credit_ledger.reference_id. Null for
     * uploads (user-supplied, no generation cost).
     */
    generationTaskId: uuid("generation_task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /**
     * A video's cover (#173). Only video rows ever carry one.
     *
     * Without this column the relationship exists nowhere: the cover used to
     * ride along in the upload report and was resolved on the spot, which
     * worked only because the browser sent a cover with every video. Once the
     * cover is produced server-side, a dedup hit against an existing video row
     * has nothing to read it from — the node comes back showing a video that
     * already has a cover, without it.
     *
     * Set on the insert, the cover being filed before the video. Null when no
     * frame could be cut or filed, which reads as "no cover" and shows the Film
     * icon; a later media read (inner#2379) or another upload of the same bytes
     * sets it then.
     */
    coverAssetId: uuid("cover_asset_id").references(
      (): AnyPgColumn => studioAssets.id,
      { onDelete: "restrict" },
    ),
    /**
     * When this object's media is to be read again (inner#2379), null when no
     * read is owed: it was read, holds nothing to read, or used all its reads.
     */
    mediaReadDueAt: timestamp("media_read_due_at", { withTimezone: true }),
    /** How many reads were asked for since the row came to owe one; back to 0 once it is read. */
    mediaReadAttempts: smallint("media_read_attempts").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    // Reserved for future GDPR / studio-deletion cascade; no V1 flow
    // writes it (assets are non-deletable in V1). No updated_at: the bytes a
    // row stands for never change (content_hash defines them).
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // Usage sum + management listing scoped to one studio (partial on
    // live rows).
    index("studio_assets_studio_idx")
      .on(table.studioId)
      .where(sql`${table.deletedAt} IS NULL`),
    // Reverse lookup by key (#1826, Gate-2 R9). `queueForReclaim` refuses to
    // enqueue a key that still has a live row, checking it inside the INSERT
    // (atomically); without this index that guard was a sequential scan on
    // every dedup-hit registration. NOT unique — dedup is keyed on content,
    // not on key, and one key may appear on a soft-deleted row plus its
    // replacement. Partial to match the guard's predicate exactly.
    index("studio_assets_storage_key_idx")
      .on(table.storageKey)
      .where(sql`${table.deletedAt} IS NULL`),
    // The media read sweep's "what is due" (inner#2379).
    index("studio_assets_media_read_due_idx")
      .on(table.mediaReadDueAt)
      .where(sql`${table.mediaReadDueAt} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    // The (studio_id, content_hash) partial UNIQUE (within-studio dedup
    // key, WHERE deleted_at IS NULL) lives in the migration - Drizzle's
    // builder does not emit partial unique indexes (same note as
    // project_activities / project_invitations).
  ],
);

/** Long-lived Project media membership, separate from upload credentials. */
export const projectAssetRefs = pgTable(
  "project_asset_refs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
    assetId: uuid("asset_id").notNull().references(() => studioAssets.id, { onDelete: "restrict" }),
    displayName: text("display_name"),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("project_asset_refs_live_key").on(table.projectId, table.assetId).where(sql`${table.deletedAt} IS NULL`),
    index("project_asset_refs_page_idx").on(table.projectId, table.createdAt.desc(), table.id.desc()).where(sql`${table.deletedAt} IS NULL`),
  ],
);

// The anti-spoof authority (#1826, design §2.2 / §3.2) that REPLACES the
// prefix-based isOwnedKey once storage keys drop their {userId}/{projectId}/
// prefix. /upload-ticket writes one grant row per issued storage key K (user +
// owner studio + declared content_hash + K) and signs a ticket naming that
// same key; the endpoint that finishes an upload at the ingest Worker
// re-checks it — it finds + INSERTs studio_assets + marks consumed exactly
// once (anti-replay).
//
// Everything the report's consequences are decided from is READ off this row
// rather than off what the Worker says: the owner studio, the node the bytes
// land on, and the space it lives in. The Worker knows only what the ticket told it
// and can prove none of it (#173, design §3.3).
//
// No deleted_at: a short-lived anti-spoof credential, not a project-scoped
// audit row — bound to (user, studio), never to a project, physically
// reclaimed by an OFFLINE GC sweep (design §7), like an outbox. No
// updated_at: append-only; consumed_at is a single-shot business marker.
export const uploadGrants = pgTable(
  "upload_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The user the ticket was issued to. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** The owner studio resolved server-side at ticket time (resolveOwnerStudioId). */
    studioId: uuid("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "restrict" }),
    /** The tenant-neutral storage key K the server minted (issued at most once). */
    storageKey: text("storage_key").notNull(),
    /**
     * Client-declared byte size — a ticket-time UX pre-check + downstream
     * quota-reservation hint ONLY; the authoritative upload-cap gate reads what
     * the Worker measured as it wrote, off the report (design §4.2), never
     * this.
     */
    declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
    /**
     * Completed — set exactly once. An ordinary upload sets it with its
     * studio_assets row (registration, AFTER the INSERT); a transfer
     * (inner#1006) sets it with none. Null while unconsumed. A consumed grant
     * no longer resolves as live.
     */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * Set when this grant died without its bytes ever becoming an asset — the
     * report said `aborted`, or the size came back over the cap. Kept apart
     * from `consumed_at` because the
     * two terminal states demand opposite handling: a consumed grant produced
     * an asset row, a voided one produced an object nobody owns.
     */
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    /**
     * The ledger row this grant's bytes registered as, written with
     * `consumed_at` — on a dedup hit, the row that already stood. What the
     * upload status query hands a grant with no node, which has no task row to
     * carry its result (inner#1367).
     */
    assetId: uuid("asset_id").references(() => studioAssets.id, {
      onDelete: "restrict",
    }),
    /** Why the grant was voided, written with `voided_at`. */
    failureReason: text("failure_reason"),
    /**
     * Where the upload's result lands once it registers (0140, inner#2072 design
     * 4.6a): a project's cover or a studio's avatar.
     * Null for every other upload. Its shape is the upload-grant repo's.
     */
    landing: jsonb("landing"),
    /**
     * How long the ticket itself stays usable. The same instant is signed into
     * the ticket, and the Worker checks that copy once, when the browser asks
     * it to start; an upload already running is never cut off by it. This
     * column is our record of it. No query reads it today — what it answers is
     * "could this grant still be used", which is what tells an offline sweep
     * that an unconsumed row is finished (#176).
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * The multipart upload currently allowed to finish on this key (#186,
     * design §6.4). The ingest Worker takes this before it asks R2 to
     * assemble the object; a second asker holding a different upload id is
     * refused, and one holding the same id is the delivery being retried.
     *
     * Null means nobody has started finishing. It stays set after that —
     * `consumed_at` is what says the bytes reached the ledger, and clearing
     * this would reopen the key to the very write it exists to stop.
     */
    finalizingUploadId: text("finalizing_upload_id"),
    /** Node these bytes land on. Absent for an upload with no node, such as a Space placeholder (`spaceUploadId`). */
    nodeId: uuid("node_id"),
    /**
     * The Space placeholder these bytes land in, by its `uploadId`: a Document body block (breatic#1574) or a
     * Timeline upload clip (inner#1709). 0148 renamed it from `document_upload_id`.
     */
    spaceUploadId: text("space_upload_id"),
    /**
     * Which Space type holds that placeholder, `document` or `timeline`; null exactly when `spaceUploadId` is
     * (0148 checks both, so a `check()` here would be a second copy nothing compares).
     */
    spaceUploadTarget: text("space_upload_target").$type<"document" | "timeline">(),
    /**
     * Project the node belongs to, checked against the user's access at ticket
     * time. Null for a studio's avatar, which belongs to no project.
     */
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "restrict",
    }),
    /** Canvas space holding the node — part of the doc name the event addresses. */
    spaceId: uuid("space_id"),
    /** What started this upload. node_history and the activity feed both read it. */
    source: text("source"),
    /** Mini-tool that produced these bytes, when one did. */
    toolName: text("tool_name"),
    /** True when the bytes came out of another asset rather than the user's disk. */
    derived: boolean("derived"),
    /** Original file name, shown in history. */
    filename: text("filename"),
    /**
     * What the asset this grant produces is, in the ledger's own values (see
     * `studio_assets.source`). Null means an ordinary upload; a browser-issued
     * grant carries `project_cover`, `studio_avatar` or `conversation_avatar`
     * when it was asked for one of those pictures.
     *
     * Deliberately not named `source`: that column above is a different
     * vocabulary (it holds `mini_tool`, read by node_history and the activity
     * feed), and one name over two vocabularies is how `mini_tool` would end
     * up written into the asset ledger.
     */
    assetSource: text("asset_source"),
    /**
     * The generation this upload is the output of, when it is one. It is what
     * ties an asset back to what it cost — the report handler cannot know it,
     * since the Worker only ever knows what the ticket told it.
     */
    generationTaskId: uuid("generation_task_id").references(() => tasks.id, {
      onDelete: "restrict",
    }),
    /**
     * A picture uploaded for a 3D object's part (0132, inner#1693): the
     * object, the part and the picture that part held when the upload
     * started (null for none). Collab writes the stored picture there once
     * the report arrives. All three null on every other upload.
     */
    sceneObjectId: uuid("scene_object_id"),
    scenePart: text("scene_part"),
    sceneStartMap: text("scene_start_map"),
    /**
     * The figures of a pose image (0171, inner#1827), handed to its node and
     * kept on its history row once the picture is stored. Null on every other
     * upload.
     */
    pose: jsonb("pose"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // A storage key is issued at most once; this plain UNIQUE both enforces
    // that and serves the ownership lookup (storage_key alone locates the row,
    // then user_id + consumed_at IS NULL are checked). The studio is READ from
    // the row, NEVER a query condition — that is the anti-spoof invariant, and
    // what lets a bare byte upload (which carries no studio) be attributed.
    // Not partial, so Drizzle emits it fine — but the migration is still
    // hand-written.
    uniqueIndex("upload_grants_storage_key_unique").on(table.storageKey),
  ],
);

// ── Storage reclaim queue (#1826 §2.3, v15 2026-07-26) ───────────────
//
// The list the OFFLINE reclaim job works from. When an upload or a generated
// output turns out to be a within-studio duplicate, the copy we just stored is
// redundant — but runtime NEVER deletes physical objects (§0 rule 1, which
// keeps the delete attack surface at zero). So runtime does the only thing it
// is allowed to do: it INSERTs one more row, here, saying "this object is a
// known duplicate and is safe to reclaim". The offline job then works from an
// explicit list instead of scanning the whole bucket guessing what is an
// orphan.
//
// A stored still image also has a preview at previewKeyFor(key) (inner#1320),
// which nothing registers: reclaiming a key here reclaims that preview too.
//
// Nothing live ever references these keys: every consumer URL comes from the
// surviving row's canonical (§0 rule 2), so reclaiming them cannot affect
// production. No deleted_at — this is an internal work queue (like the
// lifecycle outbox), not a project-scoped audit row: the physical object still
// needs reclaiming even after its project is gone.
export const storageReclaimQueue = pgTable(
  "storage_reclaim_queue",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * The redundant object to reclaim (the copy this request just stored). For
     * a picture turned upright it is the upright copy; the received bytes at
     * the same key without `_upright` go with it (inner#1367).
     */
    storageKey: text("storage_key").notNull(),
    /**
     * `dedup_loser` (a redundant upload copy, with the four columns below) or
     * `derived` (an object no live pin references, inner#1306 §7.15:
     * content_hash, studio_id and source are null; kept_storage_key holds the
     * canonical key of a presentation-derived object and is null for a run's or
     * an analysis's intermediate).
     */
    kind: text("kind").$type<"dedup_loser" | "derived">().notNull().default("dedup_loser"),
    /** Its content fingerprint — identical to the surviving row's. */
    contentHash: varchar("content_hash", { length: 64 }),
    /** Owning studio (quota / reconciliation audits). */
    studioId: uuid("studio_id")
      .references(() => studios.id, { onDelete: "restrict" }),
    /**
     * The key that WON dedup and stays live. A safety rail: the offline job can
     * confirm the winner still exists before deleting this one, so it can never
     * reclaim the last copy of a content.
     */
    keptStorageKey: text("kept_storage_key"),
    /**
     * Mirrors `studio_assets.source` exactly — the column is written straight
     * from the registered asset's own source.
     */
    source: varchar("source", { length: 16 }),
    /**
     * Null while pending; set once the offline job has reclaimed the object.
     * The row is MARKED, never deleted (same shape as upload_grants.consumed_at
     * — the project never destroys records).
     */
    reclaimedAt: timestamp("reclaimed_at", { withTimezone: true }),
    /** Exact original issued grant key; absent legacy associations remain explicit. */
    originStorageKey: text("origin_storage_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // One row per redundant object — a retry of the same report must not queue
    // it twice (the INSERT is ON CONFLICT DO NOTHING against this).
    uniqueIndex("storage_reclaim_queue_storage_key_unique").on(table.storageKey),
    check("storage_reclaim_queue_kind_check", sql`${table.kind} IN ('dedup_loser', 'derived')`),
    check("storage_reclaim_queue_dedup_loser_check", sql`${table.kind} = 'derived' OR (${table.contentHash} IS NOT NULL AND ${table.studioId} IS NOT NULL AND ${table.keptStorageKey} IS NOT NULL AND ${table.source} IS NOT NULL)`),
    // The offline job's driving query: the pending backlog, oldest first.
    index("storage_reclaim_queue_pending_idx").on(
      table.reclaimedAt,
      table.createdAt,
    ),
  ],
);

// ── Presentation pins (0133, inner#1306 §7.15) ───────────────────────

/**
 * One holder's reference to derived presentation objects of one toolInputId
 * (`execution`, `analysis`, `prepared`, `candidate`, `selected`). Live while
 * `deletedAt` is null; written only by domain's presentation pin repository.
 */
export const presentationPins = pgTable(
  "presentation_pins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    holderKind: text("holder_kind").$type<"execution" | "analysis" | "prepared" | "candidate" | "selected">().notNull(),
    /** A task id, a presentation job id, or the canonical key of a `selected` pin. */
    holderId: text("holder_id").notNull(),
    /** Recorded only, never a release key; a `candidate` pin may not know it yet (§7.15). */
    toolInputId: varchar("tool_input_id", { length: 64 }),
    /** The prepared model input a `prepared` pin keeps. */
    preparedKey: text("prepared_key"),
    /** The selected version of a `selected` pin. */
    versionId: varchar("version_id", { length: 64 }),
    ...timestamps,
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check("presentation_pins_holder_kind_check", sql`${table.holderKind} IN ('execution', 'analysis', 'prepared', 'candidate', 'selected')`),
    check("presentation_pins_prepared_key_check", sql`(${table.holderKind} = 'prepared') = (${table.preparedKey} IS NOT NULL)`),
    check("presentation_pins_version_check", sql`(${table.holderKind} = 'selected') = (${table.versionId} IS NOT NULL)`),
    check("presentation_pins_tool_input_check", sql`${table.holderKind} = 'candidate' OR ${table.toolInputId} IS NOT NULL`),
    uniqueIndex("presentation_pins_selected_live_unique").on(table.holderId).where(sql`holder_kind = 'selected' AND deleted_at IS NULL`),
    uniqueIndex("presentation_pins_holder_live_unique").on(table.holderKind, table.holderId, table.toolInputId)
      .where(sql`holder_kind IN ('execution', 'analysis') AND deleted_at IS NULL`),
    uniqueIndex("presentation_pins_candidate_live_unique").on(table.holderKind, table.holderId).where(sql`holder_kind = 'candidate' AND deleted_at IS NULL`),
    uniqueIndex("presentation_pins_prepared_live_unique").on(table.holderId, table.preparedKey).where(sql`holder_kind = 'prepared' AND deleted_at IS NULL`),
  ],
);

/** The object keys a pin references now (Add appends, Mv replaces, Drop removes); whether they are live is the parent's `deletedAt`. */
export const presentationPinObjects = pgTable(
  "presentation_pin_objects",
  {
    pinId: uuid("pin_id").notNull().references(() => presentationPins.id, { onDelete: "restrict" }),
    storageKey: text("storage_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "presentation_pin_objects_pkey", columns: [table.pinId, table.storageKey] }),
    // The reclaim consumer's check: is this key referenced by a live pin.
    index("presentation_pin_objects_storage_key_idx").on(table.storageKey),
  ],
);

// ── Ad conversion uploads (0097, inner#1442 §4.9) ───────────────────

/**
 * One row per conversion reported to the ad platform. The key makes a
 * conversion queue once however many paths report it.
 */
export const adsConversionUploads = pgTable(
  "ads_conversion_uploads",
  {
    conversion: varchar("conversion", { length: 32 }).notNull(),
    transactionId: varchar("transaction_id", { length: 255 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(),
    /** The job to upload. */
    job: jsonb("job").$type<AdsConversionJob>().notNull(),
    /** The platform's id for the accepted upload. */
    requestId: varchar("request_id", { length: 128 }),
    /** Why the row stopped short of the platform, e.g. `consent_withdrawn`. */
    failureReason: varchar("failure_reason", { length: 32 }),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.conversion, table.transactionId] }),
    check(
      "ads_conversion_uploads_status_check",
      sql`${table.status} IN ('queued', 'uploaded', 'failed')`,
    ),
  ],
);

// ── Analytics milestones (0097, inner#1442 §4.8) ────────────────────

/**
 * One row per product milestone that is reported once, keyed by what it is
 * about (`collab:<projectId>:<userId>`). The insert is the claim: the process
 * whose insert lands reports it, every later one finds the key taken.
 */
export const analyticsMilestones = pgTable("analytics_milestones", {
  key: varchar("key", { length: 255 }).primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** An explicit ordinary grant remains present after revocation or expiry. */
export const ordinaryMembershipGrants = pgTable("ordinary_membership_grants", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "restrict" }),
  tier: varchar("tier", { length: 16 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  entryTimezone: varchar("entry_timezone", { length: 64 }).notNull(),
  revision: integer("revision").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastOperationKey: text("last_operation_key").notNull(),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/** The immutable account decision is separate from monotone effect progress. */
export const accountManagementOperations = pgTable("account_management_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  targetUserId: uuid("target_user_id").notNull(),
  requestedBy: varchar("requested_by", { length: 255 }).notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  requestBody: jsonb("request_body").$type<AccountManagementWrite>().notNull(),
  decision: jsonb("decision").$type<AccountManagementDecision>().notNull(),
  cutoffVersion: integer("cutoff_version"),
  effects: varchar("effects", { length: 16 }).notNull(),
  effectProgress: jsonb("effect_progress").$type<AccountEffectsProgress>().notNull().default({ sessions: false, tasks: false, agent: false, connections: false }),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [index("account_management_operations_history_idx").on(t.targetUserId, desc(t.createdAt), desc(t.key))]);

/** Negotiated membership facts, keyed by the account that owns the agreement. */
export const enterpriseMemberships = pgTable("enterprise_memberships", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "restrict" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  entryTimezone: varchar("entry_timezone", { length: 64 }).notNull(),
  contractNumber: varchar("contract_number", { length: 128 }).notNull(),
  teamStudios: integer("team_studios").notNull(),
  projectsPerStudio: integer("projects_per_studio").notNull(),
  concurrentEditors: integer("concurrent_editors").notNull(),
  studioMembers: integer("studio_members").notNull(),
  projectMembers: integer("project_members").notNull(),
  storageBytes: bigint("storage_bytes", { mode: "number" }).notNull(),
  // 0128 (inner#1968); CHECK there: 1 to 30.
  runningTasksPerUser: integer("running_tasks_per_user").default(10).notNull(),
  fallbackTier: varchar("fallback_tier", { length: 16 }).notNull(),
  revision: integer("revision").notNull(),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/** Durable results retain their logical target even when that account is absent. */
export const enterpriseMembershipOperations = pgTable("enterprise_membership_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  targetUserId: uuid("target_user_id").notNull(),
  requestedBy: varchar("requested_by", { length: 255 }).notNull(),
  requestBody: jsonb("request_body").$type<EnterpriseMembershipWrite>().notNull(),
  result: jsonb("result").$type<EnterpriseMembershipResult>().notNull(),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/**
 * Stopping a converted account's self-service renewal (inner#2537): one row
 * per applied enterprise save from pro or team, its current round, the
 * billing service's receipt for that round and the round's alert mail.
 */
export const enterpriseRenewalStops = pgTable("enterprise_renewal_stops", {
  id: uuid("id").defaultRandom().primaryKey(),
  conversionKey: text("conversion_key").notNull().unique(),
  userId: uuid("user_id").notNull(),
  convertedAt: timestamp("converted_at", { withTimezone: true }).notNull(),
  attempt: integer("attempt").notNull().default(1),
  status: varchar("status", { length: 32 }).notNull().default("pending"),
  reason: varchar("reason", { length: 32 }),
  deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
  receipt: jsonb("receipt").$type<RenewalStopReceipt>(),
  receiptAt: timestamp("receipt_at", { withTimezone: true }),
  alertOpenedAt: timestamp("alert_opened_at", { withTimezone: true }),
  alertMailedAt: timestamp("alert_mailed_at", { withTimezone: true }),
  alertLastError: varchar("alert_last_error", { length: 500 }),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/** The stored answer of each back-office renewal-stop retry, replayed for its key. */
export const enterpriseRenewalStopRetryOperations = pgTable("enterprise_renewal_stop_retry_operations", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  conversionKey: text("conversion_key").notNull(),
  requestedBy: varchar("requested_by", { length: 255 }).notNull(),
  result: jsonb("result").$type<Record<string, unknown>>().notNull(),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

// ── Explicit offline maintenance (inner#1791) ───────────────────────
/** Server-bound preview of exact immutable candidate identities. */
export const storageReclaimPreviews = pgTable("storage_reclaim_previews", {
  id: uuid("id").defaultRandom().primaryKey(),
  requestedBy: text("requested_by").notNull(),
  items: jsonb("items").$type<ReclaimScope[]>().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
});
/** Immutable W plus independently versioned owner switch. */
export const storageReclaimOperations = pgTable("storage_reclaim_operations", {
  id: uuid("id").defaultRandom().primaryKey(), key: text("key").notNull().unique(),
  fingerprint: text("fingerprint").notNull(),
  decision: jsonb("decision").$type<ReclaimDecision>().notNull(),
  scope: jsonb("scope").$type<ReclaimScope[]>().notNull(),
  state: text("state").notNull(), version: integer("version").notNull().default(1),
  changedBy: text("changed_by").notNull(), changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
  nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull(),
  ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [index("storage_reclaim_operations_due_idx").on(t.nextCheckAt)]);
/** Independent control keys, including first-run resume receipts. */
export const storageReclaimControls = pgTable("storage_reclaim_controls", {
  id: uuid("id").defaultRandom().primaryKey(), key: text("key").notNull().unique(),
  operationId: uuid("operation_id").notNull().references(() => storageReclaimOperations.id, { onDelete: "restrict" }),
  fingerprint: text("fingerprint").notNull(), kind: text("kind").notNull(),
  decision: jsonb("decision").$type<ReclaimControlDecision>().notNull(),
  ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
});
/** Durable per-key registration stop, approval association and lease. */
export const storageReclaimObjects = pgTable("storage_reclaim_objects", {
  id: uuid("id").defaultRandom().primaryKey(), storageKey: text("storage_key").notNull().unique(),
  operationId: uuid("operation_id").notNull().references(() => storageReclaimOperations.id, { onDelete: "restrict" }),
  scope: jsonb("scope").$type<ReclaimScope>().notNull(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  leaseVersion: integer("lease_version").notNull().default(0),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  inFlight: boolean("in_flight").notNull().default(false),
  latest: jsonb("latest").$type<ReclaimItemResult>().notNull(),
  ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [index("storage_reclaim_objects_operation_key_idx").on(t.operationId,t.storageKey)]);
/** Full traversal snapshots; first run is never overwritten by later rounds. */
export const storageReclaimRuns = pgTable("storage_reclaim_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  operationId: uuid("operation_id").notNull().references(() => storageReclaimOperations.id, { onDelete: "restrict" }),
  number: integer("number").notNull(),
  snapshot: jsonb("snapshot").$type<ReclaimRun>().notNull(),
  ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [uniqueIndex("storage_reclaim_runs_operation_number_unique").on(t.operationId, t.number)]);

/** Immutable physical attempt replies, including stale lease replies. */
export const storageReclaimAttempts = pgTable("storage_reclaim_attempts", {
 id: uuid("id").defaultRandom().primaryKey(),
 operationId: uuid("operation_id").notNull().references(() => storageReclaimOperations.id, { onDelete: "restrict" }),
 objectId: uuid("object_id").notNull().references(() => storageReclaimObjects.id, { onDelete: "restrict" }),
 runId: uuid("run_id").notNull().references(() => storageReclaimRuns.id, { onDelete: "restrict" }),
 leaseVersion: integer("lease_version").notNull(),
 result: jsonb("result").$type<ReclaimItemResult>().notNull(),
 ...timestamps, deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

// ── Account interaction history and collection coverage ──────────────
export const accountActivityEvents = pgTable("account_activity_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
  kind: text("kind").$type<AccountActivityKind>().notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
  visitId: uuid("visit_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("account_activity_user_visit_idx").on(table.userId, table.visitId),
  index("account_activity_user_time_idx").on(table.userId, table.occurredAt),
  index("account_activity_time_user_idx").on(table.occurredAt, table.userId),
  check("account_activity_kind_check", sql`${table.kind} IN ('project_access','generation_started','project_action','agent_started','project_edit')`),
  check("account_activity_project_check", sql`${table.kind} NOT IN ('project_access','project_edit') OR ${table.projectId} IS NOT NULL`),
  check("account_activity_visit_check", sql`(${table.kind} = 'project_access') = (${table.visitId} IS NOT NULL)`),
]);

/**
 * A deployment's pause of new generation (inner#2522, 0170): one row per pause, at most one open. Read and written
 * only by `admission/generation-admission.repo.ts`.
 */
export const generationAdmissionPauses = pgTable("generation_admission_pauses", {
  id: uuid("id").defaultRandom().primaryKey(),
  pausedAt: timestamp("paused_at", { withTimezone: true }).notNull(),
  pausedBy: text("paused_by").notNull(),
  resumedAt: timestamp("resumed_at", { withTimezone: true }),
  resumedBy: text("resumed_by"),
  ...timestamps,
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("generation_admission_pauses_open_idx").on(sql`(true)`).where(sql`${table.resumedAt} IS NULL AND ${table.deletedAt} IS NULL`),
  check("generation_admission_pauses_resume_check", sql`(${table.resumedAt} IS NULL) = (${table.resumedBy} IS NULL)`),
  check("generation_admission_pauses_interval_check", sql`${table.resumedAt} IS NULL OR ${table.resumedAt} >= ${table.pausedAt}`),
]);

export const accountActivityCoverage = pgTable("account_activity_coverage", {
  id: uuid("id").defaultRandom().primaryKey(),
  version: integer("version").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("account_activity_coverage_open_idx").on(table.version).where(sql`${table.endedAt} IS NULL`),
  index("account_activity_coverage_version_time_idx").on(table.version, table.startedAt),
  check("account_activity_coverage_version_check", sql`${table.version} > 0`),
  check("account_activity_coverage_interval_check", sql`${table.endedAt} IS NULL OR ${table.endedAt} > ${table.startedAt}`),
]);
