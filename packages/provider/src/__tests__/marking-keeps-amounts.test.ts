// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { charge, costSchema, paidBy, rate, type Cost, type CostSource, type Payer } from "../cost.js";
import { markCostsOf, UpstreamRequestRejected } from "../errors.js";
import { paidAsMarked, paidInRun, paidOn, type KeySet } from "../keys.js";

// Property (critical path): the top-up fee is applied only where an upstream's charge becomes a Cost (`rate`); every
// marking of whose keys paid, and the JSON trip a cost takes across processes, leaves its amounts as they are.

const payerArb = fc.constantFrom<Payer>("deployment", "account");

/** A Cost as rate makes one: any charge, on any keys, with any fee. */
const costArb: fc.Arbitrary<Cost> = fc
  .record({
    state: fc.constantFrom("charged", "pending", "missing"),
    k: fc.integer({ min: 0, max: 60 }),
    source: fc.constantFrom<CostSource>("reported", "billing", "price_table"),
    upstream: fc.constantFrom("openrouter", "wavespeed", "fal"),
    owner: payerArb,
    fee: fc.constantFrom(0, 0.055, 0.5),
  })
  .map(({ state, k, source, upstream, owner, fee }) => {
    const raw = state === "charged" ? charge.known(2 ** -k, source) : state === "pending" ? charge.pending({ upstream, generationId: `gen-${k}` }) : charge.missing("no cost");
    return rate(raw, { upstream, owner, fee });
  });

/**
 * The amounts of a cost.
 * @param cost - The cost.
 * @returns Its usd and upstreamUsd, or nothing for a cost with no amount.
 */
const amounts = (cost: Cost): { usd?: number; upstreamUsd?: number } => (cost.state === "known" ? { usd: cost.usd, upstreamUsd: cost.upstreamUsd } : {});

/**
 * A key set of one owner.
 * @param owner - Whose keys.
 * @returns The set.
 */
const keysOf = (owner: Payer): KeySet => ({ owner, keyOf: () => "k" });

describe("marking whose keys paid never touches an amount (critical path)", () => {
  it("property: paidBy, paidOn, paidInRun, paidAsMarked, markCostsOf and a JSON round trip keep usd and upstreamUsd", () => {
    fc.assert(
      fc.property(
        fc.array(costArb, { minLength: 1, maxLength: 5 }),
        fc.option(payerArb, { nil: undefined }),
        payerArb,
        fc.record({ keysOwner: fc.option(payerArb, { nil: undefined }), llmKeysOwner: fc.option(payerArb, { nil: undefined }) }),
        fc.constantFrom<"media" | "llm">("media", "llm"),
        (costs, marked, owner, owners, part) => {
          const marks: ((cost: Cost) => Cost)[] = [
            paidBy(marked),
            paidOn(keysOf(owner)),
            paidInRun({ ...(owners.keysOwner === undefined ? {} : { keysOwner: owners.keysOwner }), ...(owners.llmKeysOwner === undefined ? {} : { llmKeysOwner: owners.llmKeysOwner }) }, part),
            paidAsMarked(marked === undefined ? undefined : { payer: marked }),
          ];
          for (const mark of marks) {
            expect(costs.map(mark).map(amounts)).toEqual(costs.map(amounts));
            // Marking twice is marking once: a second pass changes nothing.
            expect(costs.map(mark).map(mark)).toEqual(costs.map(mark));
          }
          const error = new UpstreamRequestRejected("m", "openrouter", "refused", [...costs]);
          markCostsOf(error, marks[1]!);
          expect(error.costs.map(amounts)).toEqual(costs.map(amounts));
          const carried = costs.map((cost) => costSchema.parse(JSON.parse(JSON.stringify(cost))));
          expect(carried).toEqual(costs);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("a run's costs on an account's keys name the part of the run they paid for (inner#2160)", () => {
  const known = rate(charge.known(1, "reported"), { upstream: "openrouter", owner: "account", fee: 0.055 });
  const pending = rate(charge.pending({ upstream: "openrouter", generationId: "gen-1" }), { upstream: "openrouter", owner: "account", fee: 0.055 });

  it("marks the media steps' costs media and the description's llm, a pending cost's lookup as well", () => {
    expect(paidInRun({ keysOwner: "account" }, "media")(known)).toMatchObject({ payer: "account", part: "media" });
    expect(paidInRun({ keysOwner: "account" }, "llm")(known)).toMatchObject({ payer: "deployment", part: "llm" });
    expect(paidInRun({ keysOwner: "account", llmKeysOwner: "account" }, "media")(pending)).toMatchObject({
      payer: "account",
      part: "media",
      lookup: { upstream: "openrouter", generationId: "gen-1", payer: "account", part: "media" },
    });
  });

  it("leaves a run wholly on the deployment's keys unmarked", () => {
    expect(paidInRun({}, "media")(known)).toEqual(known);
  });

  it("carries the part across processes, and still reads a cost written before it had one", () => {
    const marked = paidInRun({ keysOwner: "account" }, "media")(pending);
    expect(costSchema.parse(JSON.parse(JSON.stringify(marked)))).toEqual(marked);
    expect(costSchema.parse({ state: "known", usd: 1, source: "reported", payer: "account", upstream: "openrouter" })).not.toHaveProperty("part");
    expect(() => costSchema.parse({ state: "known", usd: 1, source: "reported", part: "video" })).toThrow();
  });
});
