// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertBindsCatalog, parseProviderConfig, ProviderConfigError, type ProviderConfigInput } from "../../config/schema.js";
import { createProvider, type Provider } from "../../provider.js";
import { estimateCost, parsePricingRules, type EstimateInput } from "../../pricing/estimate.js";
import { createMediaRunner, type MediaAnswer, type MediaRunner } from "../runner.js";
import { accepted, fakeUpstream, type FakeUpstream, type Reply } from "./fake-upstream.js";

/**
 * A flat pricing rule in our format.
 * @param microUsd - What one run costs, in millionths of a USD.
 * @returns The rule.
 */
const flat = (microUsd: number): Record<string, unknown> => ({ kind: "formula", base_price: microUsd, formula: '{"total_price": base_price}', discount_rate: 100 });

let gw: FakeUpstream;
let ws: FakeUpstream;
let or: FakeUpstream;

beforeEach(async () => {
  [gw, ws, or] = await Promise.all([fakeUpstream(), fakeUpstream(), fakeUpstream()]);
});

afterEach(async () => {
  await Promise.all([gw.close(), ws.close(), or.close()]);
});

/** How the model `hw` is switched to its Prime model by its `prime` param. */
const SWITCH = { param: "prime", values: { true: "hw-prime" } };

/**
 * A configuration with one model a switch sends to another upstream model: WaveSpeed first, OpenRouter after it.
 * @param model - Fields of the model's entry to change.
 * @returns The raw configuration.
 */
function config(model: Record<string, unknown> = {}): ProviderConfigInput {
  return {
    upstreams: {
      orime: { kind: "orime", base_url: `${gw.url}/v1`, key_env: "ORIME_API_KEY", exclusive: true, price_refresh_ms: 40 },
      wavespeed: { kind: "wavespeed", base_url: ws.url, key_env: "WS_KEY" },
      openrouter: { kind: "openrouter", base_url: `${or.url}/api/v1`, key_env: "OR_KEY" },
    },
    media: {
      models: {
        hw: {
          model_by: SWITCH,
          upstreams: [
            {
              upstream: "wavespeed",
              weight: 1,
              model_id: "alibaba/happywan/text-to-video",
              model_id_by: { true: "alibaba/happywan-prime/text-to-video" },
              prompt_field: "prompt",
              params: { duration: { field: "duration" } },
              pricing: flat(100_000),
            },
            {
              upstream: "openrouter",
              weight: 2,
              model_id: "alibaba/happywan",
              model_id_by: { true: "alibaba/happywan-prime" },
              api: "video",
              prompt_field: "prompt",
              params: { duration: { field: "duration" } },
              pricing: flat(200_000),
            },
          ],
          ...model,
        },
      },
    },
  };
}

/**
 * A provider and runner over the fakes.
 * @param keys - The deployment's keys.
 * @returns The provider and the runner.
 */
function setup(keys: Record<string, string>): { provider: Provider; run: MediaRunner } {
  const provider = createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
  return { provider, run: createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 2_000 }, pollIntervalMs: 0 }) };
}

const DIRECT = { WS_KEY: "ws-key", OR_KEY: "or-key" };
const GATEWAY = { ORIME_API_KEY: "og-key", WS_KEY: "ws-key", OR_KEY: "or-key" };
const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const PLAN = { idempotencyKey: "task-1", sourceKeys: {}, clones: [], durations: {} };

/**
 * Plan a run of `hw` and send its first call.
 * @param run - The runner.
 * @param prime - The switch's value.
 * @returns The answer to the send.
 */
async function sent(run: MediaRunner, prime: boolean): Promise<MediaAnswer> {
  const first = await run.plan("hw", { prompt: "a fox", params: { duration: 5, prime } }, { mode: "default" }, PLAN);
  expect(first.state, JSON.stringify(first)).toBe("send");
  return run.send((first as Extract<MediaAnswer, { state: "send" }>).ticket, live());
}

const submits = (fake: FakeUpstream): { path: string; body: unknown }[] => fake.seen.filter((s) => s.method === "POST").map(({ path, body }) => ({ path, body }));

describe("a param that switches the upstream model (inner#2350)", () => {
  describe("at load", () => {
    it("generates the gateway's binding with the model's switch, our model id as its default", () => {
      const parsed = parseProviderConfig(config());
      expect(parsed.exclusive?.bindings.hw).toMatchObject({ model_id: "hw", switch_param: "prime", model_id_by: SWITCH.values, passthrough: true });
    });

    it("refuses a binding that switches its model when the model declares no switch", () => {
      expect(() => parseProviderConfig(config({ model_by: undefined }))).toThrow(/hw: the binding to "wavespeed" has model_id_by, but the model declares no model_by/);
    });

    it("refuses a binding of a switched model that names no model for one of the switch's values, or for one it lacks", () => {
      const input = config();
      const [first, second] = input.media.models.hw!.upstreams as Record<string, unknown>[];
      delete first!.model_id_by;
      second!.model_id_by = { maybe: "alibaba/happywan-maybe" };
      expect(() => parseProviderConfig(input)).toThrow(ProviderConfigError);
      try {
        parseProviderConfig(input);
      } catch (error) {
        expect((error as ProviderConfigError).problems).toEqual(expect.arrayContaining([
          'hw: the binding to "wavespeed" names no model for value "true" of "prime", which the model switches on',
          'hw: the binding to "openrouter" names no model for value "true" of "prime", which the model switches on',
          'hw: the binding to "openrouter" names a model for value "maybe" of "prime", which the model does not switch on',
        ]));
      }
    });

    it("refuses a binding that sends or drops the switch param", () => {
      const input = config();
      const [first, second] = input.media.models.hw!.upstreams as Record<string, unknown>[];
      first!.params = { prime: { field: "prime" } };
      second!.drops = { prime: "*" };
      expect(() => parseProviderConfig(input)).toThrow(ProviderConfigError);
      try {
        parseProviderConfig(input);
      } catch (error) {
        expect((error as ProviderConfigError).problems).toEqual(expect.arrayContaining([
          'hw: the binding to "wavespeed" binds "prime", which only chooses the model',
          'hw: the binding to "openrouter" drops "prime", which only chooses the model',
        ]));
      }
    });

    it("counts the switch param as covered by every binding, and refuses a switch value the param does not offer", () => {
      const parsed = parseProviderConfig(config());
      const catalog = { models: [{ name: "hw", params: { duration: {}, prime: { values: [true, false] } } }] };
      expect(() => assertBindsCatalog(parsed, catalog)).not.toThrow();
      const oddInput = config({ model_by: { param: "prime", values: { maybe: "hw-maybe" } } });
      for (const binding of oddInput.media.models.hw!.upstreams) binding.model_id_by = { maybe: `${binding.model_id}-maybe` };
      const odd = parseProviderConfig(oddInput);
      expect(() => assertBindsCatalog(odd, catalog)).toThrow(/hw: the model switches to "hw-maybe" for value "maybe" of "prime", which the param does not offer/);
    });
  });

  describe("on the deployment's direct keys", () => {
    it("submits a Prime run to WaveSpeed's Prime model, and the body carries no switch", async () => {
      ws.answer(({ method }) => (method === "POST" ? accepted("p1") : undefined));
      await sent(setup(DIRECT).run, true);
      expect(submits(ws)).toEqual([{ path: "/alibaba/happywan-prime/text-to-video", body: { prompt: "a fox", duration: 5 } }]);
    });

    it("submits a run with the switch off to WaveSpeed's own model", async () => {
      ws.answer(({ method }) => (method === "POST" ? accepted("p1") : undefined));
      await sent(setup(DIRECT).run, false);
      expect(submits(ws)).toEqual([{ path: "/alibaba/happywan/text-to-video", body: { prompt: "a fox", duration: 5 } }]);
    });

    it("keeps the switch when the run moves on to OpenRouter", async () => {
      ws.answer(({ method }): Reply | undefined => (method === "POST" ? { status: 503, body: { message: "busy" } } : undefined));
      or.answer(({ method, path }) => (method === "POST" && path === "/api/v1/videos" ? { status: 202, body: { id: "gen-1", polling_url: "/api/v1/videos/gen-1", status: "pending" } } : undefined));
      const { run } = setup(DIRECT);
      let answer = await sent(run, true);
      for (let turn = 0; turn < 3 && answer.state === "send"; turn++) answer = await run.send(answer.ticket, live());
      expect(submits(or)).toEqual([{ path: "/api/v1/videos", body: { model: "alibaba/happywan-prime", prompt: "a fox", duration: 5 } }]);
    });
  });

  describe("on the gateway", () => {
    it("sends a Prime run to the gateway's Prime model, and the switch off to our own model id, neither carrying the switch", async () => {
      gw.answer(({ method, path }) => (method === "POST" && path === "/v1/tasks" ? { status: 202, body: { id: "t1", status: "queued", urls: { get: "/v1/tasks/t1" } } } : undefined));
      const { run } = setup(GATEWAY);
      await sent(run, true);
      await sent(run, false);
      expect(submits(gw).map((s) => s.body)).toEqual([
        { model: "hw-prime", input: { prompt: "a fox", duration: 5 } },
        { model: "hw", input: { prompt: "a fox", duration: 5 } },
      ]);
    });

    it("prices each value of the switch at the gateway's rule for the model it chooses, in the browser's read-back too", async () => {
      gw.answer(({ method, path }) => (method === "GET" && path === "/v1/pricing"
        ? { status: 200, body: { version: "v1", data: [{ model: "hw", pricing: flat(100_000) }, { model: "hw-prime", pricing: flat(140_000) }] }, headers: { etag: '"v1"' } }
        : undefined));
      const { provider } = setup(GATEWAY);
      for (let i = 0; i < 200 && !provider.pricingRules("hw").upstreams.some((u) => (u as { upstream: string }).upstream === "orime"); i++) {
        await new Promise((done) => setTimeout(done, 10));
      }
      const input = (prime: boolean): EstimateInput => ({ params: { duration: 5, prime }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
      expect(await provider.estimate("hw", input(true), { mode: "default" })).toEqual({ usd: 0.14, bound: "exact", upstream: "orime" });
      expect(await provider.estimate("hw", input(false), { mode: "default" })).toEqual({ usd: 0.1, bound: "exact", upstream: "orime" });
      const browser = parsePricingRules(JSON.parse(JSON.stringify(provider.pricingRules("hw"))));
      const availability = provider.availability("hw");
      expect(await estimateCost(browser, availability, input(true), { mode: "default" })).toEqual({ usd: 0.14, bound: "exact", upstream: "orime" });
      expect(await estimateCost(browser, availability, input(false), { mode: "default" })).toEqual({ usd: 0.1, bound: "exact", upstream: "orime" });
    });

    it("leaves a run unpriced whose chosen model the gateway has published no price for, and prices the other value", async () => {
      gw.answer(({ method, path }) => (method === "GET" && path === "/v1/pricing"
        ? { status: 200, body: { version: "v1", data: [{ model: "hw", pricing: flat(100_000) }] }, headers: { etag: '"v1"' } }
        : undefined));
      const { provider } = setup(GATEWAY);
      for (let i = 0; i < 200 && !provider.pricingRules("hw").upstreams.some((u) => (u as { upstream: string }).upstream === "orime"); i++) {
        await new Promise((done) => setTimeout(done, 10));
      }
      const input = (prime: boolean): EstimateInput => ({ params: { duration: 5, prime }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
      expect(await provider.estimate("hw", input(true), { mode: "default" })).toBeNull();
      expect(await provider.estimate("hw", input(false), { mode: "default" })).toEqual({ usd: 0.1, bound: "exact", upstream: "orime" });
      const browser = parsePricingRules(JSON.parse(JSON.stringify(provider.pricingRules("hw"))));
      expect(await estimateCost(browser, provider.availability("hw"), input(true), { mode: "default" })).toBeNull();
    });
  });
});
