// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { creditDecimalSchema, nonnegativeCreditDecimalSchema, parseCreditDecimal, serializeCreditMicro, type CreditDecimal } from "@shared/credit-amount.js";
import type { CreditLotLifecycle } from "@shared/types/entities.js";

/**
 * What the credit endpoints put on the wire.
 *
 * These live here rather than beside the code that builds them because the
 * browser has to agree with the server on every field, and a copy on each side
 * agrees only until one of them is edited: the reader kept its own copy of the
 * ledger row through two reshapes of the writer's, and typecheck stayed green
 * the whole time.
 *
 * Credits arrive as canonical six-place decimals. Arithmetic stays exact in
 * micro-credits, including aggregate values wider than a single database row.
 */

/**
 * What a lot of credits can come from.
 *
 * These values match the database's `credit_sources_kind_check`. An
 * integration test inserts every one of these, so a fifth added here without a
 * migration widening that constraint fails there rather than at runtime.
 *
 * Here rather than beside the table, because the browser decides what a row
 * prints and whether its controls are offered from this same value. The array
 * and the type stay together: derived from one another they cannot disagree,
 * and split across two packages they would be two hand-kept lists.
 */
export const CREDIT_SOURCE_KINDS = [
  "payment",
  "compensation",
  "gift",
  "discount",
  "enterprise",
] as const;

/** One of {@link CREDIT_SOURCE_KINDS}. */
export type CreditSourceKind = (typeof CREDIT_SOURCE_KINDS)[number];

/**
 * Whether a lot's credits were bought, which is what decides where they may go.
 *
 * Purchased credits may be designated by their holder. Refund eligibility
 * is evaluated separately, using the original funding channel.
 * @param kind - What the lot's receipt says it is.
 * @returns True when someone paid for these credits.
 */
export function isPurchased(kind: CreditSourceKind): boolean {
  return kind === "payment" || kind === "enterprise";
}

/**
 * The kinds nobody paid for, for readers that ask in SQL.
 *
 * Deriving this list from {@link CREDIT_SOURCE_KINDS} and {@link isPurchased}
 * keeps SQL readers aligned with the purchase classification.
 */
export const GRANTED_SOURCE_KINDS: readonly CreditSourceKind[] =
  CREDIT_SOURCE_KINDS.filter((kind) => !isPurchased(kind));

/** One keyset page. */
export interface CreditPage<T> {
  items: T[];
  /** Feed back as `?cursor` for the next page; null at the end. */
  nextCursor: string | null;
}

/**
 * One row of the acquisition history — how some credits got to this account.
 *
 * Two kinds of row, and every nullable field below is how they tell apart.
 * A row that opened credits comes from the lot: bought, granted, and whatever
 * a back office grants later. A row that opened none comes from a payment on
 * its own — a checkout still clearing, one the buyer abandoned — which is
 * what this screen has always existed to show and what stops it being built
 * from the lots alone.
 *
 * A missing `paymentId` identifies a source outside online payment; a missing
 * `remainingCredits` means no credit lot opened.
 */
export interface PurchaseRow {
  /**
   * What identifies this row: the lot's id where credits opened, the
   * payment's where none did.
   *
   * The two cannot collide — they are ids of rows in different tables — and
   * one of them always exists, which is what lets the keyset cursor name
   * every row of either kind.
   */
  rowId: string;
  /** Where these credits came from. */
  sourceKind: CreditSourceKind;
  /** The gift receipt provenance; absent for other source kinds. */
  giftOrigin?: "registration" | "operator" | null;
  /** The original corporate contract reference for an enterprise source. */
  contractNumber?: string | null;
  /** The online payment behind this row, when one exists. */
  paymentId: string | null;
  /** The online listed price before tax; null without an online payment. */
  amountCents: number | null;
  /**
   * What Stripe worked out this purchase comes to, tax included.
   *
   * Filled the first time a pass reads a session Stripe has already priced:
   * for a delayed payment method that is when its session completes, days
   * before the money moves; for every other purchase it is settlement itself.
   * Present does not mean paid: `status` is what answers that, and a purchase
   * that ended without being charged can still carry a figure Stripe computed
   * before the bank refused it.
   *
   * Null until then, because Stripe cannot work out the tax without knowing
   * where the buyer is; `amountCents` is what is known before that.
   */
  totalCents: number | null;
  /** The tax within that figure, on the same terms. */
  taxCents: number | null;
  currency: string;
  /** How many credits this row brought in. */
  creditsGranted: CreditDecimal;
  /** How many are left. Null until it lands. */
  remainingCredits: CreditDecimal | null;
  /** Where the lot stands. Null until it lands. */
  lifecycle: CreditLotLifecycle | null;
  /**
   * The studio these credits were pointed at, and its name. Both read through
   * the same "not deleted" predicate the overview uses, so one purchase cannot
   * count as unassigned in one place and read "assigned to X" here with X gone.
   */
  designatedStudioId: string | null;
  designatedStudioName: string | null;
  /** The online payment status; null without an online payment. */
  status: string | null;
  createdAt: string;
  /**
   * Whether the resend control is offered, decided on the server.
   *
   * Always false where there is no payment: the letter it would send again
   * is a purchase confirmation.
   */
  canResend: boolean;
}

/**
 * The lifecycles in which a purchase still belongs to the buyer.
 *
 * Money waiting on a refund decision, or on its way back, has not reached the
 * card yet — the buyer holds it. Once `refunded` it is theirs no longer, and
 * `depleted` was spent. The confirmation email's balance reads this set
 * (`payment.repo.ts`). The overview asks the same question in three parts and
 * reaches it by another route — `active` for the two spendable figures, and
 * {@link IN_FLIGHT_REFUND_LIFECYCLES} for the third — so the three of them
 * cover exactly this set without sharing this list.
 */
export const HELD_LIFECYCLES: readonly CreditLotLifecycle[] = [
  "active",
  "refund_pending",
  "refunding",
];

/**
 * The lifecycles in which a refund decision is still coming.
 *
 * This is the money the buyer still holds and cannot spend, and the
 * overview's third figure counts exactly it. Its relation to the other two
 * groupings — it is what {@link HELD_LIFECYCLES} and `REFUND_LIFECYCLES`
 * have in common — is asserted in `types/__tests__/lifecycle-sets.test.ts`,
 * so a sixth lifecycle cannot join one grouping and quietly skip another.
 */
export const IN_FLIGHT_REFUND_LIFECYCLES: readonly CreditLotLifecycle[] = [
  "refund_pending",
  "refunding",
];

/**
 * What the account holds across its credit lots.
 *
 * Three terms, and the third is the one that is easy to drop: leaving a pack
 * under refund out makes the total fall the moment it is asked about, with
 * nothing on the screen saying where it went. Two screens print this figure
 * under the same label, so it is stated once.
 * @param overview - What the account holds, and where.
 * @returns The total.
 */
export function accountTotal(overview: CreditOverview): CreditDecimal {
  return serializeCreditMicro(parseCreditDecimal(overview.assignedCredits) + parseCreditDecimal(overview.unassignedCredits) + parseCreditDecimal(overview.underRefundCredits));
}

/** One credit lot held by this account, as the overlay shows it. */
export interface CreditLotView {
  id: string;
  /**
   * Where these credits came from.
   *
   * The browser reads it for the same two questions the server does — may
   * this be pointed somewhere else, may it be asked back — plus a third only
   * it asks: what the row says instead of a price.
   */
  sourceKind: CreditSourceKind;
  /** The gift receipt provenance; absent for other source kinds. */
  giftOrigin?: "registration" | "operator" | null;
  /** The original corporate contract reference for an enterprise source. */
  contractNumber?: string | null;
  purchasedCredits: CreditDecimal;
  remainingCredits: CreditDecimal;
  /**
   * The studio allowed to spend it; null means unassigned, so unspendable.
   *
   * A purchase pointed at a studio that has since been deleted reads as null
   * here too: that studio holds nothing any more, so the purchase is pointed
   * nowhere and can be pointed somewhere else.
   */
  designatedStudioId: string | null;
  /** That studio, named. Null whenever `designatedStudioId` is. */
  designatedStudioName: string | null;
  /**
   * Whether the column points at a studio at all, deleted or not.
   *
   * The two fields above answer "which studio may spend this", and a deleted
   * studio may spend nothing, so they read as null for one. The refund rule
   * asks a different question — whether the purchase is still pointed
   * somewhere — and the database answers that one on the raw column.
   */
  designated: boolean;
  /**
   * What the buyer paid for it, tax included, in the smallest unit of
   * `currency`. The same figure the acquisition history prints for it.
   *
   * Null with its currency when this source has no online payment.
   */
  paidCents: number | null;
  currency: string | null;
  lifecycle: CreditLotLifecycle;
  /** How many refund requests were refused; the lifecycle keeps no trace. */
  refundAttempts: number;
  /**
   * Whether anything has ever been drawn from this purchase.
   *
   * Read off the ledger, not off the balance. The promise turns on whether a
   * credit was ever drawn, and the ledger is where that is written; the
   * balance answers the narrower question of what is left. Being drawn on to
   * repay a studio's debt counts as much as a generation does.
   */
  everSpent: boolean;
  /** Whether credits were restored to it after a refund failed; it is never asked about again. */
  everRestored: boolean;
  createdAt: string;
}

/**
 * One lot a studio holds, where the buyer is a column.
 *
 * Deliberately not the buyer's view of the same lot with a name added: what
 * the purchase cost is the buyer's business, and a studio's admins are not
 * the people who paid.
 */
export interface StudioLotView {
  id: string;
  /** The immutable funding source and its recorded provenance. */
  sourceKind?: CreditSourceKind;
  giftOrigin?: "registration" | "operator" | null;
  contractNumber?: string | null;
  purchasedCredits: CreditDecimal;
  remainingCredits: CreditDecimal;
  createdAt: string;
  /** Who bought it. Absent when their personal studio is gone. */
  buyerName: string | null;
  buyerAvatarUrl: string | null;
}

/**
 * What one line of an account's ledger is.
 *
 * `unbilled` is a run that drew on no purchase: every run on a deployment
 * that charges nobody, and the runs that reached no pool where it does
 * charge. It cost this account nothing, and it is still something the user
 * did.
 */
export type CreditLedgerKind = "generation" | "debt_repayment" | "unbilled";

/**
 * One line of this account's ledger: one run, and what it came to here.
 *
 * A generation draws on as many purchases as it needs and writes a row for
 * each, all at the same instant, so `amount` is that run's total rather than
 * one purchase's share of it.
 *
 * What a run cost beyond what the purchases covered is the studio's debt,
 * which names no payer and belongs on the studio's own page.
 */
export interface CreditLedgerView {
  id: string;
  /** Which of the three kinds of line this is. */
  kind: CreditLedgerKind;
  actorUserId: string | null;
  /** Who spent it, by display name. */
  actorName: string | null;
  studioId: string | null;
  /** Which studio it was spent in, by name. Survives that studio's deletion. */
  studioName: string | null;
  projectId: string | null;
  /** Where it was spent, by name. */
  projectName: string | null;
  model: string | null;
  /** The model's name, or null when it has none here; `model` is its id. */
  modelName: string | null;
  provider: string | null;
  /**
   * What this run came to, as a negative exact amount.
   *
   * On a `generation` or a `debt_repayment` it is what left this account's
   * credit lots. On an `unbilled` line nothing left them: the figure is what
   * the run would have cost, which is why that line carries a word saying so.
   */
  amount: CreditDecimal;
  createdAt: string;
}

/** What a line of the ledger says was done (inner#1680). */
export const CREDIT_ACTIVITIES = [
  "agent_chat", "memory", "text_tool", "prompt_rewrite", "understand", "motion",
  "image_generation", "video_generation", "audio_generation", "three_d_generation",
  "image_tool", "video_tool", "audio_tool",
] as const;

/** One of {@link CREDIT_ACTIVITIES}. */
export type CreditActivity = (typeof CREDIT_ACTIVITIES)[number];

/** One line of a studio's ledger: everything one event moved. */
export interface StudioLedgerView {
  id: string;
  /** A generation, or a designation paying off what the studio owed. */
  kind: "generation" | "debt_repayment";
  /** Who ran it, which in a team is often not who paid. */
  actorUserId: string | null;
  actorName: string | null;
  actorAvatarUrl: string | null;
  /** What was done, or null when the line does not say. */
  activity: CreditActivity | null;
  /** The model's name, or null when none ran or it has no name here; `model` is its id. */
  modelName: string | null;
  projectId: string | null;
  /** Where it ran, by name. */
  projectName: string | null;
  model: string | null;
  provider: string | null;
  /** What left the pool. */
  charged: CreditDecimal;
  /** What the run used, which the amount column shows; 0 on a repayment. Equal to a run's `charged` unless part of it went into debt or it was not charged at all. */
  consumed: CreditDecimal;
  /** The part of that no lot covered. */
  owed: CreditDecimal;
  createdAt: string;
}

/** A studio's credits as a project's top bar reads them (inner#1611). */
export interface ProjectCreditsView {
  /** Purchases less debt; below zero when the studio owes. */
  spendable: CreditDecimal;
  /** What running work holds until it is charged. */
  held: CreditDecimal;
  /** What the next run can take: spendable less holds, never below zero unless the studio owes (then spendable); see positionFrom. */
  available: CreditDecimal;
}

/**
 * One studio's balance and packs, for its credits tab, with the first page of
 * its ledger; after a cursor, one page of the ledger alone. The tab reads the
 * ledger from an endpoint of its own.
 */
export interface StudioCreditsView {
  /** Whether this deployment charges credits. First page only. */
  charging?: boolean;
  /** What was used in the last 30 days, today included, as a positive number. First page only. */
  consumedLast30Days?: CreditDecimal;
  /**
   * What this studio can spend right now, below zero when it owes. Present on
   * the first page only — it does not change between pages.
   */
  spendable?: CreditDecimal;
  /** What it owes, as a positive number. First page only. */
  debt?: CreditDecimal;
  /** What running work holds until it is charged (inner#1611). First page only. */
  held?: CreditDecimal;
  /** What the next run can take: spendable less holds, never below zero unless the studio owes (then spendable); see positionFrom. First page only. */
  available?: CreditDecimal;
  /** The lots it holds right now, newest first. First page only. */
  lots?: StudioLotView[];
  /** This studio's spending, one line per event, newest first. */
  ledger: CreditPage<StudioLedgerView>;
}

/** One studio's line on the account overview. */
export interface StudioCreditSummary {
  studioId: string;
  /**
   * What to call it. A deleted studio keeps its name — the row is read with
   * no liveness condition — so this is empty only for a row whose studio the
   * join did not reach at all.
   */
  studioName: string;
  studioSlug: string;
  /** Whether it is gone, which is why its balance reads as nothing. */
  deleted: boolean;
  /** What this studio can spend of this account's money. */
  spendable: CreditDecimal;
  /**
   * What it owes, or null when the user no longer administers it.
   *
   * Reported beside `spendable` rather than subtracted from it: a debt
   * belongs to the studio and is caused by everyone generating in it, so
   * taking it off a per-account figure makes two funders each lose all of it.
   *
   * It belongs to the studio, not to whoever spent there. The row itself
   * stays for anyone who ever spent in it — that history is the user's own
   * — but this figure is the studio's, it keeps moving as the people still
   * inside generate, and only an admin can act on it by pointing a purchase
   * at it.
   */
  debt: CreditDecimal | null;
  /** What it has already spent of it. */
  spent: CreditDecimal;
  /** How many of this account's lots point at it. */
  lotCount: number;
}

/** What an account holds, and where. */
export interface CreditOverview {
  /** Sitting in studios, ready to spend. */
  assignedCredits: CreditDecimal;
  /** Bought but pointed at no live studio, so unspendable until assigned. */
  unassignedCredits: CreditDecimal;
  /**
   * Under refund right now, so spendable nowhere. Held all the same, which is
   * why it belongs beside the other two: without it the figures stop adding
   * up to what was bought and not yet spent, the moment a refund is asked for.
   */
  underRefundCredits: CreditDecimal;
  /**
   * Whether this deployment records and deducts credits at all. Without it a
   * fresh account and a self-hosted install look identical on the wire: three
   * zeros and no studios.
   */
  charging: boolean;
  /**
   * Whether this deployment sells credits and memberships (a billing service
   * is configured). Buying and refunds exist only then; the credit history and
   * assigning follow `charging`.
   */
  selling: boolean;
  /** Every studio this account has money in or has spent money in. */
  studios: StudioCreditSummary[];
}

const lifecycle = z.enum(["active", "depleted", "refund_pending", "refunding", "refunded", "invalidated"]);
const id = z.string();
const nullableText = z.string().nullable();
const cash = z.number().int().nonnegative().nullable();
const amount = nonnegativeCreditDecimalSchema;

export const purchaseRowSchema = z.object({
  rowId: id, sourceKind: z.enum(CREDIT_SOURCE_KINDS), giftOrigin: z.enum(["registration", "operator"]).nullable().optional(), paymentId: id.nullable(), amountCents: cash, totalCents: cash, taxCents: cash,
  contractNumber: nullableText.optional(),
  currency: z.string(), creditsGranted: amount, remainingCredits: amount.nullable(), lifecycle: lifecycle.nullable(),
  designatedStudioId: id.nullable(), designatedStudioName: nullableText, status: nullableText, createdAt: z.string(), canResend: z.boolean(),
});
export const creditLotViewSchema = z.object({
  id, sourceKind: z.enum(CREDIT_SOURCE_KINDS), giftOrigin: z.enum(["registration", "operator"]).nullable().optional(), purchasedCredits: amount, remainingCredits: amount,
  contractNumber: nullableText.optional(),
  designatedStudioId: id.nullable(), designatedStudioName: nullableText, designated: z.boolean(), paidCents: cash, currency: nullableText,
  lifecycle, refundAttempts: z.number().int().nonnegative(), everSpent: z.boolean(), everRestored: z.boolean(), createdAt: z.string(),
});
export const studioLotViewSchema = z.object({ id, sourceKind: z.enum(CREDIT_SOURCE_KINDS).optional(), giftOrigin: z.enum(["registration", "operator"]).nullable().optional(), contractNumber: nullableText.optional(), purchasedCredits: amount, remainingCredits: amount, createdAt: z.string(), buyerName: nullableText, buyerAvatarUrl: nullableText });
export const creditLedgerViewSchema = z.object({
  id, kind: z.enum(["generation", "debt_repayment", "unbilled"]), actorUserId: id.nullable(), actorName: nullableText,
  studioId: id.nullable(), studioName: nullableText, projectId: id.nullable(), projectName: nullableText,
  model: nullableText, modelName: nullableText, provider: nullableText, amount: creditDecimalSchema, createdAt: z.string(),
});
export const studioLedgerViewSchema = z.object({
  id, kind: z.enum(["generation", "debt_repayment"]), actorUserId: id.nullable(), actorName: nullableText,
  actorAvatarUrl: nullableText, activity: z.enum(CREDIT_ACTIVITIES).nullable(), modelName: nullableText,
  projectId: id.nullable(), projectName: nullableText, model: nullableText, provider: nullableText,
  charged: creditDecimalSchema, consumed: creditDecimalSchema, owed: creditDecimalSchema, createdAt: z.string(),
});
export const projectCreditsViewSchema = z.object({ spendable: creditDecimalSchema, held: amount, available: creditDecimalSchema });
export const studioLedgerPageSchema = z.object({ items: z.array(studioLedgerViewSchema), nextCursor: nullableText });
export const studioCreditsViewSchema = z.object({
  charging: z.boolean().optional(), consumedLast30Days: amount.optional(),
  spendable: creditDecimalSchema.optional(), debt: amount.optional(), held: amount.optional(), available: creditDecimalSchema.optional(),
  lots: z.array(studioLotViewSchema).optional(), ledger: studioLedgerPageSchema,
});
export const studioCreditSummarySchema = z.object({
  studioId: id, studioName: z.string(), studioSlug: z.string(), deleted: z.boolean(), spendable: amount, debt: amount.nullable(), spent: amount, lotCount: z.number().int().nonnegative(),
});
export const creditOverviewSchema = z.object({ assignedCredits: amount, unassignedCredits: amount, underRefundCredits: amount, charging: z.boolean(), selling: z.boolean(), studios: z.array(studioCreditSummarySchema) });
export const creditLotPageSchema = z.object({ items: z.array(creditLotViewSchema), nextCursor: nullableText });
export const creditLedgerPageSchema = z.object({ items: z.array(creditLedgerViewSchema), nextCursor: nullableText });
export const purchasePageSchema = z.object({ items: z.array(purchaseRowSchema), nextCursor: nullableText });
