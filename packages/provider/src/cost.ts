// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

/** A number leaf of an upstream answer: a value that is not a finite number reads as absent. */
export const numberLeaf = z.number().optional().catch(undefined);

/** A serializable handle to look a cost up later; its content belongs to the upstream that issued it. */
export interface CostLookup {
  upstream: string;
  [key: string]: unknown;
}

/** The token buckets one model call used; reasoning is part of output. */
export interface TokenBuckets {
  input: number;
  cachedInput: number;
  output: number;
  reasoning: number;
}

/** Whose keys paid a call: the deployment's (ours) or an account's (the user's). */
export type Payer = "deployment" | "account";

/** Where a known amount came from: the upstream's answer, its billing records, or our price table. */
export type CostSource = "reported" | "billing" | "price_table";

/**
 * What an upstream's answer says a call cost, before it is a Cost: only `rate` turns it into one, so the top-up fee is
 * applied exactly where the raw amount enters and never again. A charged amount has its own `state`, so a Cost cannot
 * be handed where a charge belongs.
 */
export type UpstreamCharge =
  | { state: "charged"; usd: number; source: CostSource; tokens?: TokenBuckets }
  | { state: "pending"; lookup: CostLookup }
  | { state: "missing"; reason: string; tokens?: TokenBuckets };

/** The ways an upstream reader states a charge. */
export const charge = {
  /**
   * An amount the upstream reported or billed, or our price table priced.
   * @param usd - The raw amount in USD.
   * @param source - Where it came from.
   * @param tokens - The call's token buckets, when known.
   * @returns The charge.
   */
  known(usd: number, source: CostSource, tokens?: TokenBuckets): UpstreamCharge {
    return { state: "charged", usd, source, ...(tokens === undefined ? {} : { tokens }) };
  },
  /**
   * An amount to look up later.
   * @param lookup - The handle the upstream issued.
   * @returns The charge.
   */
  pending(lookup: CostLookup): UpstreamCharge {
    return { state: "pending", lookup };
  },
  /**
   * An amount nothing says.
   * @param reason - Why.
   * @param tokens - The call's token buckets, when known.
   * @returns The charge.
   */
  missing(reason: string, tokens?: TokenBuckets): UpstreamCharge {
    return { state: "missing", reason, ...(tokens === undefined ? {} : { tokens }) };
  },
};

/** Who billed a charge, whose keys paid it, and the top-up fee that upstream's credits carry. */
export interface ChargeTerms {
  upstream: string;
  owner: Payer;
  /** The fee as a fraction (0.055 for 5.5%); 0 when the upstream's credits carry none. */
  fee: number;
}

/**
 * Turn an upstream's charge into a Cost: the one place the top-up fee is applied. A charge on our keys with a fee is
 * multiplied by one plus it and keeps the raw amount as `upstreamUsd`; an account's own key never pays our fee.
 * @param raw - What the upstream's answer said.
 * @param terms - Who billed it, whose keys paid, and the fee.
 * @returns The Cost.
 * @throws {Error} When handed something that is not a charge, such as a Cost already rated.
 */
export function rate(raw: UpstreamCharge, terms: ChargeTerms): Cost {
  switch (raw.state) {
    case "charged": {
      const { usd, source, tokens } = raw;
      const base = { state: "known" as const, source, ...(tokens === undefined ? {} : { tokens }), upstream: terms.upstream };
      return terms.owner === "account" || terms.fee <= 0 ? { ...base, usd } : { ...base, usd: usd * (1 + terms.fee), upstreamUsd: usd };
    }
    case "pending":
      return { state: "pending", lookup: raw.lookup };
    case "missing":
      return { state: "missing", reason: raw.reason, ...(raw.tokens === undefined ? {} : { tokens: raw.tokens }), upstream: terms.upstream };
    default:
      throw new Error(`rate takes an upstream charge, not ${String((raw as { state?: unknown }).state)}`);
  }
}

/**
 * What one paid call cost. `payer` says whose keys paid it: every cost an account's keys paid carries `account`, and a
 * cost the deployment's keys paid carries `deployment` when it sits beside an account's (a media run whose description
 * ran on other keys than its media steps); without it the deployment paid. An account's pending lookup also carries
 * `payer: "account"`, and is looked up only with that account's keys. An account-paid cost of a media run's description
 * step names the `upstream` that billed it (a pending one names it in its lookup), so the caller can tell it from the
 * media steps' costs when each part ran on another of the account's keys.
 */
export type Cost =
  | { state: "known"; usd: number; tokens?: TokenBuckets; source: CostSource; payer?: Payer; upstream?: string; upstreamUsd?: number; part?: RunPart }
  | { state: "pending"; lookup: CostLookup; payer?: Payer; part?: RunPart }
  | { state: "missing"; reason: string; tokens?: TokenBuckets; payer?: Payer; upstream?: string; part?: RunPart };

/**
 * Which part of a media run a cost paid for: its media steps or its description step (inner#2160). A run on an account's
 * keys marks every cost with it (a pending one in its lookup too), so the caller asks and records it with that part's key
 * even when both parts ran on one upstream; a cost without it (one written before, or a run wholly on ours) is told by
 * its upstream.
 */
export type RunPart = "media" | "llm";

/**
 * A cost a call could not hand over in a finish: a lookup, which names its upstream, or a missing cost with the
 * upstream that billed it, since nothing else tells the caller who served a call that never ended.
 */
export type PendingCost = Extract<Cost, { state: "pending" }> | (Extract<Cost, { state: "missing" }> & { upstream: string });


const tokenCount = z.number().int().nonnegative();
const payer = z.enum(["deployment", "account"]).optional();
const upstream = z.string().min(1).optional();
const part = z.enum(["media", "llm"]).optional();

/** The token buckets of a Cost, as JSON carries them. */
const tokenBucketsSchema = z.strictObject({ input: tokenCount, cachedInput: tokenCount, output: tokenCount, reasoning: tokenCount });

/**
 * A Cost as JSON carries it across processes (the web-animation job's report, a queued lookup): the caller reads one
 * back with this rather than trusting its shape.
 */
export const costSchema: z.ZodType<Cost> = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("known"), usd: z.number().finite().nonnegative(), tokens: tokenBucketsSchema.optional(), source: z.enum(["reported", "billing", "price_table"]), payer, upstream, upstreamUsd: z.number().finite().nonnegative().optional(), part }),
  z.strictObject({ state: z.literal("pending"), lookup: z.looseObject({ upstream: z.string().min(1) }), payer, part }),
  z.strictObject({ state: z.literal("missing"), reason: z.string(), tokens: tokenBucketsSchema.optional(), payer, upstream, part }),
]);

/**
 * A cost marked with whose keys paid it: an account's pending lookup also records the owner it is looked up with.
 * @param payer - Who paid, or undefined to leave the cost as it is (the deployment, with nothing else beside it).
 * @returns The marking.
 */
export function paidBy(payer: Payer | undefined): (cost: Cost) => Cost {
  if (payer === undefined) return (cost) => cost;
  return (cost) => (cost.state === "pending" && payer === "account" ? { ...cost, lookup: { ...cost.lookup, payer }, payer } : { ...cost, payer });
}
