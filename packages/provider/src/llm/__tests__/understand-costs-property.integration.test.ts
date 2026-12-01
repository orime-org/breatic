// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { Cost } from "../../cost.js";
import { costsOf } from "../../errors.js";
import type { Reply } from "../../media/__tests__/fake-upstream.js";
import { CHAT_REPLY, GENERATE_CONTENT_REPLY, llmProvider, startFakes, stopFakes, type LlmFakes } from "./llm-harness.js";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { feeArb, rawCharged, type Fees } from "../../__tests__/rated-harness.js";

// Property (critical path): whatever OpenRouter and Google answer, whether the caller's reader of the
// image fails when Google needs its bytes, and whether the deadline or the caller's stop ends the call,
// every answer an upstream billed reaches the caller exactly once, on the answer or on the error, its
// known amount the upstream's raw one times one plus its top-up fee only on our keys.

let fakes: LlmFakes;

beforeEach(async () => {
  fakes = await startFakes();
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopFakes(fakes);
});

/** One OpenRouter answer, and the entry it is billed as; null when nothing was billed. */
interface Scripted {
  reply: Reply;
  billed: string | null;
}

/**
 * The OpenRouter answers a script draws from, each with the n-th answer's own amount or id.
 * @param n - Its place in the script.
 * @returns The answers by name.
 */
const openRouterAnswers = (n: number): Record<string, Scripted> => {
  // A power of two, so that each answer's amount is told apart and every product is exact.
  const usd = 2 ** -(n + 10);
  const choiceError = (code: number): unknown => ({ ...CHAT_REPLY, usage: { cost: usd }, choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "error", error: { code, message: "x" } }] });
  return {
    served: { reply: { status: 200, body: { ...CHAT_REPLY, usage: { cost: usd } } }, billed: `known:${usd}` },
    servedUnpriced: { reply: { status: 200, body: { ...CHAT_REPLY, id: `gen-${n}`, usage: {} } }, billed: `pending:gen-${n}` },
    passingInBody: { reply: { status: 200, body: { id: `gen-${n}`, error: { code: 502, message: "x" }, usage: { cost: usd } } }, billed: `known:${usd}` },
    refusedInChoice: { reply: { status: 200, body: choiceError(400) }, billed: `known:${usd}` },
    unknownInChoice: { reply: { status: 200, body: choiceError(Number.NaN) }, billed: `known:${usd}` },
    notJson: { reply: { status: 200, raw: "<html>", contentType: "text/html" }, billed: "missing" },
    busyBilled: { reply: { status: 503, body: { error: { code: 503, message: "busy" }, usage: { cost: usd } } }, billed: `known:${usd}` },
    busy: { reply: { status: 503, body: { error: { code: 503, message: "busy" } } }, billed: null },
    refused: { reply: { status: 400, body: { error: { code: 400, message: "bad" } } }, billed: null },
    reset: { reply: "reset", billed: null },
    // The key's own refusals, which end a call on the payer's key as that key's failure (inner#1953).
    noBalance: { reply: { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } }, billed: null },
    badKey: { reply: { status: 401, body: { error: { code: 401, message: "User not found." } } }, billed: null },
    held: { reply: { status: 200, raw: `{"id":"gen-${n}",`, contentType: "application/json", hold: true }, billed: "missing" },
  };
};

const NAMES = Object.keys(openRouterAnswers(0));

/**
 * The key one cost is counted under, a known one by the raw amount its upstream charged.
 * @param cost - The cost.
 * @param fees - The fees the configuration declared.
 * @returns The key.
 */
function keyOf(cost: Cost, fees: Fees): string {
  const raw = rawCharged(cost, fees);
  if (cost.state === "pending") return `pending:${String(cost.lookup.generationId)}`;
  if (cost.state === "missing") return "missing";
  return cost.source === "price_table" ? "google" : `known:${raw}`;
}

describe("understand: every billed answer reaches the caller once (critical path)", () => {
  it("property: whatever each upstream answers, and however the call ends", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...NAMES), { minLength: 1, maxLength: 6 }),
        fc.constantFrom<"served" | "busy" | "unreadable">("served", "busy", "unreadable"),
        fc.nat(2),
        fc.constantFrom<"deadline" | "signal">("deadline", "signal"),
        fc.boolean(),
        fc.record({ openrouter: feeArb, google: feeArb }),
        async (script, google, maxRetries, ender, onAccount, fees) => {
          const billed: string[] = [];
          let n = 0;
          fakes.openrouter.answer(() => {
            const scripted = openRouterAnswers(n)[script[n] ?? "served"]!;
            n++;
            if (scripted.billed !== null) billed.push(scripted.billed);
            return scripted.reply;
          });
          fakes.google.answer(({ path }) => {
            if (!path.includes(":generateContent")) return undefined;
            if (google === "busy") return { status: 503, body: { error: { code: 503, message: "busy", status: "UNAVAILABLE" } } };
            billed.push("google");
            return { status: 200, body: GENERATE_CONTENT_REPLY };
          });
          const stop = new AbortController();
          const timer = setTimeout(() => stop.abort(), 600);
          const outcome = await llmProvider(fakes, { OPENROUTER_API_KEY: "or", GOOGLE_API_KEY: "g" }, { llmMaxRetries: maxRetries, understandOpenRouterFirst: true, fees }).llm
            .understand({
              model: "google/gemini-3.8-flash",
              question: "What is in it?",
              // OpenRouter is sent the address; Google needs the bytes and reads them, which may fail.
              media: [{
                url: "https://media.example/a.png",
                contentType: "image/png",
                read: () => (google === "unreadable" ? Promise.reject(new Error("unreachable")) : Promise.resolve(new Uint8Array([137, 80, 78, 71]))),
              }],
              maxOutputTokens: 50,
              deadlineAt: Date.now() + (ender === "deadline" ? 600 : 60_000),
              ...(ender === "signal" ? { signal: stop.signal } : {}),
            // On the payer's own OpenRouter key (inner#1953) the call is held to that upstream and its failures are the key's.
            }, undefined, onAccount ? accountKeys({ openrouter: "acct-or" }) : undefined)
            .catch((e: unknown) => e);
          clearTimeout(timer);
          fakes.openrouter.release();
          const reached = outcome instanceof Error ? costsOf(outcome) : (outcome as { costs: Cost[] }).costs;
          expect(reached.map((cost) => keyOf(cost, fees)).sort()).toEqual([...billed].sort());
          if (onAccount) expect(reached.map((cost) => cost.payer)).toEqual(reached.map(() => "account"));
        },
      ),
      { numRuns: 60 },
    );
  });
});
