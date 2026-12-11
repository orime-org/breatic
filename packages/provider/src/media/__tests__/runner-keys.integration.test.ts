// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaBinding, ProviderConfigInput } from "../../config/schema.js";
import type { Cost } from "../../cost.js";
import { SendNotAccepted, UpstreamRequestRejected } from "../../errors.js";
import type { KeySet } from "../../index.js";
import { createProvider, type Provider } from "../../provider.js";
import { accountKeys, deploymentKeyOf, keyFailureOf, malformedKeyArb, printableKeyArb, settled, textOf } from "../../__tests__/keys-harness.js";
import { createMediaRunner, type MediaAnswer, type MediaRunner, type MediaTicket } from "../runner.js";
import { accepted, billing, fakeUpstream, result, type FakeUpstream, type Reply } from "./fake-upstream.js";

// A media run on the key set the caller hands each call (inner#1953): an account's keys are the only ones its run may
// use, the ticket records whose keys each step ran on and never a key, every cost says who paid it, and a failure of an
// account's key is told apart from every other failure without moving to another upstream or to the deployment's key.

const pricing = { kind: "formula", base_price: 0, formula: "", discount_rate: 100 };
const DEPLOYMENT = { WAVESPEED_API_KEY: "dep-ws", OPENROUTER_API_KEY: "dep-or" };
let ws: FakeUpstream;
let or: FakeUpstream;
const vocalUrl = "https://cdn.example/vocal.mp3";

beforeEach(async () => {
  [ws, or] = await Promise.all([fakeUpstream(), fakeUpstream()]);
});

afterEach(async () => {
  await Promise.all([ws.close(), or.close()]);
});

/**
 * Model `m` on WaveSpeed (1) and OpenRouter (2), whose key also runs language models, and a song model on WaveSpeed
 * whose vocal is cloned first.
 * @param urls - Where each upstream is reached, when not at its fake.
 * @returns The raw configuration.
 */
function config(urls: Partial<Record<"wavespeed" | "openrouter", string>> = {}): ProviderConfigInput {
  const media = (upstream: string, weight: number): MediaBinding => ({
    upstream,
    weight,
    model_id: "m",
    prompt_field: "prompt",
    params: { duration: { field: "duration" } },
    ...(upstream === "openrouter" ? { api: "video" as const } : {}),
    pricing,
  });
  return {
    upstreams: {
      wavespeed: { kind: "wavespeed", base_url: urls.wavespeed ?? ws.url, key_env: "WAVESPEED_API_KEY" },
      openrouter: { kind: "openrouter", base_url: urls.openrouter ?? or.url, key_env: "OPENROUTER_API_KEY" },
    },
    llm: {
      routes: [{ prefix: "", upstreams: [{ upstream: "openrouter", weight: 0 }] }],
    },
    media: {
      models: {
        m: { upstreams: [media("wavespeed", 1), media("openrouter", 2)] },
        song: {
          upstreams: [
            {
              upstream: "wavespeed",
              weight: 1,
              model_id: "mureka-ai/song",
              prompt_field: "prompt",
              params: { vocal: { field: "vocal_id" } },
              extra_steps: [{ kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before", for_param: "vocal" }],
              pricing,
            },
          ],
        },
      },
    },
  };
}

/**
 * A provider and its runner over the fakes, reading the deployment's keys through a spy.
 * @param raw - The configuration.
 * @returns Both, and the spy, cleared of whatever building them read.
 */
function started(raw: ProviderConfigInput = config()): { provider: Provider; runner: MediaRunner; deploymentKeys: ReturnType<typeof deploymentKeyOf> } {
  const deploymentKeys = deploymentKeyOf(DEPLOYMENT);
  const provider = createProvider({ config: raw, keyOf: deploymentKeys, llmMaxRetries: 0, cleanText: (t) => t });
  const runner = createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
  deploymentKeys.mockClear();
  return { provider, runner, deploymentKeys };
}

const stored = (ticket: MediaTicket): MediaTicket => JSON.parse(JSON.stringify(ticket)) as MediaTicket;
const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const planOptions = (keys?: KeySet): Record<string, unknown> => ({
  idempotencyKey: "task-1",
  sourceKeys: { [vocalUrl]: "sha-vocal" },
  clones: [],
  durations: {},
  ...(keys === undefined ? {} : { keys }),
});

/**
 * Narrow an answer to one state, failing the case otherwise.
 * @param answer - The answer.
 * @param state - The state expected.
 * @returns The answer, narrowed.
 */
function expectState<S extends MediaAnswer["state"]>(answer: MediaAnswer, state: S): Extract<MediaAnswer, { state: S }> {
  expect(answer.state).toBe(state);
  return answer as Extract<MediaAnswer, { state: S }>;
}

/**
 * The authorization headers a fake received.
 * @param fake - The fake.
 * @returns Each request's header, in order.
 */
const auths = (fake: FakeUpstream): (string | undefined)[] => fake.seen.map((s) => s.authorization);

/** The WaveSpeed answers of a run that goes through: accept, finish, bill. */
const wavespeedServes = (): void =>
  ws.answer(({ method, path }) => {
    if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
    if (method === "POST" && path === "/mureka-ai/vocal-clone") return accepted("p-voc");
    if (method === "POST") return accepted("p-gen");
    if (path === "/predictions/p-voc/result") return result("p-voc", "completed", [{ vocal_id: "voc-1" }]);
    return result("p-gen", "completed", ["https://out.example/v.mp4"]);
  });

describe("an account's key set on a media run", () => {
  it("makes only the upstreams the set has a key for candidates, sends with the account's key and reads no deployment key", async () => {
    const { runner, deploymentKeys } = started();
    or.answer(({ method }) => (method === "POST" ? { status: 202, body: { id: "gen-vid-1", status: "pending" } } : undefined));
    const keys = accountKeys({ openrouter: "acct-or" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    // WaveSpeed comes first by weight and has the deployment's key, but the account has none for it.
    expect(ws.seen).toHaveLength(0);
    expect(auths(or)).toEqual(["Bearer acct-or"]);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("fails with account_key_missing when the set has a key for none of the model's upstreams, never using the deployment's", async () => {
    const { runner, deploymentKeys } = started();
    const outcome = await settled(runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(accountKeys({ deepseek: "acct-ds" })) as never));
    const failure = keyFailureOf("error" in outcome ? outcome.error : outcome.answer);
    expect(failure).toMatchObject({ kind: "account_key_missing" });
    expect([...ws.seen, ...or.seen]).toHaveLength(0);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("polls and looks up billing with the account's key", async () => {
    const { runner, deploymentKeys } = started();
    ws.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.2 }]);
      if (method === "POST") return accepted("p-1");
      return result("p-1", "completed", ["https://out.example/v.mp4"]);
    });
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    expectState(await runner.poll(stored(running.ticket), { ...live(), keys }), "done");
    expect(new Set(auths(ws))).toEqual(new Set(["Bearer acct-ws"]));
    expect(deploymentKeys).not.toHaveBeenCalled();
  });
});

describe("the ticket records whose keys each step runs on (critical path)", () => {
  it("refuses a send, poll or recover handed a key set of another owner than the step recorded", async () => {
    const { runner } = started();
    ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : result("p-1", "processing")));
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    // Planned on the account's keys: a send on the deployment's (no keys) is refused before anything is sent.
    await expect(runner.send(stored(planned.ticket), live())).rejects.toThrow();
    expect(ws.seen).toHaveLength(0);
    await expect(runner.recover(stored(planned.ticket), live())).rejects.toThrow();
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    await expect(runner.poll(stored(running.ticket), live())).rejects.toThrow();
    expect(ws.seen.filter((s) => s.method === "GET")).toHaveLength(0);
  });

  it("refuses a ticket planned on the deployment's keys when a step is handed an account's", async () => {
    const { runner } = started();
    ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : undefined));
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions() as never), "send");
    await expect(runner.send(stored(planned.ticket), { ...live(), keys: accountKeys({ wavespeed: "acct-ws" }) })).rejects.toThrow();
    expect(ws.seen).toHaveLength(0);
  });

  it("refuses a billing lookup of an accepted prediction handed another owner's keys, and asks with the account's key otherwise", async () => {
    const { provider, runner, deploymentKeys } = started();
    ws.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.3 }]);
      return method === "POST" ? accepted("p-1") : undefined;
    });
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    const pending = runner.abandon(stored(running.ticket)).costs.find((c): c is Extract<Cost, { state: "pending" }> => c.state === "pending");
    expect(pending).toBeDefined();
    const lookup = JSON.parse(JSON.stringify(pending!.lookup)) as Extract<Cost, { state: "pending" }>["lookup"];
    await expect(provider.cost.lookup(lookup, { lastAttempt: false })).rejects.toThrow();
    ws.seen.length = 0;
    const cost = await provider.cost.lookup(lookup, { lastAttempt: false, keys });
    expect(cost).toMatchObject({ state: "known", usd: 0.3, payer: "account" });
    expect(auths(ws)).toEqual(["Bearer acct-ws"]);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("property: no ticket of a run on account keys ever holds a key, through every step it takes", async () => {
    await fc.assert(
      fc.asyncProperty(printableKeyArb, async (mediaKey) => {
        const { runner } = started();
        wavespeedServes();
        const keys = accountKeys({ wavespeed: mediaKey });
        const tickets: MediaTicket[] = [];
        let answer: MediaAnswer = await runner.plan("song", { prompt: "pop", params: { vocal: vocalUrl } }, { mode: "default" }, planOptions(keys) as never);
        for (let i = 0; i < 10 && (answer.state === "send" || answer.state === "running"); i++) {
          tickets.push(answer.ticket);
          const bounds = { ...live(), keys } as never;
          answer = answer.state === "send" ? await runner.send(stored(answer.ticket), bounds) : await runner.poll(stored(answer.ticket), bounds);
        }
        expect(answer.state).toBe("done");
        // The key was used...
        expect(ws.seen.some((s) => s.authorization === `Bearer ${mediaKey}`)).toBe(true);
        // ...and no ticket, nor the answer that ended the run, carries it.
        for (const t of [...tickets, answer]) expect(JSON.stringify(t).includes(mediaKey)).toBe(false);
      }),
      { numRuns: 15 },
    );
  });
});

describe("every cost says who paid it", () => {
  it("marks every cost of a run with an extra step on the account's keys as the account's, reading no deployment key", async () => {
    const { runner, deploymentKeys } = started();
    wavespeedServes();
    const keys = accountKeys({ wavespeed: "acct-ws" });
    let answer: MediaAnswer = await runner.plan("song", { prompt: "pop", params: { vocal: vocalUrl } }, { mode: "default" }, planOptions(keys) as never);
    for (let i = 0; i < 10 && (answer.state === "send" || answer.state === "running"); i++) {
      const bounds = { ...live(), keys } as never;
      answer = answer.state === "send" ? await runner.send(stored(answer.ticket), bounds) : await runner.poll(stored(answer.ticket), bounds);
    }
    const done = expectState(answer, "done");
    // The vocal clone and the generation are each one WaveSpeed bill on the account's key.
    expect(done.costs).toEqual([
      expect.objectContaining({ state: "known", usd: 0.1, source: "billing", payer: "account" }),
      expect.objectContaining({ state: "known", usd: 0.1, source: "billing", payer: "account" }),
    ]);
    expect(new Set(auths(ws))).toEqual(new Set(["Bearer acct-ws"]));
    expect(deploymentKeys).not.toHaveBeenCalled();
  });
});

describe("a failure of an account's key (critical path)", () => {
  type Upstream = "wavespeed" | "openrouter";
  const fakeOf = (u: Upstream): FakeUpstream => ({ wavespeed: ws, openrouter: or })[u];
  const keyFor: Record<Upstream, string> = { wavespeed: "acct-ws", openrouter: "acct-or" };
  const authFor: Record<Upstream, string> = { wavespeed: "Bearer acct-ws", openrouter: "Bearer acct-or" };

  const lasting: { name: string; upstream: Upstream; reply: Reply; reason: string }[] = [
    // openrouter.ai/docs/api-reference/errors: a 403 naming the spent budget's limit_source, and a 402 out of credits.
    { name: "OpenRouter's spent budget", upstream: "openrouter", reply: { status: 403, body: { error: { code: 403, message: "Key limit exceeded", metadata: { limit_source: "key" } } } }, reason: "no_balance" },
    { name: "OpenRouter's 402", upstream: "openrouter", reply: { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } }, reason: "no_balance" },
    { name: "WaveSpeed's 401", upstream: "wavespeed", reply: { status: 401, body: { code: 401, message: "Unauthorized" } }, reason: "invalid" },
    // wavespeed.ai/docs/error-codes: 1407 insufficient_credits, in the code/message envelope a refusal before a task carries.
    { name: "WaveSpeed's insufficient credits", upstream: "wavespeed", reply: { status: 400, body: { code: 1407, message: "insufficient credits" } }, reason: "no_balance" },
    { name: "WaveSpeed's insufficient credits in words", upstream: "wavespeed", reply: { status: 400, body: { code: 400, message: "Insufficient credits. Please top up your account to continue (https://wavespeed.ai/top-up)." } }, reason: "no_balance" },
    { name: "OpenRouter's 401", upstream: "openrouter", reply: { status: 401, body: { error: { code: 401, message: "No auth credentials found" } } }, reason: "invalid" },
    { name: "WaveSpeed's missing model", upstream: "wavespeed", reply: { status: 400, body: { code: 400, message: "Model not found." } }, reason: "model_not_found" },
    { name: "OpenRouter's missing model", upstream: "openrouter", reply: { status: 404, body: { error: { code: 404, message: "No endpoints found for m" } } }, reason: "model_not_found" },
  ];

  it.each(lasting)("fails $name as account_key_failed/$reason on that upstream, trying no other upstream and no deployment key", async ({ upstream, reply, reason }) => {
    const { runner, deploymentKeys } = started();
    fakeOf(upstream).answer(({ method }) => (method === "POST" ? reply : undefined));
    const keys = accountKeys({ [upstream]: keyFor[upstream] });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const answer = await runner.send(stored(planned.ticket), { ...live(), keys });
    expect(keyFailureOf(answer)).toMatchObject({ kind: "account_key_failed", reason, upstream });
    expect(auths(fakeOf(upstream))).toEqual([authFor[upstream]]);
    for (const other of (["wavespeed", "openrouter"] as const).filter((u) => u !== upstream)) expect(fakeOf(other).seen).toHaveLength(0);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("fails a run whose poll the upstream refuses with 401 (the key revoked while it ran) as account_key_failed/invalid", async () => {
    const { runner, deploymentKeys } = started();
    ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : { status: 401, body: { code: 401, message: "Unauthorized" } }));
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    const answer = await runner.poll(stored(running.ticket), { ...live(), keys });
    expect(keyFailureOf(answer)).toMatchObject({ kind: "account_key_failed", reason: "invalid", upstream: "wavespeed" });
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("fails a run whose task WaveSpeed ends for insufficient credits (code 1407) as account_key_failed/no_balance", async () => {
    const { runner } = started();
    ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : { status: 200, body: { code: 200, message: "success", data: { id: "p-1", status: "failed", code: 1407, error: "insufficient credits" } } }));
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    const answer = await runner.poll(stored(running.ticket), { ...live(), keys });
    expect(keyFailureOf(answer)).toMatchObject({ kind: "account_key_failed", reason: "no_balance", upstream: "wavespeed" });
  });

  it("asks again after a 429 on a poll of the account's key", async () => {
    const { runner } = started();
    ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : { status: 429, body: { code: 429, message: "Too many requests" } }));
    const keys = accountKeys({ wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const running = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "running");
    expectState(await runner.poll(stored(running.ticket), { ...live(), keys }), "running");
  });

  it("keeps another 403 (a content refusal) a refused request, not a key failure", async () => {
    const { runner } = started();
    or.answer(({ method }) => (method === "POST" ? { status: 403, body: { error: { code: 403, message: "Content policy violation" } } } : undefined));
    const keys = accountKeys({ openrouter: "acct-or" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const failed = expectState(await runner.send(stored(planned.ticket), { ...live(), keys }), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect(keyFailureOf(failed)).toBeUndefined();
    expect(auths(or)).toEqual(["Bearer acct-or"]);
  });

  const passing: { name: string; reply: Reply; kind: string; reason?: string }[] = [
    { name: "429", reply: { status: 429, body: { detail: "Too many requests" } }, kind: "account_key_failed", reason: "rate_limited" },
    { name: "503", reply: { status: 503, body: {} }, kind: "upstream_unavailable" },
  ];

  it.each(passing)("retries a $name on the same upstream and key, and on the caller's last try fails it as $kind", async ({ reply, kind, reason }) => {
    const { runner, deploymentKeys } = started();
    or.answer(({ method }) => (method === "POST" ? reply : undefined));
    const keys = accountKeys({ openrouter: "acct-or", wavespeed: "acct-ws" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "upstream", upstream: "openrouter" }, planOptions(keys) as never), "send");
    await expect(runner.send(stored(planned.ticket), { ...live(), keys })).rejects.toBeInstanceOf(SendNotAccepted);
    const last = await runner.send(stored(planned.ticket), { ...live(), keys, final: true });
    expect(keyFailureOf(last)).toMatchObject({ kind, ...(reason === undefined ? {} : { reason }), upstream: "openrouter" });
    // Both sends reached OpenRouter (its transport may retry a 429 itself), every one on the account's key.
    expect(auths(or).length).toBeGreaterThanOrEqual(2);
    expect(new Set(auths(or))).toEqual(new Set(["Bearer acct-or"]));
    expect(ws.seen).toHaveLength(0);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("fails an upstream it cannot connect to as upstream_unavailable on the caller's last try, naming it", async () => {
    const closed = await fakeUpstream();
    const url = closed.url;
    await closed.close();
    const { runner, deploymentKeys } = started(config({ openrouter: url }));
    const keys = accountKeys({ openrouter: "acct-or" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const outcome = await settled(runner.send(stored(planned.ticket), { ...live(), keys, final: true }));
    expect(keyFailureOf("error" in outcome ? outcome.error : outcome.answer)).toMatchObject({ kind: "upstream_unavailable", upstream: "openrouter" });
    expect(ws.seen).toHaveLength(0);
    expect(deploymentKeys).not.toHaveBeenCalled();
  });

  it("does not move from one of the account's upstreams to another of them", async () => {
    const { runner } = started();
    ws.answer(({ method }) => (method === "POST" ? { status: 401, body: { code: 401, message: "Unauthorized" } } : undefined));
    or.answer(({ method }) => (method === "POST" ? { status: 202, body: { id: "gen-vid-1", status: "pending" } } : undefined));
    const keys = accountKeys({ wavespeed: "acct-ws", openrouter: "acct-or" });
    const planned = expectState(await runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(keys) as never), "send");
    const answer = await runner.send(stored(planned.ticket), { ...live(), keys });
    expect(keyFailureOf(answer)).toMatchObject({ kind: "account_key_failed", reason: "invalid", upstream: "wavespeed" });
    expect(or.seen).toHaveLength(0);
  });
});

describe("a malformed account key", () => {
  it("property: is refused at the run's entry with an error that never holds it, and nothing is sent", async () => {
    await fc.assert(
      fc.asyncProperty(malformedKeyArb, async (key) => {
        const { runner, deploymentKeys } = started();
        ws.answer(({ method }) => (method === "POST" ? accepted("p-1") : undefined));
        const outcome = await settled(runner.plan("m", { prompt: "a fox", params: {} }, { mode: "default" }, planOptions(accountKeys({ wavespeed: key })) as never));
        const refusal = "error" in outcome ? outcome.error : outcome.answer.state === "failed" ? outcome.answer.reason : undefined;
        expect(refusal).toBeDefined();
        expect(textOf(refusal).includes(key)).toBe(false);
        expect(ws.seen).toHaveLength(0);
        expect(deploymentKeys).not.toHaveBeenCalled();
      }),
      { numRuns: 40 },
    );
  });
});
