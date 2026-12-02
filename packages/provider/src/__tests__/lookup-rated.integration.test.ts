// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CostLookup } from "../cost.js";
import { billing, fakeUpstream, type FakeUpstream, type Reply } from "../media/__tests__/fake-upstream.js";
import { createProvider } from "../provider.js";
import { accountKeys } from "./keys-harness.js";
import { feeArb, rawCharged, withFees } from "./rated-harness.js";

// Property (critical path): a cost left pending and looked up later is the upstream's raw amount, rated once, on the
// keys that ran the call: times one plus the upstream's top-up fee on our keys, the raw amount on an account's own.

let fake: FakeUpstream;

beforeEach(async () => {
  fake = await fakeUpstream();
});

afterEach(async () => {
  await fake.close();
});

type Kind = "openrouter" | "wavespeed" | "fal" | "sandbase";
type Answer = "charged" | "notYet" | "refused";

/**
 * What one upstream's cost query answers.
 * @param kind - The upstream's kind.
 * @param answer - Whether it states the amount, has none yet, or refuses the query.
 * @param usd - The amount it states.
 * @returns The reply.
 */
function costReply(kind: Kind, answer: Answer, usd: number): Reply {
  if (answer === "refused") return { status: 400, body: { error: "bad request" } };
  switch (kind) {
    case "openrouter":
      return { status: 200, body: { data: answer === "charged" ? { total_cost: usd, native_tokens_prompt: 1, native_tokens_completion: 1 } : {} } };
    case "wavespeed":
      return answer === "charged" ? billing([{ type: "deduct", price: usd }]) : { status: 200, body: { code: 200, data: { items: [] } } };
    case "fal":
      return { status: 200, body: { billing_events: answer === "charged" ? [{ request_id: "p1", cost_total: usd, quantity: 1 }] : [], has_more: false } };
    case "sandbase":
      // A decimal string, as SandBase writes it: a power of two 2 ** -k has exactly k digits after the point.
      return { status: 200, body: { id: "p1", settled: answer === "charged", currency: "USD", cost: usd.toFixed(-Math.log2(usd)) } };
  }
}

/**
 * The lookup a call of one upstream kind left pending.
 * @param kind - The upstream's kind.
 * @returns The lookup.
 */
const lookupOf = (kind: Kind): CostLookup => (kind === "openrouter" ? { upstream: kind, generationId: "gen-1" } : { upstream: kind, predictionId: "p1" });

describe("a pending cost looked up later is rated once (critical path)", () => {
  it("property: whatever the upstream's cost query answers, on whoever's keys, with or without a fee, on the last attempt or not", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Kind>("openrouter", "wavespeed", "fal", "sandbase"),
        fc.constantFrom<Answer>("charged", "notYet", "refused"),
        fc.integer({ min: 1, max: 40 }),
        feeArb,
        fc.boolean(),
        fc.boolean(),
        async (kind, answer, k, fee, onAccount, lastAttempt) => {
          const usd = 2 ** -k;
          fake.answer(() => costReply(kind, answer, usd));
          const upstreams = withFees({
            [kind]: { kind, base_url: kind === "sandbase" ? `${fake.url}/v1` : fake.url, key_env: "KEY", ...(kind === "fal" ? { billing_url: fake.url } : {}) },
          }, { [kind]: fee });
          const provider = createProvider({ config: { upstreams, media: { models: {} } }, keyOf: () => "ours", llmMaxRetries: 0, cleanText: (t) => t });
          const lookup = onAccount ? { ...lookupOf(kind), payer: "account" } : lookupOf(kind);
          const found = await provider.cost.lookup(lookup, { lastAttempt, ...(onAccount ? { keys: accountKeys({ [kind]: "theirs" }) } : {}) });
          if (onAccount) expect(found.payer).toBe("account");
          if (answer === "charged") {
            expect(found.state).toBe("known");
            expect(rawCharged(found, { [kind]: fee })).toBe(usd);
            return;
          }
          // A refused query was already sent three times by the transport, so it is missing at once; an amount the
          // upstream has not recorded yet stays pending until the last attempt.
          expect(found.state).toBe(answer === "refused" || lastAttempt ? "missing" : "pending");
          if (found.state === "missing") expect(found.upstream).toBe(kind);
          if (found.state === "pending") expect(found.lookup.upstream).toBe(kind);
        },
      ),
      { numRuns: 120 },
    );
  });
});
