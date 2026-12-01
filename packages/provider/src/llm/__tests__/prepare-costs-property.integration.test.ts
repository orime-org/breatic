// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { generateText, streamText } from "ai";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cost } from "../../cost.js";
import { costsOf } from "../../errors.js";
import type { Reply } from "../../media/__tests__/fake-upstream.js";
import { CHAT_REPLY, llmProvider, startFakes, stopFakes, type LlmFakes } from "./llm-harness.js";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { feeArb, rawCharged, type Fees } from "../../__tests__/rated-harness.js";

// Property (critical path): whatever each upstream answers on each attempt of a
// prepared call, and however the call ends, every answer an upstream billed reaches the caller
// exactly once: on the finish (costOf), in pendingCosts(), or on the error (costsOf). Every known
// amount is the upstream's raw amount, times one plus its top-up fee only on our keys, and a cost
// left pending is rated the same way when it is looked up.

let fakes: LlmFakes;

beforeEach(async () => {
  fakes = await startFakes();
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopFakes(fakes);
});

/**
 * One server-sent chunk.
 * @param body - The chunk.
 * @returns Its event line.
 */
const event = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`;

/**
 * A chat completion chunk.
 * @param id - The generation id.
 * @param content - The text it adds.
 * @returns The event line.
 */
const chunk = (id: string, content: string): string =>
  event({ id, object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });

/**
 * A whole stream ending in its finish, reporting a cost or none.
 * @param id - The generation id.
 * @param cost - The cost its usage reports, if any.
 * @returns The raw stream.
 */
const whole = (id: string, cost?: number): string =>
  chunk(id, "he")
  + event({ id, object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, ...(cost === undefined ? {} : { cost }) } })
  + "data: [DONE]\n\n";

/**
 * The raw amount the n-th request reports, a power of two so that each one is told apart and every product is exact.
 * @param n - The request's place in the call.
 * @returns The amount in USD.
 */
const reportedUsd = (n: number): number => 2 ** -(n + 10);

/**
 * The raw amount OpenRouter's generation answer states for a generation looked up later, apart from any reported one.
 * @param id - The generation id.
 * @returns The amount in USD.
 */
const lookedUpUsd = (id: string): number => 2 ** -(Number(id.slice(4)) + 30);

const SSE = "text/event-stream";
const OR_KEYS = { OPENROUTER_API_KEY: "or" };
const KEEPALIVE = ": OPENROUTER PROCESSING\n\n";

/**
 * What an answer was billed as: by the generation it names, by the amount it reported, unnamed (its cost
 * cannot be looked up by id), or not at all.
 */
type Billed = { id: string } | { usd: number } | "unnamed" | null;

/** One scripted answer, how it is billed, and whether it holds the call open until the caller stops. */
interface Scripted {
  reply: Reply;
  billed: Billed;
  holds?: boolean;
}

/**
 * The stream answers an upstream may give its n-th request.
 * @param n - The request's place in the call.
 * @param tracks - Whether the upstream names generations (OpenRouter).
 * @returns The answers by name.
 */
const streamAnswers = (n: number, tracks: boolean): Record<string, Scripted> => {
  const id = `gen-${n}`;
  const named = (billed: Billed): Billed => (tracks ? billed : "unnamed");
  return {
    served: { reply: { status: 200, raw: whole(id), contentType: SSE }, billed: named({ id }) },
    servedCosted: { reply: { status: 200, raw: whole(id, reportedUsd(n)), contentType: SSE }, billed: named({ usd: reportedUsd(n) }) },
    errorFirst: { reply: { status: 200, raw: event({ id, object: "chat.completion.chunk", error: { code: 502, message: "Provider returned error" } }), contentType: SSE }, billed: named({ id }) },
    namedThenError: { reply: { status: 200, raw: chunk(id, "") + event({ id, error: { code: 502, message: "Provider returned error" } }), contentType: SSE }, billed: named({ id }) },
    namedThenCut: { reply: { status: 200, raw: chunk(id, "he"), contentType: SSE, cut: true }, billed: named({ id }) },
    silentThenCut: { reply: { status: 200, raw: KEEPALIVE, contentType: SSE, cut: true }, billed: "unnamed" },
    silentHeld: { reply: { status: 200, raw: KEEPALIVE, contentType: SSE, hold: true }, billed: "unnamed", holds: true },
    namedHeld: { reply: { status: 200, raw: chunk(id, ""), contentType: SSE, hold: true }, billed: named({ id }), holds: true },
    // The key's own refusals, which end a call on the payer's key as that key's failure (inner#1953).
    balanceFirst: { reply: { status: 200, raw: event({ id, object: "chat.completion.chunk", error: { code: 402, message: "Insufficient credits" } }), contentType: SSE }, billed: named({ id }) },
    noBalance: { reply: { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } }, billed: null },
    badKey: { reply: { status: 401, body: { error: { code: 401, message: "User not found." } } }, billed: null },
    busy: { reply: { status: 503, body: { error: { code: 503, message: "busy" } } }, billed: null },
    limited: { reply: { status: 429, body: { error: { code: 429, message: "slow down" } } }, billed: null },
    refused: { reply: { status: 400, body: { error: { code: 400, message: "bad" } } }, billed: null },
    reset: { reply: "reset", billed: null },
  };
};

/**
 * The whole answers an upstream may give its n-th request.
 * @param n - The request's place in the call.
 * @param tracks - Whether the upstream names generations (OpenRouter).
 * @returns The answers by name.
 */
const wholeAnswers = (n: number, tracks: boolean): Record<string, Scripted> => {
  const id = `gen-${n}`;
  const named = (billed: Billed): Billed => (tracks ? billed : "unnamed");
  return {
    served: { reply: { status: 200, body: { ...CHAT_REPLY, id, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }, billed: named({ id }) },
    servedCosted: { reply: { status: 200, body: { ...CHAT_REPLY, id, usage: { ...CHAT_REPLY.usage, cost: reportedUsd(n) } } }, billed: named({ usd: reportedUsd(n) }) },
    errorInBody: { reply: { status: 200, body: { id, error: { code: 502, message: "Provider returned error" } } }, billed: named({ id }) },
    cutBody: { reply: { status: 200, raw: `{"id":"${id}","choices":[{"message":{"content":"o`, contentType: "application/json", cut: true }, billed: "unnamed" },
    heldBody: { reply: { status: 200, raw: `{"id":"${id}",   `, contentType: "application/json", hold: true }, billed: "unnamed", holds: true },
    // The key's own refusals, which end a call on the payer's key as that key's failure (inner#1953).
    balanceInBody: { reply: { status: 200, body: { id, error: { code: 402, message: "Insufficient credits" } } }, billed: named({ id }) },
    noBalance: { reply: { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } }, billed: null },
    badKey: { reply: { status: 401, body: { error: { code: 401, message: "User not found." } } }, billed: null },
    busy: { reply: { status: 503, body: { error: { code: 503, message: "busy" } } }, billed: null },
    limited: { reply: { status: 429, body: { error: { code: 429, message: "slow down" } } }, billed: null },
    refused: { reply: { status: 400, body: { error: { code: 400, message: "bad" } } }, billed: null },
    reset: { reply: "reset", billed: null },
  };
};

const STREAM_NAMES = Object.keys(streamAnswers(0, true));
const WHOLE_NAMES = Object.keys(wholeAnswers(0, true));

/** The two routes a property draws: OpenRouter alone, and a direct vendor with OpenRouter after it. */
const ROUTES = {
  openrouter: { model: "meta/llama-x", keys: { OPENROUTER_API_KEY: "or" } },
  direct: { model: "deepseek/deepseek-v4-pro", keys: { DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "or" } },
} as const;

/** What the caller ended up holding, split as the billed answers are. */
interface Tally {
  ids: string[];
  reported: number[];
  unnamed: number;
}

/**
 * Split costs into the generations they look up, the raw amounts the answers reported and the rest, holding every
 * known amount to its fee.
 * @param costs - The costs the caller holds.
 * @param fees - The fees the configuration declared.
 * @returns The tally.
 */
function tally(costs: readonly Cost[], fees: Fees): Tally {
  const ids: string[] = [];
  const reported: number[] = [];
  let unnamed = 0;
  for (const cost of costs) {
    const raw = rawCharged(cost, fees);
    if (cost.state === "pending") ids.push(String(cost.lookup.generationId));
    else if (cost.state === "known" && cost.source === "reported") reported.push(raw!);
    else unnamed++;
  }
  return { ids: ids.sort(), reported: reported.sort(), unnamed };
}

/**
 * Script both fakes from one sequence: the n-th request either fake receives answers the n-th name.
 * @param script - Answer names in order.
 * @param answers - The answers on offer.
 * @param stop - Stopped once a held answer is written, so the call ends.
 * @returns The answers each request was billed as.
 */
function scriptFakes(script: readonly string[], answers: (n: number, tracks: boolean) => Record<string, Scripted>, stop: AbortController): Billed[] {
  const billed: Billed[] = [];
  let n = 0;
  for (const name of ["openrouter", "deepseek"] as const) {
    fakes[name].answer(({ method, path, query }) => {
      if (method === "GET" && path.endsWith("/generation")) {
        const id = new URLSearchParams(query).get("id") ?? "";
        return { status: 200, body: { data: { total_cost: lookedUpUsd(id), native_tokens_prompt: 1, native_tokens_completion: 1 } } };
      }
      if (method !== "POST") return undefined;
      const scripted = answers(n, name === "openrouter")[script[n] ?? "served"]!;
      n++;
      billed.push(scripted.billed);
      if (scripted.holds === true) setTimeout(() => stop.abort(), 150);
      return scripted.reply;
    });
  }
  return billed;
}

/**
 * Split the billed answers as tally splits the costs.
 * @param billed - What each request was billed as.
 * @returns The tally.
 */
function expected(billed: readonly Billed[]): Tally {
  return {
    ids: billed.flatMap((b) => (b !== null && b !== "unnamed" && "id" in b ? [b.id] : [])).sort(),
    reported: billed.flatMap((b) => (b !== null && b !== "unnamed" && "usd" in b ? [b.usd] : [])).sort(),
    unnamed: billed.filter((b) => b === "unnamed").length,
  };
}

/**
 * Look every pending cost up once, on the keys it ran on, and hold each answer to its fee and the amount the
 * generation states.
 * @param provider - The provider.
 * @param reached - The costs the caller holds.
 * @param fees - The fees the configuration declared.
 * @param onAccount - Whether the call ran on the account's keys.
 * @returns Once every lookup is checked.
 */
async function lookUpPending(provider: ReturnType<typeof llmProvider>, reached: readonly Cost[], fees: Fees, onAccount: boolean): Promise<void> {
  for (const cost of reached) {
    if (cost.state !== "pending") continue;
    const found = await provider.cost.lookup(cost.lookup, { lastAttempt: true, ...(onAccount ? { keys: accountKeys({ openrouter: "acct-or" }) } : {}) });
    expect(found.state).toBe("known");
    expect(rawCharged(found, fees)).toBe(lookedUpUsd(String(cost.lookup.generationId)));
    if (onAccount) expect(found.payer).toBe("account");
  }
}

/** The fees a property draws: OpenRouter's, and the direct upstream's, priced from our table. */
const feesArb = fc.record({ openrouter: feeArb, deepseek: feeArb });

describe("prepare: every billed answer reaches the caller once (critical path)", () => {
  it("property, streamed: whatever each upstream answers, and whether the caller stops at the first text", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<keyof typeof ROUTES>("openrouter", "direct"),
        fc.array(fc.constantFrom(...STREAM_NAMES), { minLength: 1, maxLength: 5 }),
        fc.boolean(),
        fc.nat(2),
        fc.boolean(),
        feesArb,
        async (routeName, script, stopAtText, maxRetries, onAccount, fees) => {
          const route = ROUTES[routeName];
          const stop = new AbortController();
          const billed = scriptFakes(script, streamAnswers, stop);
          const provider = llmProvider(fakes, route.keys, { llmMaxRetries: maxRetries, fees });
          // On the payer's own OpenRouter key (inner#1953) the call is held to that upstream and its failures are the key's.
          const prepared = provider.llm.prepare(route.model, { thinking: true, cache: false }, undefined, onAccount ? accountKeys({ openrouter: "acct-or" }) : undefined);
          const ends: Cost[] = [];
          const stream = streamText({
            model: prepared.model,
            prompt: "hi",
            abortSignal: stop.signal,
            ...prepared.options,
            onError: () => undefined,
            onLanguageModelCallEnd: (e) => void ends.push(provider.llm.costOf({ model: route.model, usage: e.usage, providerMetadata: e.providerMetadata })),
          });
          let thrown: unknown;
          try {
            for await (const part of stream.fullStream) {
              if (stopAtText && part.type === "text-delta") stop.abort();
              if (part.type === "error") thrown = part.error;
            }
          } catch (error) {
            thrown = error;
          }
          fakes.openrouter.release();
          fakes.deepseek.release();
          const reached = [...ends, ...prepared.pendingCosts(), ...costsOf(thrown)];
          expect(tally(reached, fees)).toEqual(expected(billed));
          if (onAccount) expect(reached.map((cost) => cost.payer)).toEqual(reached.map(() => "account"));
          await lookUpPending(provider, reached, fees, onAccount);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("property, whole: whatever each upstream answers, however the call ends", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<keyof typeof ROUTES>("openrouter", "direct"),
        fc.array(fc.constantFrom(...WHOLE_NAMES), { minLength: 1, maxLength: 5 }),
        fc.nat(2),
        fc.boolean(),
        feesArb,
        async (routeName, script, maxRetries, onAccount, fees) => {
          const route = ROUTES[routeName];
          const stop = new AbortController();
          const billed = scriptFakes(script, wholeAnswers, stop);
          const provider = llmProvider(fakes, route.keys, { llmMaxRetries: maxRetries, fees });
          const prepared = provider.llm.prepare(route.model, { thinking: true, cache: false }, undefined, onAccount ? accountKeys({ openrouter: "acct-or" }) : undefined);
          const ends: Cost[] = [];
          let thrown: unknown;
          try {
            const result = await generateText({ model: prepared.model, prompt: "hi", abortSignal: stop.signal, ...prepared.options });
            ends.push(provider.llm.costOf({ model: route.model, usage: result.usage, providerMetadata: result.providerMetadata }));
          } catch (error) {
            thrown = error;
          }
          fakes.openrouter.release();
          fakes.deepseek.release();
          const reached = [...ends, ...prepared.pendingCosts(), ...costsOf(thrown)];
          expect(tally(reached, fees)).toEqual(expected(billed));
          if (onAccount) expect(reached.map((cost) => cost.payer)).toEqual(reached.map(() => "account"));
          await lookUpPending(provider, reached, fees, onAccount);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe("judge: every billed answer reaches the caller once (critical path)", () => {
  /** The raw amount the decisions endpoint reports. */
  const JUDGED_USD = 2 ** -9;
  /** The decisions endpoint's answers, each with whether it was billed. */
  const JUDGE: Record<string, { reply: Reply; billed: boolean }> = {
    costed: { reply: { status: 200, body: { likely: { p: 0.7 }, usage: { cost: JUDGED_USD } } }, billed: true },
    uncosted: { reply: { status: 200, body: { likely: { p: 0.7 } } }, billed: true },
    notJson: { reply: { status: 200, raw: "<html>", contentType: "text/html" }, billed: true },
    cutBody: { reply: { status: 200, raw: "{\"likely\":", contentType: "application/json", cut: true }, billed: true },
    heldBody: { reply: { status: 200, raw: "{\"likely\":", contentType: "application/json", hold: true }, billed: true },
    refused: { reply: { status: 400, body: { error: { message: "bad question" } } }, billed: false },
    refusedHeld: { reply: { status: 400, raw: "{\"error\":", contentType: "application/json", hold: true }, billed: false },
    busy: { reply: { status: 503, body: { error: "busy" } }, billed: false },
    reset: { reply: "reset", billed: false },
  };

  it("property: whatever the endpoint answers, whether the deadline or the caller ends it, on whoever's keys", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...Object.keys(JUDGE)), fc.constantFrom<"deadline" | "signal">("deadline", "signal"), fc.boolean(), feeArb, async (name, ender, onAccount, fee) => {
        const { reply, billed } = JUDGE[name]!;
        fakes.openrouter.answer(() => reply);
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), 300);
        const fees = { openrouter: fee };
        const outcome = await llmProvider(fakes, OR_KEYS, { fees }).llm
          .judge(
            { state: { a: 1 }, questions: { likely: { kind: "probability" } }, budgetMs: ender === "deadline" ? 300 : 60_000, ...(ender === "signal" ? { signal: stop.signal } : {}) },
            undefined,
            onAccount ? accountKeys({ openrouter: "acct-or" }) : undefined,
          )
          .catch((e: unknown) => e);
        clearTimeout(timer);
        fakes.openrouter.release();
        const reached = outcome instanceof Error ? costsOf(outcome) : (outcome as { cost?: Cost }).cost === undefined ? [] : [(outcome as { cost: Cost }).cost];
        expect(reached).toHaveLength(billed ? 1 : 0);
        const raws = reached.map((cost) => rawCharged(cost, fees)).filter((raw) => raw !== undefined);
        expect(raws).toEqual(name === "costed" ? [JUDGED_USD] : []);
      }),
      { numRuns: 40 },
    );
  });
});
