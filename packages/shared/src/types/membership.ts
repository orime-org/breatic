// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Membership tiers (ratified 2026-07-30).
 *
 * A tier decides capacity and collaboration scale — how much storage, how
 * many team studios, projects, members, and simultaneous writable
 * connections. It never decides what a person can create: every generation
 * feature and every model is available on every tier.
 *
 * The tier lives on the account. Which tier governs a studio's limits is a
 * separate question with a settled answer: the tier of that studio's current
 * admin, so a transfer moves the studio onto the new admin's tier.
 *
 * Not to be confused with the `tier` of a credit pack (`GET /payment/tiers`,
 * priced by the billing service) — those are credit PACKS, an unrelated leg
 * of the product. Membership is always spelled out
 * as `membershipTier` in code for that reason.
 */

import { z } from "zod";

/**
 * The tiers an account can be on.
 *
 * The first three are the ratified priced tiers. `self_hosted` is a
 * deployment shape rather than an entry on the price list: whoever runs a
 * self-hosted install gets the numbers written in that install's
 * `config/membership.yaml`, and tightens them by editing that file.
 * `enterprise` is the negotiated one, agreed per customer.
 *
 * This is every tier a `users.membership_tier` row may legally hold, and the
 * database's CHECK constraint lists exactly these five. It is NOT the set of
 * tiers whose ceilings come out of the config file — that is
 * {@link CONFIGURED_MEMBERSHIP_TIERS}, and the two are different on purpose.
 */
export const MEMBERSHIP_TIERS = [
  "base",
  "pro",
  "team",
  "self_hosted",
  "enterprise",
] as const;

/** One of the tiers an account can be on. */
export type MembershipTier = (typeof MEMBERSHIP_TIERS)[number];

/**
 * The tiers whose ceilings are written in `config/membership.yaml`.
 *
 * Enterprise limits are negotiated per account and read from saved enterprise
 * information by core's membership reader. Missing legacy information raises
 * an explicit count-limit error until that information is completed.
 * This subset makes configured-limit lookups handle enterprise separately.
 */
export const CONFIGURED_MEMBERSHIP_TIERS = [
  "base",
  "pro",
  "team",
  "self_hosted",
] as const;

/** A tier whose ceilings can be read from `config/membership.yaml`. */
export type ConfiguredMembershipTier =
  (typeof CONFIGURED_MEMBERSHIP_TIERS)[number];

/**
 * One ceiling.
 *
 * A plain non-negative integer, always compared as `count >= limit`. There is
 * no "unlimited" value and no sentinel — a deployment that does not want to
 * cap something writes a number nobody reaches (9999, or 100 TiB for bytes).
 * That is what keeps zero meaning zero: `base.team_studios` is 0 because that
 * tier genuinely cannot create a team studio, and the same comparison refuses
 * it without a special case anywhere.
 */
const limitSchema = z.number().int().nonnegative();

/**
 * The seven ceilings every tier carries.
 *
 * `concurrent_editors` counts simultaneous WRITABLE CONNECTIONS to one
 * document, not people: one account with four browser tabs open holds four of
 * them. The ratified decision words this as "people", which is imprecise —
 * user 2026-08-12 confirmed connections is what gets enforced, and that the
 * decision's wording is what needs correcting.
 *
 * Field names are the YAML's, so this shape and the file cannot drift.
 *
 * It lives here rather than beside the loader because the membership panel
 * renders these numbers: web now needs the shape, which is this package's
 * entry test. The loader stays in core — reading a file is not a shape.
 */
export const tierLimitsSchema = z.object({
  team_studios: limitSchema,
  projects_per_studio: limitSchema,
  concurrent_editors: limitSchema,
  studio_members: limitSchema,
  project_members: limitSchema,
  storage_bytes: limitSchema,
  /**
   * Tasks one person may have running at once (inner#1968). At least 1: a
   * zero would park that tier's tasks forever without ever expiring them.
   */
  running_tasks_per_user: z.number().int().positive(),
});

/**
 * One tier's ceilings.
 *
 * Inferred from the schema rather than declared beside it, so there is no
 * second list of field names to fall out of step with the first.
 */
export type MembershipLimits = z.infer<typeof tierLimitsSchema>;

/**
 * The tiers a person can compare themselves against and move between.
 *
 * Not {@link CONFIGURED_MEMBERSHIP_TIERS}, which also carries `self_hosted` —
 * that one is a deployment shape rather than something anybody buys.
 * `enterprise` is absent for a different reason: its ceilings are negotiated
 * per customer and are not in the config file at all.
 */
export const COMPARABLE_MEMBERSHIP_TIERS = ["base", "pro", "team"] as const;

/** A tier that appears on the price list. */
export type ComparableMembershipTier =
  (typeof COMPARABLE_MEMBERSHIP_TIERS)[number];

const COMPARABLE_TIER_SET: ReadonlySet<string> = new Set(
  COMPARABLE_MEMBERSHIP_TIERS,
);

/** A tier somebody pays a monthly subscription for. */
export type SubscribableMembershipTier = Exclude<
  ComparableMembershipTier,
  "base"
>;

/**
 * The tiers a subscription can be bought for (#106).
 *
 * The price list minus the free tier: `base` is what an account falls back to
 * when it subscribes to nothing, so there is no plan to sell for it.
 *
 * Derived from {@link COMPARABLE_MEMBERSHIP_TIERS} rather than written out
 * again, so a fourth priced tier lands here by itself — and, because
 * the billing service's price configuration is required to carry a plan for
 * every member of this list, the missing plan is named on the first read
 * instead of reaching Stripe as an undefined price id.
 */
export const SUBSCRIBABLE_MEMBERSHIP_TIERS =
  COMPARABLE_MEMBERSHIP_TIERS.filter(
    (tier): tier is SubscribableMembershipTier => tier !== "base",
  );

/**
 * Whether a tier is one of the priced ones.
 *
 * Exists so that no caller has to write the membership out again to ask. A
 * hand-written `tier === 'base' || tier === 'pro' || …` narrows just as well
 * and reads just as clearly, which is exactly what makes it dangerous: adding
 * a fourth priced tier would leave it silently answering `false` while every
 * other consumer of {@link COMPARABLE_MEMBERSHIP_TIERS} adapts or fails to
 * compile.
 * @param tier - Any tier an account can be on.
 * @returns Whether it appears on the price list, narrowing the argument.
 */
export function isComparableMembershipTier(
  tier: MembershipTier,
): tier is ComparableMembershipTier {
  return COMPARABLE_TIER_SET.has(tier);
}

/**
 * How often a membership is billed, shortest first.
 *
 * The order is what {@link canMoveTo} reads: an account may lengthen the
 * period it pays over and never shorten it.
 */
export const BILLING_PERIODS = ["month", "year"] as const;

/** How often a membership is billed. */
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

/**
 * How a membership is paid for (inner#2158): a subscription that renews by
 * itself until cancelled, or a term bought once that ends on its expiry date
 * unless the user buys another.
 */
export const PLAN_KINDS = ["auto_renewing", "prepaid"] as const;

/** One of the ways a membership is paid for. */
export type PlanKind = (typeof PLAN_KINDS)[number];

/**
 * The `error.reason` a prepaid membership confirm carries when the billing
 * service cannot tell yet whether the payment went through (inner#2158): the
 * page tells the user it is still going through.
 */
export const PREPAID_CONFIRM_UNSETTLED_REASON = "prepaid_unsettled";

/**
 * The `error.reason` of a 409 for a purchase whose quote no longer holds: it is
 * missing or too old, or the amount or the day is no longer the one confirmed
 * (inner#1058). The page asks for a new quote to confirm.
 */
export const QUOTE_EXPIRED_REASON = "quote_expired";

/**
 * The `error.reason` of a 503 for a membership change that is made and reaches
 * the account later (inner#1058): the page tells the user so as good news.
 */
export const CHANGE_WENT_THROUGH_REASON = "change_went_through";

/**
 * How many days before a prepaid term ends its user is reminded, where the
 * deployment's `config/membership.yaml` leaves `prepaid_expiry_reminder_days`
 * out (inner#2158). The panel reads the deployment's own figure from
 * {@link SubscriptionSummary.expiryReminderDays} and falls back to this one.
 */
export const DEFAULT_PREPAID_EXPIRY_REMINDER_DAYS = 5;

const DAY_MS = 86_400_000;

/**
 * Whole days a prepaid term has left, a part day counting as a day: the
 * figure the panel and the expiry reminder both state (inner#2158 §13).
 * @param end - When the term ends, as an instant or ISO 8601.
 * @param now - The instant counted from.
 * @returns The days left; zero or less once it has ended.
 */
export function daysLeftUntil(end: Date | string, now: Date): number {
  return Math.ceil((new Date(end).getTime() - now.getTime()) / DAY_MS);
}

/** A tier sold over a billing period — one thing an account can hold or buy. */
export interface MembershipOffer {
  /** Which tier. */
  readonly tier: SubscribableMembershipTier;
  /** How often it is billed. */
  readonly period: BillingPeriod;
}

/**
 * Whether an account holding one offer may move to another.
 *
 * The ratified decision lists three rows of permitted moves and gives the
 * reason behind them: dropping a tier, or shortening the period, both leave
 * us holding more money than the new offer is worth, and membership is never
 * refunded. That reason IS the rule, so it is written as the rule — a list
 * has to be remembered at the size somebody last typed it, while this grows a
 * fourth tier by itself.
 *
 * Read by both ends. The panel draws an entrance only where this says yes and
 * the server accepts a change only where this says yes, so an entrance the
 * user can press is one the server will take.
 * @param from - What the account holds now.
 * @param from.tier - Which tier is held, `base` included: it has a position
 *   on the price list, which is what this compares.
 * @param from.period - How often that is billed.
 * @param to - What it wants instead.
 * @returns Whether that move is on offer.
 */
export function canMoveTo(
  from: {
    /** Which tier is held, `base` included: it has a position on the list. */
    readonly tier: ComparableMembershipTier;
    /** How often it is billed. */
    readonly period: BillingPeriod;
  },
  to: MembershipOffer,
): boolean {
  // Moving to what is already held is not a move. The server answers that
  // case with "you are already on this one", which is a different sentence
  // from "that direction is not on offer".
  if (from.tier === to.tier && from.period === to.period) return false;

  // Both lists are ordered cheapest first, so an index comparison is the
  // whole rule: never a lower tier, never a shorter period.
  return (
    COMPARABLE_MEMBERSHIP_TIERS.indexOf(to.tier) >=
      COMPARABLE_MEMBERSHIP_TIERS.indexOf(from.tier) &&
    BILLING_PERIODS.indexOf(to.period) >= BILLING_PERIODS.indexOf(from.period)
  );
}

/** What one tier costs over one billing period. */
export interface TierPrice {
  /** The amount, in the smallest currency unit. */
  readonly priceCents: number;
  /** ISO 4217 code, lower case, as Stripe writes it. */
  readonly currency: string;
}

/** One tier as the purchase page offers it: its ceilings and its two prices. */
export interface TierOffer {
  /** Which tier this row describes. */
  readonly tier: ComparableMembershipTier;
  /** That tier's seven ceilings, read from `config/membership.yaml`. */
  readonly limits: MembershipLimits;
  /**
   * What it costs over each billing period.
   *
   * Both keys are always present, so forgetting the yearly one is a compile
   * error rather than an `undefined` reaching the page. A value is null for
   * the free tier, and null on every row when this deployment sells nothing:
   * a self-hosted install has no prices, and inventing "$0" there would be a
   * claim about a shop that does not exist.
   */
  readonly prices: Readonly<Record<BillingPeriod, TierPrice | null>>;
}

/**
 * Which situation an account's subscription puts it in (#106 §6.5.1).
 *
 * Not Stripe's status: `active` covers three situations that offer different
 * actions — running normally, ending at the period boundary, and waiting on an
 * upgrade's invoice — and the panel shows something different for each.
 *
 * In shared because it is part of the panel's contract. The reading that
 * produces it is backend-only and lives in core.
 */
export const SUBSCRIPTION_SITUATIONS = [
  "none",
  "firstPaymentUnsettled",
  "active",
  "cancelling",
  "upgradePending",
  "retrying",
  "unexpected",
] as const;

/** One of the situations an account's subscription can put it in. */
export type SubscriptionSituation = (typeof SUBSCRIPTION_SITUATIONS)[number];

/**
 * The situations in which an account holds a subscription it can act on.
 *
 * One list, read by both ends. The server refuses a cancel outside it and the
 * panel must not offer one, and when the two kept their own copies the panel
 * drew a cancel button for `firstPaymentUnsettled` that the server answered
 * "you have no membership" to.
 *
 * `firstPaymentUnsettled` is absent on purpose: Stripe cannot update a
 * subscription whose first invoice has not settled, so there is nothing to
 * cancel or change — those accounts start a fresh checkout instead.
 */
export const ACTIONABLE_SUBSCRIPTION_SITUATIONS = [
  "active",
  "cancelling",
  "upgradePending",
  "retrying",
] as const;

const ACTIONABLE_SITUATION_SET: ReadonlySet<string> = new Set(
  ACTIONABLE_SUBSCRIPTION_SITUATIONS,
);

/**
 * Whether the account holds a subscription it can cancel, resume or change.
 * @param situation - The situation its subscription puts it in.
 * @returns Whether there is a subscription to act on.
 */
export function holdsActionableSubscription(
  situation: SubscriptionSituation,
): boolean {
  return ACTIONABLE_SITUATION_SET.has(situation);
}

/** What the panel may offer for the upgrade entrance (design §13). */
export type MoveOffer = "offered" | "pending" | "withheld";

/** Which of the three subscription actions an account can take right now. */
export interface SubscriptionActionAvailability {
  /**
   * Whether a higher tier can be chosen — and if not, why not.
   *
   * `pending` is S4: an upgrade is already bought and waiting on its invoice,
   * so the entrance shows as in progress rather than inviting a second one.
   * `withheld` is S5: the server refuses to sell more while a card is already
   * failing, so offering it would only produce a refusal.
   */
  readonly move: MoveOffer;
  /** Whether the membership can be set to end at the period boundary. */
  readonly cancel: boolean;
  /** Whether a scheduled ending can be taken back. */
  readonly resume: boolean;
}

/**
 * What an account may do about its subscription, decided once for both ends.
 *
 * The server refuses anything outside this and the panel draws nothing
 * outside it. Keeping one copy each is what produced two defects at once: a
 * "resume" button on an account behind on payment, which the server always
 * refused because it asked whether the situation was `cancelling` while the
 * panel asked whether a cancellation was scheduled — and those disagree for
 * exactly the account that is both — and an upgrade button during the retry
 * window, which design §13 says not to draw and the server answers 409 to.
 *
 * `resume` asks whether an ending is scheduled rather than whether the
 * situation is `cancelling`, because that is what taking it back means. An
 * account whose card is failing AND who asked to stop is both `retrying` and
 * scheduled to end; the situation reading can only name one of those, and the
 * one it names is not the one this question is about.
 * @param state - The situation the account's subscription puts it in.
 * @param cancelAtPeriodEnd - Whether it is set to end at the period boundary.
 * @param planKind - How the membership is paid for. A prepaid term has
 *   nothing to cancel or resume, and no plan to move while it runs: renewing
 *   and upgrading it are {@link cardAction}'s `renew` and `upgrade`
 *   (inner#2158).
 * @returns Which of the three actions are available.
 */
export function subscriptionActions(
  state: SubscriptionSituation,
  cancelAtPeriodEnd: boolean,
  planKind: PlanKind = "auto_renewing",
): SubscriptionActionAvailability {
  const actionable = holdsActionableSubscription(state);
  if (planKind === "prepaid") {
    return { move: actionable ? "withheld" : "offered", cancel: false, resume: false };
  }
  return {
    move:
      state === "retrying"
        ? "withheld"
        : state === "upgradePending"
          ? "pending"
          : "offered",
    cancel: actionable && !cancelAtPeriodEnd,
    resume: actionable && cancelAtPeriodEnd,
  };
}

/** What the panel shows about an account's subscription. */
export interface SubscriptionSummary {
  /** Which situation it is in — {@link SubscriptionSituation}, not Stripe's word. */
  readonly state: SubscriptionSituation;
  /** The tier it has been paid for, which is not always the tier in force. */
  readonly tier: MembershipTier;
  /**
   * How often it is billed.
   *
   * Null wherever there is no subscription to describe: the panel prints the
   * price and the renewal date from the tier and this together.
   */
  readonly period: BillingPeriod | null;
  /** When the paid period ends, ISO 8601, or null before the first payment. */
  readonly currentPeriodEnd: string | null;
  /** Whether it is set to end when that period runs out. */
  readonly cancelAtPeriodEnd: boolean;
  /** Where to pay an outstanding invoice, when there is one. */
  readonly payableInvoiceUrl: string | null;
  /** How the membership is paid for; absent means `auto_renewing` (inner#2158). */
  readonly planKind?: PlanKind;
  /**
   * How many days before a prepaid term ends the panel warns that it is
   * ending, the same window the reminder is sent in; present on a prepaid
   * term only (inner#2158).
   */
  readonly expiryReminderDays?: number;
}

/** What every quote states, whatever is being bought. */
interface SubscriptionQuoteBase {
  /** What each period after this one costs, before tax. */
  readonly renewal: TierPrice;
  /** When the next charge is, ISO 8601. */
  readonly nextChargeAt: string;
  /**
   * The two sentences agreed to and the refund rule, in the user's language
   * with every value filled in; `**` marks what is written in bold.
   */
  readonly texts: {
    /** That the membership starts at once and a started period is not refunded. */
    readonly start: string;
    /** That it renews by itself, for how much and when, until cancelled. */
    readonly autorenew: string;
    /** The refund rule. */
    readonly refund: string;
  };
  /** When this quote was made, epoch seconds; the confirmed purchase names it. */
  readonly quotedAt: number;
}

/**
 * What an auto-renewing membership costs, answered by the billing service
 * before the purchase is confirmed (`POST /account/subscription/quote`,
 * inner#1058). Every amount is in the smallest unit of `renewal.currency`.
 */
export type SubscriptionQuote =
  | (SubscriptionQuoteBase & {
    /** A first purchase, paid on the hosted checkout page, which adds the tax. */
    readonly kind: "start";
    readonly dueNow: {
      /** The first period's price, before tax. */
      readonly listCents: number;
      /** The same with a referral discount taken off, or null without one. */
      readonly discountedCents: number | null;
    };
  })
  | (SubscriptionQuoteBase & {
    /** A move to another offer, charged to the saved payment method on confirming. */
    readonly kind: "change";
    /** The offer moved from, as the billing service has it. */
    readonly from: MembershipOffer;
    readonly dueNow: {
      /** The prorated difference, tax included. */
      readonly totalCents: number;
      /** The tax in it. */
      readonly taxCents: number;
      /** What is due after the account's balance; more than the total when an earlier bill left an amount. */
      readonly dueCents: number;
      /** Whether that is too small to charge today, so it goes on the next bill. */
      readonly belowMinimum: boolean;
    };
    /** Whether a scheduled cancellation is taken back once the change is paid. */
    readonly resumesRenewal: boolean;
  });

/** What one account has spent of the two allowances counted account-wide. */
export interface AccountUsage {
  /** How many team studios this account currently administers. */
  readonly teamStudios: number;
  /** Live bytes across the studios this account controls. */
  readonly storageBytes: number;
}

/**
 * Everything the membership panel shows, in one answer.
 *
 * The contract of `GET /api/v1/account/membership`, which is why it is here
 * rather than beside the service that assembles it: both ends read this shape,
 * and a second declaration on the web side is how the two would drift.
 */
export interface AccountMembership {
  /** The tier stored on this account. */
  readonly tier: MembershipTier;
  /**
   * That tier's seven ceilings, or `null` for `enterprise`.
   *
   * `null` says "this tier's ceilings do not come from configuration", which
   * is a real state rather than a failure: they are agreed per customer, and
   * asking for them throws on purpose so that nobody can quietly invent a set.
   * A read that genuinely fails still fails.
   */
  readonly limits: MembershipLimits | null;
  /** How much of the account-level allowances is spent. */
  readonly usage: AccountUsage;
  /**
   * The storage ceiling in bytes: the tier's, or an active enterprise
   * agreement's; null for an enterprise account without an agreement, whose
   * storage is not capped.
   */
  readonly storageLimitBytes: number | null;
  /** The tiers offered for comparison, in ascending order. */
  readonly catalog: readonly TierOffer[];
  /**
   * What the account's subscription is doing.
   *
   * Null means one thing and one thing only: this deployment sells no
   * subscriptions. That is what makes the panel hide every subscription
   * control on a self-hosted install without the front end needing to know
   * why. An account that simply has not bought one gets a summary saying so
   * (`state: "none"`) — it is the state the offers exist for.
   */
  readonly subscription: SubscriptionSummary | null;
  /** Whether the quoted prices include tax; absent means they do not (inner#2158). */
  readonly taxIncluded?: boolean;
  /**
   * How this deployment sells memberships, whether or not the account holds
   * one: a first purchase on a prepaid deployment is confirmed behind its
   * consent too. Absent when no read of the billing service has said yet; the
   * page then goes by the membership the account holds (inner#2158 §13).
   */
  readonly planKind?: PlanKind;
  /**
   * What upgrading a running prepaid term to each higher tier costs now, or
   * null when there is nothing to upgrade or no quote could be read (inner#2158).
   */
  readonly upgradeQuotes?: Readonly<Partial<Record<SubscribableMembershipTier, { readonly amountCents: number; readonly currency: string }>>> | null;
}

/** Which card is being drawn: a comparable tier, or the local sales card. */
export type MembershipCard = ComparableMembershipTier | "enterprise";

/** What a card offers the user. */
export type CardAction =
  | "blank"
  | "current"
  | "choose"
  | "move"
  | "inProgress"
  | "contactSales"
  | "renew"
  | "upgrade";

/** Everything {@link cardAction} reads. */
export interface CardActionInput {
  /** The card being drawn. */
  readonly card: MembershipCard;
  /** Which period the switcher is on. */
  readonly selectedPeriod: BillingPeriod;
  /**
   * The tier in force on the account, which is not always the tier paid for.
   *
   * One of the three on the price list: the cards are only drawn for an
   * account that has a position on it, and rule 7 compares that position.
   */
  readonly accountTier: ComparableMembershipTier;
  /** Whether this deployment sells subscriptions at all. */
  readonly sellsSubscriptions: boolean;
  /** Which situation the subscription is in. */
  readonly situation: SubscriptionSituation;
  /** The period of the stored subscription, null when there is none. */
  readonly heldPeriod: BillingPeriod | null;
  /** Whether a move is on offer, waiting, or withheld. */
  readonly move: MoveOffer;
  /** How the held membership is paid for; absent means `auto_renewing` (inner#2158). */
  readonly planKind?: PlanKind;
  /**
   * The tier a prepaid term was bought on, which a grant may have put below
   * the tier in force: renewing and upgrading count from it, as the press
   * does (inner#2158 §13). Absent means the tier in force.
   */
  readonly heldTier?: ComparableMembershipTier;
  /**
   * Whether the card has a price for the period the switcher is on (on a
   * prepaid panel, which has none, the period the panel quotes); absent means
   * it has. An unpriced card offers no purchase, renewal, upgrade or
   * move: nobody can agree to pay an amount they cannot see.
   */
  readonly priced?: boolean;
}

/** The actions that take the user to a payment. */
const PAID_ACTIONS: ReadonlySet<CardAction> = new Set(["choose", "move", "renew", "upgrade"]);

/**
 * What one tier card offers, for the period the switcher is on.
 *
 * Nine conditions, the first match winning, in one place rather than spread
 * through the markup: what the card shows and what the server accepts have to
 * be the same answer. A card drawn where `changePlan` refuses is an entrance
 * into an error; a card left blank where it accepts is a purchase nobody can
 * make.
 *
 * Nothing here explains a refusal. A card that cannot be reached is blank,
 * and whatever arrives at the endpoint anyway called it directly.
 * @param input - The account, the deployment, and which card is being drawn.
 * @returns What that card offers.
 */
export function cardAction(input: CardActionInput): CardAction {
  const action = offeredAction(input);
  return input.priced === false && PAID_ACTIONS.has(action) ? "blank" : action;
}

/**
 * {@link cardAction} before the price check.
 * @param input - The account, the deployment, and which card is being drawn.
 * @returns What that card would offer were its price known.
 */
function offeredAction(input: CardActionInput): CardAction {
  // 1. The sales card sits above the "sells nothing" rule: it sells no
  //    subscription either, so a deployment with no price list still shows it.
  if (input.card === "enterprise") return "contactSales";

  // 2. A deployment that sells nothing has no entrances and no switcher.
  if (!input.sellsSubscriptions) return "blank";

  // What the account holds. Only a subscription that can still be acted on
  // counts: a first invoice that has not settled leaves a row with a period
  // while the account is still on `base`, and reading that as "held" marks
  // the Starter card current and makes the badge flicker with the switcher.
  const holds =
    holdsActionableSubscription(input.situation) && input.heldPeriod !== null;
  // No assertion on the period: `holds` is inferred as a type predicate, so
  // the branch below already knows it is not null.
  const held = holds
    ? { tier: input.accountTier, period: input.heldPeriod }
    : null;

  // A running prepaid term (inner#2158), whose panel has no period switcher:
  // the tier held renews, a higher tier upgrades, and the free tier and every lower
  // tier wait for the term to end. Once it has ended the rules below make
  // every priced card a first purchase again.
  if (held && input.planKind === "prepaid") {
    if (input.card === "base") return "blank";
    const step =
      COMPARABLE_MEMBERSHIP_TIERS.indexOf(input.card) -
      COMPARABLE_MEMBERSHIP_TIERS.indexOf(input.heldTier ?? held.tier);
    return step === 0 ? "renew" : step > 0 ? "upgrade" : "blank";
  }

  // 3. The card they are on, for the period they are on.
  if (held && input.card === held.tier && input.selectedPeriod === held.period) {
    return "current";
  }

  // 4. The free tier is not sold.
  if (input.card === "base") return "blank";

  // 5. Above rule 7 on purpose: while Stripe retries a failing card, every
  //    entrance goes, including the ones that would otherwise be reachable.
  if (input.move === "withheld") return "blank";

  // 6. Nothing to move from, so this is a first purchase.
  if (!held) return "choose";

  // 7. Dropping a tier or shortening a period is never on offer.
  if (
    !canMoveTo(held, { tier: input.card, period: input.selectedPeriod })
  ) {
    return "blank";
  }

  // 8. A move already made, waiting on its invoice.
  if (input.move === "pending") return "inProgress";

  // 9. Everything left is a move this account may make.
  return "move";
}
