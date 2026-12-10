// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoUpstreamAvailable } from "../../errors.js";
import { fakeUpstream, type FakeUpstream } from "../../media/__tests__/fake-upstream.js";
import { createProvider, type Provider } from "../../provider.js";
import { accountKeys } from "../../__tests__/keys-harness.js";
import type { CallWants } from "../api.js";
import { CHAT_REPLY, llmConfig, posted, startFakes, stopFakes, vendorReply, type LlmFakes } from "./llm-harness.js";

let fakes: LlmFakes;
let gw: FakeUpstream;

beforeEach(async () => {
  fakes = await startFakes();
  gw = await fakeUpstream(({ path }) => (path === "/v1/alpha/decisions" ? { status: 200, body: { likely: { p: 0.7 }, usage: { cost: 0.002 } } } : vendorReply(path)));
});

afterEach(async () => {
  await Promise.all([stopFakes(fakes), gw.close()]);
});

const OFF: CallWants = { thinking: false, cache: false };
/** Every key a deployment in transition holds: the gateway's and the direct ones it keeps for runs in flight. */
const ALL = { ORIME_API_KEY: "og-key", OPENROUTER_API_KEY: "or", DEEPSEEK_API_KEY: "ds", GOOGLE_API_KEY: "g", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" };

/**
 * A provider over the fakes, the gateway exclusive.
 * @param keys - The deployment's keys.
 * @returns The provider.
 */
function provider(keys: Record<string, string> = ALL): Provider {
  const config = llmConfig(fakes, true);
  config.upstreams.orime = { kind: "orime", base_url: `${gw.url}/v1`, key_env: "ORIME_API_KEY", exclusive: true };
  // A backend the deployment ignores puts OpenRouter's routing field on every call of the model, pinned or not.
  config.llm = { ...config.llm!, openrouter_ignore: { "deepseek/deepseek-v4-pro": ["open-inference"] } };
  return createProvider({ config, keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
}

/**
 * Run one chat call.
 * @param p - The provider.
 * @param model - Our model id.
 * @param route - How it chooses its upstream.
 * @param keys - The account's keys, when the call is on them.
 */
async function chat(p: Provider, model: string, route?: Parameters<Provider["llm"]["prepare"]>[2], keys?: Parameters<Provider["llm"]["prepare"]>[3]): Promise<void> {
  const prepared = p.llm.prepare(model, OFF, route, keys);
  await generateText({ model: prepared.model, prompt: "hi", ...prepared.options });
}

/**
 * The fakes other than the gateway that received any request.
 * @returns Their names.
 */
const directHit = (): string[] => Object.entries(fakes).filter(([, f]) => f.seen.length > 0).map(([name]) => name);

describe("LLM calls on our keys go only to the gateway (inner#2339)", () => {
  it("sends a chat call to the gateway's chat completions under our model id, on the gateway's key", async () => {
    await chat(provider(), "deepseek/deepseek-v4-pro");
    expect(gw.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/chat/completions"]);
    expect(posted(gw)[0]?.model).toBe("deepseek/deepseek-v4-pro");
    expect(gw.seen[0]?.authorization).toBe("Bearer og-key");
    expect(directHit()).toEqual([]);
  });

  it("sends no OpenRouter routing field, which the gateway refuses, even for a model whose backends the deployment ignores", async () => {
    await chat(provider(), "deepseek/deepseek-v4-pro");
    expect(posted(gw)[0]).not.toHaveProperty("provider");
  });

  it("sends a call pinned to a direct upstream to the gateway as well", async () => {
    await chat(provider(), "deepseek/deepseek-v4-pro", { mode: "upstream", upstream: "deepseek" });
    expect(gw.seen).toHaveLength(1);
    expect(directHit()).toEqual([]);
  });

  it("charges a call what the gateway's answer reports, with no top-up fee", async () => {
    const p = provider();
    const prepared = p.llm.prepare("deepseek/deepseek-v4-pro", OFF);
    const result = await generateText({ model: prepared.model, prompt: "hi", ...prepared.options });
    expect(p.llm.costOf({ model: "deepseek/deepseek-v4-pro", usage: result.usage, providerMetadata: result.providerMetadata })).toEqual(expect.objectContaining({ state: "known", usd: 0.000136764, source: "reported" }));
  });

  it("looks up at the gateway's generation endpoint the cost a call's answer did not state, until the gateway settles it", async () => {
    const { cost: _unstated, ...usage } = CHAT_REPLY.usage;
    let settled = false;
    gw.answer(({ path }) => {
      if (path === "/v1/chat/completions") return { status: 200, body: { ...CHAT_REPLY, usage } };
      if (path === "/v1/generation") return { status: 200, body: { data: settled ? { id: "gen-test", total_cost: 0.0002 } : { id: "gen-test", cost_status: "pending" } } };
      return undefined;
    });
    const p = provider();
    const prepared = p.llm.prepare("deepseek/deepseek-v4-pro", OFF);
    const result = await generateText({ model: prepared.model, prompt: "hi", ...prepared.options });
    const cost = p.llm.costOf({ model: "deepseek/deepseek-v4-pro", usage: result.usage, providerMetadata: result.providerMetadata });
    expect(cost).toEqual({ state: "pending", lookup: { upstream: "orime", generationId: "gen-test" } });
    if (cost.state !== "pending") return;
    expect(await p.cost.lookup(cost.lookup, { lastAttempt: false })).toMatchObject({ state: "pending" });
    settled = true;
    expect(await p.cost.lookup(cost.lookup, { lastAttempt: true })).toEqual(expect.objectContaining({ state: "known", usd: 0.0002, source: "billing", upstream: "orime" }));
    const asked = gw.seen.filter((s) => s.path === "/v1/generation");
    expect(asked.map((s) => [s.query, s.authorization])).toEqual([["id=gen-test", "Bearer og-key"], ["id=gen-test", "Bearer og-key"]]);
    expect(directHit()).toEqual([]);
  });

  it("runs a user's own OpenRouter key on OpenRouter directly", async () => {
    await chat(provider(), "deepseek/deepseek-v4-pro", undefined, accountKeys({ openrouter: "acct-or" }));
    expect(gw.seen).toEqual([]);
    expect(fakes.openrouter.seen[0]?.authorization).toBe("Bearer acct-or");
  });

  it("routes as before when the deployment has no gateway key", async () => {
    const { ORIME_API_KEY: _gateway, ...direct } = ALL;
    await chat(provider(direct), "deepseek/deepseek-v4-pro");
    expect(gw.seen).toEqual([]);
    expect(directHit()).toEqual(["deepseek"]);
  });

  it("fails a model the gateway does not have as no upstream available, saying the model was not found", async () => {
    gw.answer(() => ({ status: 404, body: { error: { code: 404, message: "Model `deepseek/deepseek-v4-pro` does not exist" } } }));
    await expect(chat(provider(), "deepseek/deepseek-v4-pro")).rejects.toSatisfy((error: unknown) =>
      error instanceof NoUpstreamAvailable && error.reasons.some((r) => r.upstream === "orime" && r.kind === "failed" && r.failure === "model_not_found"));
  });

  it("reads media through the gateway", async () => {
    const answer = await provider().llm.understand({ model: "google/gemini-3.8-flash", question: "What is in it?", media: [{ bytes: new Uint8Array(32), contentType: "image/png" }], maxOutputTokens: 200, deadlineAt: Date.now() + 60_000 });
    expect(answer.upstream).toBe("orime");
    expect(gw.seen.map((s) => s.path)).toEqual(["/v1/chat/completions"]);
    // The model is pinned to backends on OpenRouter; the gateway is sent no routing field.
    expect(posted(gw)[0]).not.toHaveProperty("provider");
    expect(directHit()).toEqual([]);
  });

  it("asks the gateway's decisions endpoint, though OpenRouter's key is still configured", async () => {
    const answer = await provider().llm.judge({ state: { a: 1 }, questions: { likely: { kind: "probability" } }, budgetMs: 5_000 });
    expect(answer.status).toBe(200);
    expect(gw.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/alpha/decisions"]);
    expect(directHit()).toEqual([]);
  });

  it("plans the web-animation Messages relay on the gateway alone, pinned or not", () => {
    const candidate = { upstream: "orime", kind: "orime", baseUrl: `${gw.url}/v1`, vendorModel: "deepseek/deepseek-v4-pro", keyEnv: "ORIME_API_KEY" };
    expect(provider().llm.messagesPlan("deepseek/deepseek-v4-pro")).toEqual({ model: "deepseek/deepseek-v4-pro", candidates: [candidate] });
    expect(provider().llm.messagesPlan("deepseek/deepseek-v4-pro", { mode: "upstream", upstream: "deepseek" }).candidates).toEqual([candidate]);
  });

  it("plans a user's own key on its upstream, never the gateway", () => {
    const plan = provider().llm.messagesPlan("deepseek/deepseek-v4-pro", undefined, accountKeys({ openrouter: "acct-or" }));
    expect(plan.candidates.map((c) => c.upstream)).toEqual(["openrouter"]);
  });

  it("says a model can run on the gateway alone, marked exclusive, for calls, reading media and judging", () => {
    const p = provider();
    const only = { upstreams: [expect.objectContaining({ upstream: "orime", configured: true, envVar: "ORIME_API_KEY" })], exclusive: "orime" };
    expect(p.llm.availability("deepseek/deepseek-v4-pro", "call")).toEqual(only);
    expect(p.llm.availability("google/gemini-3.8-flash", "understand")).toEqual(only);
    expect(p.llm.judgeAvailability()).toEqual(only);
  });

  it("says as before what an account's own keys can run", () => {
    const availability = provider().llm.availability("deepseek/deepseek-v4-pro", "call", accountKeys({ openrouter: "acct-or" }));
    expect(availability.exclusive).toBeUndefined();
    expect(availability.upstreams.map((u) => [u.upstream, u.configured])).toEqual([["deepseek", false], ["openrouter", true]]);
  });
});
