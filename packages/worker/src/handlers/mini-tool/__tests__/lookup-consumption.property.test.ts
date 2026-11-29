// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model step's cost lookup as properties (inner#2048 execution design §12.4 "费用续查", §12.7 property row; inner#1953):
 * over any mix of costs our keys paid and costs the payer's own key paid, some already answered, and the payer's key row live,
 * deleted before the lookup, deleted between two lookups or never held, a lookup
 *
 * - answers every waiting cost exactly once, in order, and never asks again about one already answered;
 * - asks about a cost our keys paid without account keys, and about one the payer's key paid only with that key;
 * - records a cost the payer's key paid as `KEY_GONE` once its row is gone, never asking with ours;
 * - always ends (never throws for a gone key), so the settlement records it instead of deferring it again and again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolConsumptionRecord } from "@breatic/domain";
import { AccountKeyFailure, type Cost, type KeySet } from "@breatic/provider";

const h = vi.hoisted(() => ({ lookup: vi.fn(), keysById: vi.fn() }));
vi.mock("@breatic/domain", async (original) => ({
  ...await original<typeof domainModule>(), provider: () => ({ cost: { lookup: h.lookup } }), keysById: h.keysById,
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, warn: vi.fn(), error: vi.fn() } };
});

import { KEY_GONE } from "@worker/handlers/cost-wait.js";
import { lookupMiniToolConsumption } from "../lookup-consumption.js";

const KEY_ROW = "70000000-0000-4000-8000-000000000041";
const MEDIA: KeySet = { owner: "account", keyOf: (upstream: string) => (upstream === "wavespeed" ? "acct-ws" : undefined) };
const bound = { signal: new AbortController().signal, timeoutMs: 1234 };

/** One waiting cost of the generated step. */
interface Entry { payer: "deployment" | "account"; answered: boolean }

/**
 * A model step's pending consumption waiting on the given costs.
 * @param entries - Each cost: who paid it and whether an earlier lookup answered it.
 * @returns The consumption and each entry's lookup.
 */
function step(entries: readonly Entry[]): MiniToolConsumptionRecord {
  const waiting = entries.map((entry, index) => {
    const lookup = { upstream: "wavespeed", predictionId: `p-${index}` };
    const cost: Cost = entry.answered ? { state: "known", usd: 0.01 * (index + 1), source: "billing", payer: entry.payer }
      : { state: "pending", lookup, payer: entry.payer };
    return { lookup, cost };
  });
  return {
    schemaVersion: 1, consumptionKey: "4".repeat(64), identity: { kind: "provider", stepId: "30000000-0000-4000-8000-000000000041" },
    state: "pending", creditMultiplier: 2, chargeTo: "user", costUsd: null, costSource: null, raw: null, credits: null, containerPricing: null,
    servedBy: "wavespeed", costs: [], waiting, known: 0, attempts: 1, windowEndsAt: 1792920000000, nextLookupAt: 1792910000000,
  } as unknown as MiniToolConsumptionRecord;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("a model step's cost lookup over any payer mix and any key deletion (execution design §12.4)", () => {
  it("LP01 answers each cost once, in order, with the keys of whoever paid it, and a gone key's costs as KEY_GONE", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.record({ payer: fc.constantFrom("deployment" as const, "account" as const), answered: fc.boolean() }), { minLength: 1, maxLength: 6 }),
      fc.constantFrom("live" as const, "row_gone" as const, "lookup_says_gone" as const, "no_row" as const),
      fc.boolean(),
      async (entries, key, lastAttempt) => {
        h.lookup.mockReset(); h.keysById.mockReset();
        if (key === "row_gone") h.keysById.mockRejectedValue(new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" }));
        else h.keysById.mockResolvedValue({ keys: MEDIA });
        h.lookup.mockImplementation(async (_lookup: { predictionId: string }, options: { keys?: KeySet }) => {
          if (options.keys !== undefined && key === "lookup_says_gone") throw Object.assign(new Error("gone"), { kind: "account_key_missing" });
          return { state: "known", usd: 0.5, source: "billing", payer: options.keys === undefined ? "deployment" : "account" };
        });
        const consumption = step(entries);
        const keyId = key === "no_row" ? null : KEY_ROW;
        const found = await lookupMiniToolConsumption({ consumption, lastAttempt, keyId }, bound);
        if (!("costs" in found)) throw new Error("A model step's lookup answers each waiting cost");
        expect(found.state).toBe("looked_up");
        expect(found.costs).toHaveLength(entries.length);
        const waiting = (consumption as unknown as { waiting: { lookup: { predictionId: string }; cost: Cost }[] }).waiting;
        const asked = h.lookup.mock.calls.map((call) => (call[0] as { predictionId: string }).predictionId);
        // Each cost not yet answered is asked about at most once, in order; an answered one never.
        expect(new Set(asked).size).toBe(asked.length);
        expect(asked).toEqual(asked.slice().sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))));
        entries.forEach((entry, index) => {
          const id = `p-${index}`;
          const call = h.lookup.mock.calls.find((c) => (c[0] as { predictionId: string }).predictionId === id);
          if (entry.answered) {
            expect(call).toBeUndefined();
            expect(found.costs[index]).toEqual(waiting[index]!.cost);
            return;
          }
          if (entry.payer === "deployment") {
            // Ours: asked once, without account keys, with this lookup's lastAttempt.
            expect(call?.[1]).toEqual({ lastAttempt });
            return;
          }
          if (key === "live") {
            expect(call?.[1]).toEqual({ lastAttempt, keys: MEDIA });
            expect(found.costs[index]).toMatchObject({ state: "known", payer: "account" });
          } else {
            // Gone: never asked with our keys, recorded missing at 0 credits.
            expect(call === undefined || (call[1] as { keys?: KeySet }).keys === MEDIA).toBe(true);
            expect(found.costs[index]).toEqual(KEY_GONE);
          }
        });
      },
    ), { numRuns: 200 });
  });

  it("LP02 a key deleted between two lookups: what the first answered stays, the rest are KEY_GONE, and the second lookup ends", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (count) => {
      h.lookup.mockReset(); h.keysById.mockReset();
      // The first lookup finds the key and the upstream still pending; then the row is deleted.
      h.keysById.mockResolvedValueOnce({ keys: MEDIA }).mockRejectedValue(new AccountKeyFailure("", "account_key_missing", {}));
      h.lookup.mockImplementation(async (lookup: { upstream: string; predictionId: string }) => ({ state: "pending", lookup, payer: "account" }));
      const consumption = step(Array.from({ length: count }, () => ({ payer: "account" as const, answered: false })));
      const first = await lookupMiniToolConsumption({ consumption, lastAttempt: false, keyId: KEY_ROW }, bound);
      if (!("costs" in first)) throw new Error("A model step's lookup answers each waiting cost");
      const waiting = (consumption as unknown as { waiting: { lookup: unknown; cost: Cost }[] }).waiting;
      const again = { ...consumption, waiting: waiting.map((entry, index) => ({ ...entry, cost: first.costs[index] })) } as unknown as MiniToolConsumptionRecord;
      const second = await lookupMiniToolConsumption({ consumption: again, lastAttempt: false, keyId: KEY_ROW }, bound);
      if (!("costs" in second)) throw new Error("A model step's lookup answers each waiting cost");
      expect(second.costs).toEqual(Array.from({ length: count }, () => KEY_GONE));
    }), { numRuns: 50 });
  });
});
