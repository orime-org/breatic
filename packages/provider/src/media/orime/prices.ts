// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Our own gateway's prices (inner#2339): `GET {base_url}/pricing` answers each media model's pricing rule in our own
 * format, the gateway's discounts and its markup on the key that reads it already in it. The rules are read with the
 * deployment's key and read again once they are due, as they are used; a read that fails keeps the last rules.
 */

import { z } from "zod";
import type { ProviderConfig } from "@provider/config/schema.js";
import { answerText, isSuccess, parsed, send, sideBounds } from "@provider/http/request.js";
import { keyFor, type KeySet } from "@provider/keys.js";
import type { PublishedPrices } from "@provider/media/adapter.js";
import { pricingRuleSchema, type PricingRule } from "@provider/pricing/estimate.js";

/** The largest price list read. */
const MAX_PRICES_BYTES = 4 * 1024 * 1024;

/** The gateway's price list, as far as it is read; a rule it cannot read is left out. */
const priceListSchema = z.looseObject({
  data: z.array(z.looseObject({ model: z.string(), pricing: z.unknown() })),
});

/**
 * The exclusive gateway's prices on the deployment's keys.
 * @param config - The validated configuration.
 * @param upstream - The exclusive upstream the deployment's keys reach.
 * @param keys - The deployment's keys.
 * @returns Its prices.
 * @throws {MalformedKey} When the key is not printable ASCII.
 */
export function gatewayPrices(config: ProviderConfig, upstream: string, keys: KeySet): PublishedPrices {
  const url = `${config.upstreams[upstream]!.base_url}/pricing`;
  const key = keyFor(keys, upstream);
  const interval = config.exclusive!.priceRefreshMs;
  let rules = new Map<string, PricingRule>();
  let etag: string | undefined;
  let dueAt = 0;
  let reading: Promise<void> | undefined;

  /**
   * Read the list once: new rules replace the old, a 304 keeps them, and anything else keeps them until the next read.
   * @returns Once the list is read or the read failed.
   */
  const read = async (): Promise<void> => {
    try {
      const bounds = { replaySafe: true, ...sideBounds() };
      const response = await send({ url, method: "GET", headers: { authorization: `Bearer ${key}`, accept: "application/json", ...(etag === undefined ? {} : { "if-none-match": etag }) } }, bounds);
      if (response.status === 304) return;
      const text = await answerText(url, response, MAX_PRICES_BYTES, Math.max(1, bounds.deadlineAt - Date.now()), bounds);
      if (!isSuccess(response.status)) return;
      const list = priceListSchema.safeParse(parsed(text));
      if (!list.success) return;
      rules = new Map(list.data.data.flatMap(({ model, pricing }) => {
        const rule = pricingRuleSchema.safeParse(pricing);
        return rule.success ? [[model, rule.data] as const] : [];
      }));
      etag = response.headers.get("etag") ?? undefined;
    } catch {
      // The last rules stand until the next read, which comes when they are due.
    } finally {
      dueAt = Date.now() + interval;
    }
  };

  /**
   * Read the list, or join the read under way.
   * @returns Once the read ends.
   */
  const refresh = (): Promise<void> => {
    reading ??= read().finally(() => {
      reading = undefined;
    });
    return reading;
  };

  return {
    ruleOf(model) {
      if (Date.now() >= dueAt) void refresh();
      return rules.get(model);
    },
    refresh,
  };
}
