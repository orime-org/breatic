// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { estimateCost, orderByPrice } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { createMediaRunner } from "../runner.js";

// A media run on the default route goes to the upstream that is cheapest for it after each upstream's top-up fee,
// equal prices by weight; the estimate the user is shown names that same upstream (inner#2160).

const NAMES = ["ws", "fal", "sandbase"] as const;
const KINDS = { ws: "wavespeed", fal: "fal", sandbase: "sandbase" } as const;

/**
 * A provider whose one model is bound to three upstreams at flat prices, each upstream's credits carrying a fee.
 * @param prices - Each upstream's price, in millionths of a dollar.
 * @param fees - Each upstream's top-up fee.
 * @param keyed - Which upstreams have a key.
 * @returns The provider.
 */
function priced(prices: readonly number[], fees: readonly number[], keyed: readonly boolean[]): ReturnType<typeof createProvider> {
  return createProvider({
    config: {
      upstreams: Object.fromEntries(NAMES.map((n, i) => [n, {
        kind: KINDS[n],
        base_url: "https://x.example",
        key_env: `${n.toUpperCase()}_KEY`,
        ...(n === "fal" ? { billing_url: "https://x.example/v1" } : {}),
        ...(fees[i] === 0 ? {} : { top_up_fee: fees[i] }),
      }])),
      media: {
        models: {
          m: {
            upstreams: NAMES.map((upstream, i) => ({
              upstream,
              weight: i + 1,
              model_id: "m",
              ...(upstream === "fal" ? { output_field: "video" } : {}),
              pricing: { kind: "formula" as const, base_price: prices[i]!, formula: "", discount_rate: 100 },
            })),
          },
        },
      },
    },
    keyOf: (env) => (keyed[NAMES.findIndex((n) => `${n.toUpperCase()}_KEY` === env)] ? "k" : undefined),
    llmMaxRetries: 0,
    cleanText: (t) => t,
  });
}

const options = { idempotencyKey: "t1", sourceKeys: {}, clones: [], durations: {} };
const prepared = { params: {}, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] };

describe("the default route of a media run (critical path)", () => {
  it("property: the run opens on the upstream the default estimate names, the head of the price order after fees", async () => {
    await fc.assert(fc.asyncProperty(
      fc.tuple(...NAMES.map(() => fc.integer({ min: 0, max: 1_000 }).map((n) => n * 1_000))),
      fc.tuple(...NAMES.map(() => fc.constantFrom(0, 0, 0.055, 0.5, 0.9))),
      fc.tuple(...NAMES.map(() => fc.constantFrom(true, true, false))),
      async (prices, fees, keyed) => {
        const provider = priced(prices, fees, keyed);
        const runner = createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
        const rules = provider.pricingRules("m");
        const estimate = await estimateCost(rules, provider.availability("m"), prepared, { mode: "default" });
        const [head] = await orderByPrice(rules, provider.availability("m"), prepared);
        const answer = await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, options);
        if (head === undefined) {
          expect(estimate).toBeNull();
          expect(answer.state).toBe("failed");
          return;
        }
        if (answer.state !== "send") throw new Error(`expected a send, got ${answer.state}`);
        const opened = (answer.ticket as { upstream?: unknown }).upstream;
        expect(estimate?.upstream).toBe(head.upstream);
        expect(opened).toBe(head.upstream);
        expect(estimate).toEqual(await estimateCost(rules, provider.availability("m"), prepared, { mode: "cheapest" }));
      },
    ));
  });

  it("opens a run on a cheaper upstream of larger weight, and keeps the caller's route on the ticket", async () => {
    const provider = priced([300_000, 100_000, 200_000], [0, 0, 0], [true, true, true]);
    const runner = createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
    const answer = await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, options);
    expect(answer).toMatchObject({ state: "send", ticket: { upstream: "fal", next: ["sandbase", "ws"], route: { mode: "default" } } });
  });
});
