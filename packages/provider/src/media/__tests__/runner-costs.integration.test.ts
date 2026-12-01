// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { Cost } from "../../cost.js";
import type { MediaBinding, ProviderConfigInput } from "../../config/schema.js";
import { AccountKeyFailure, costsOf, DeadlinePassed, SendNotAccepted, UpstreamTaskFailed } from "../../errors.js";
import { Aborted, NoAnswer } from "../../http/errors.js";
import { SIDE_REQUEST_MS } from "../../http/request.js";
import { createProvider, type Provider } from "../../provider.js";
import type { Route } from "../../routing/route.js";
import { createMediaRunner, type MediaAnswer, type MediaRunner, type MediaTicket } from "../runner.js";
import { accepted, billedIds, billing, fakeUpstream, finishedAtOnce, result, submits, type FakeUpstream, type Reply } from "./fake-upstream.js";
import { accountKeys } from "../../__tests__/keys-harness.js";
import { feeArb, rawCharged, withFees, type Fees } from "../../__tests__/rated-harness.js";

// Every billed answer reaches the caller once, whatever way the run ends, its known amount the upstream's raw one
// times one plus its top-up fee only on our keys.

const pricing = { kind: "formula", base_price: 0, formula: "", discount_rate: 100 };
const DEFAULT: Route = { mode: "default" };
const POLL_MS = 3_000;

let a: FakeUpstream;
let b: FakeUpstream;

beforeEach(async () => {
  a = await fakeUpstream();
  b = await fakeUpstream();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([a.close(), b.close()]);
});

/**
 * One binding of a model on one of the fakes.
 * @param upstream - The upstream.
 * @param weight - Its weight.
 * @param extra - The rest of the binding.
 * @returns The binding.
 */
const bound = (upstream: string, weight: number, extra: Partial<MediaBinding>): MediaBinding => ({ upstream, weight, model_id: "bytedance/seedance", params: {}, pricing, ...extra });

const voiceClone: Partial<MediaBinding> = {
  model_id: "minimax/voice-clone",
  params: { audio: { field: "audio" } },
  reused_by: "audio",
  extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after" }],
};

// A Tripo generation with the optional rig after it (inner#1692); like the shipped
// binding, no field carries rig_skeleton.
const tripoRig: Partial<MediaBinding> = {
  model_id: "tripo3d/h3.1/text-to-3d",
  prompt_field: "prompt",
  params: { texture: { field: "texture" } },
  extra_steps: [{ kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeleton", optional: true, pricing }],
};

/**
 * The configuration of these cases.
 * @param fees - The top-up fee each upstream's credits carry; none by default.
 * @returns The raw configuration.
 */
function config(fees: Fees = {}): ProviderConfigInput {
  return {
    upstreams: withFees({
      ws_a: { kind: "wavespeed", base_url: a.url, key_env: "WS_A_KEY" },
      ws_b: { kind: "wavespeed", base_url: b.url, key_env: "WS_B_KEY" },
    }, fees),
    media: {
      models: {
        seedance: { upstreams: [bound("ws_a", 1, { prompt_field: "prompt" }), bound("ws_b", 2, { prompt_field: "prompt" })] },
        "voice-clone": { upstreams: [bound("ws_a", 1, voiceClone), bound("ws_b", 2, voiceClone)] },
        tripo: { upstreams: [bound("ws_a", 1, tripoRig), bound("ws_b", 2, tripoRig)] },
        // The same optional rig with no param to switch it: every run asks for it.
        "tripo-always-rigged": { upstreams: [bound("ws_a", 1, { ...tripoRig, extra_steps: [{ kind: "rig", endpoint: "tripo3d/rig", at: "after", optional: true, pricing }] })] },
      },
    },
  };
}

/**
 * The provider over the fakes.
 * @param fees - The top-up fee each upstream's credits carry; none by default.
 * @returns The provider.
 */
function provider(fees: Fees = {}): Provider {
  const keys: Record<string, string> = { WS_A_KEY: "key-a", WS_B_KEY: "key-b" };
  return createProvider({ config: config(fees), keyOf: (name) => keys[name], llmMaxRetries: 2, cleanText: (t) => t });
}

/**
 * A runner over the fakes.
 * @param fees - The top-up fee each upstream's credits carry; none by default.
 * @returns The runner.
 */
const runner = (fees: Fees = {}): MediaRunner => createMediaRunner(provider(fees), { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: POLL_MS });

const stored = (ticket: MediaTicket): MediaTicket => JSON.parse(JSON.stringify(ticket)) as MediaTicket;
const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options = { idempotencyKey: "task-1", sourceKeys: { "https://cdn.example/a.mp3": "sha-a" }, clones: [], durations: {} };
const video = { prompt: "a fox in snow", params: {} };
const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };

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
 * Plan the video run and send its submit.
 * @param r - The runner.
 * @returns What the send answered, or what it threw.
 */
async function submitVideo(r: MediaRunner): Promise<MediaAnswer | unknown> {
  const planned = expectState(await r.plan("seedance", video, DEFAULT, options), "send");
  return r.send(stored(planned.ticket), live()).catch((e: unknown) => e);
}

const lookupOf = (predictionId: string, upstream = "ws_a"): unknown => ({ state: "pending", lookup: { upstream, predictionId } });

describe("a submit answered 2xx whose answer cannot be read is sent with its outcome unknown", () => {
  it.each([
    ["not JSON", (): void => a.answer(() => ({ status: 200, raw: "<html>ok</html>", contentType: "text/html" }))],
    ["no id and no outputs", (): void => a.answer(() => ({ status: 200, body: { code: 200, data: { status: "created" } } }))],
    ["an id that is not a string", (): void => a.answer(() => ({ status: 200, body: { code: 200, data: { id: 123, status: "created", outputs: [] } } }))],
    ["a body cut before its end", (): void => a.answer(() => ({ status: 200, raw: "{\"code\":200,\"data\":{\"id\":\"p", contentType: "application/json", hold: true }))],
  ])("%s: throws NoAnswer carrying one missing cost, and moves to no other upstream", async (_name, answer) => {
    answer();
    b.answer(() => accepted("p-b"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options), "send");
    const error = await r.send(stored(planned.ticket), { deadlineAt: Date.now() + 1_500 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NoAnswer);
    expect(costsOf(error)).toEqual([expect.objectContaining({ state: "missing" })]);
    expect(submits(b.seen)).toHaveLength(0);
    a.release();
  });

  it("the next pickup recovers the ticket with the duplicate-cost warning", async () => {
    a.answer(() => ({ status: 200, raw: "<html>ok</html>", contentType: "text/html" }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options), "send");
    await r.send(stored(planned.ticket), live()).catch(() => undefined);
    const recovered = expectState(await r.recover(stored(planned.ticket), live()), "send");
    expect(recovered.warnings.map((w) => w.code)).toContain("potential_duplicate_cost");
  });
});

describe("a submit that finished at once without a prediction id to bill", () => {
  it("answers done with one missing cost", async () => {
    a.answer(({ path }) => (path === "/billings/search" ? billing([]) : { status: 200, body: { code: 200, data: { status: "completed", outputs: ["https://out.example/v.mp4"] } } }));
    const done = expectState(await submitVideo(runner()) as MediaAnswer, "done");
    expect(done.costs).toEqual([expect.objectContaining({ state: "missing" })]);
    expect(billedIds(a.seen)).toEqual([]);
  });
});

describe("a failed run hands back a lookup for every prediction an upstream accepted", () => {
  it("when the upstream fails the prediction", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : result("p1", "failed", [], "boom")));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect(failed.costs).toEqual([lookupOf("p1")]);
  });

  it("when the finished prediction carries no output", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : result("p1", "completed", [])));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect(failed.costs).toEqual([lookupOf("p1")]);
  });

  it("when a submit that finished at once carries no usable output", async () => {
    a.answer(() => finishedAtOnce("p1", [{ not: "a url" }]));
    const failed = expectState(await submitVideo(runner()) as MediaAnswer, "failed");
    expect(failed.costs).toEqual([lookupOf("p1")]);
  });

  it("for the steps done before the one that failed as well", async () => {
    a.answer(({ method, path }) => {
      if (method === "POST") return path === "/minimax/voice-clone" ? accepted("p-voice") : accepted("p-speak");
      return path.includes("p-voice") ? result("p-voice", "completed", []) : result("p-speak", "failed", [], "boom");
    });
    const r = runner();
    let answer: MediaAnswer = await r.plan("voice-clone", speech, DEFAULT, options);
    for (let turn = 0; turn < 6 && (answer.state === "send" || answer.state === "running"); turn++) {
      answer = answer.state === "send" ? await r.send(stored(answer.ticket), live()) : await r.poll(stored(answer.ticket), live());
    }
    const failed = expectState(answer, "failed");
    expect(failed.costs).toEqual([lookupOf("p-voice"), lookupOf("p-speak")]);
  });
});

describe("abandon: what a ticket cost when its task ends on a throw", () => {
  it("hands back a lookup for the accepted prediction of a running ticket", async () => {
    a.answer(() => accepted("p1"));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    expect(r.abandon(stored(running.ticket)).costs).toEqual([lookupOf("p1")]);
  });

  it("hands back nothing for a ticket no upstream accepted", async () => {
    const planned = expectState(await runner().plan("seedance", video, DEFAULT, options), "send");
    expect(runner().abandon(stored(planned.ticket)).costs).toEqual([]);
  });

  it("hands back the done steps of a run whose next step was refused at the deadline", async () => {
    a.answer(({ method, path }) => (method === "POST" ? (path === "/minimax/voice-clone" ? accepted("p-voice") : "hang") : result("p-voice", "completed", [])));
    const r = runner();
    const sent = expectState(await r.send(stored(expectState(await r.plan("voice-clone", speech, DEFAULT, options), "send").ticket), live()), "running");
    const next = expectState(await r.poll(stored(sent.ticket), live()), "send");
    const error = await r.send(stored(next.ticket), { deadlineAt: Date.now() + 300 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeadlinePassed);
    expect(costsOf(error)).toEqual([]);
    expect(r.abandon(stored(next.ticket)).costs).toEqual([lookupOf("p-voice")]);
    a.release();
  });
});

describe("an asynchronously accepted step pins the run to its upstream", () => {
  it("a later step's 503 is retried on the same upstream, not moved", async () => {
    a.answer(({ method, path }) => {
      if (method === "POST") return path === "/minimax/voice-clone" ? accepted("p-voice") : { status: 503, body: {} };
      return result("p-voice", "completed", []);
    });
    b.answer(() => accepted("p-b"));
    vi.spyOn(Math, "random").mockReturnValue(0);
    const r = runner();
    const sent = expectState(await r.send(stored(expectState(await r.plan("voice-clone", speech, DEFAULT, options), "send").ticket), live()), "running");
    const next = expectState(await r.poll(stored(sent.ticket), live()), "send");
    await expect(r.send(stored(next.ticket), live())).rejects.toBeInstanceOf(SendNotAccepted);
    expect(submits(b.seen)).toHaveLength(0);
  });
});

describe("a submit refused for now is delivered three times before the run moves", () => {
  it.each([408, 429])("%i", async (status) => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer(() => ({ status, body: {} }));
    const moved = expectState(await submitVideo(runner()) as MediaAnswer, "send");
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
    expect(submits(a.seen)).toHaveLength(3);
  });
});

describe("billing", () => {
  it("asks again within the lookup when the billing search answers 503, as a replay-safe read", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    let searches = 0;
    a.answer(({ path }) => {
      if (path !== "/billings/search") return finishedAtOnce("p1", ["https://out.example/v.mp4"]);
      return ++searches === 1 ? { status: 503, body: {} } : billing([{ type: "deduct", price: 0.2 }]);
    });
    const done = expectState(await submitVideo(runner()) as MediaAnswer, "done");
    expect(done.costs).toEqual([{ state: "known", usd: 0.2, source: "billing", upstream: "ws_a" }]);
    expect(searches).toBe(2);
  });
});

describe("a failed prediction's words", () => {
  it("carries the words of a failure whose error is not a string", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : { status: 200, body: { code: 200, data: { id: "p1", status: "failed", outputs: [], error: 42 } } }));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe("42");
  });
});

describe("a legacy step's inline cost", () => {
  it.each([0, 0.5])("is carried as a reported cost beside the billing of the predictions, rated with the upstream's fee of %s", async (fee) => {
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      return method === "POST" ? accepted("p-speak") : result("p-speak", "completed", ["https://out.example/s.mp3"]);
    });
    const legacy = {
      steps: [
        { position: 0, kind: "voice" as const, endpoint: "minimax/voice-clone", itemIndex: null, status: "done" as const, predictionId: "p-voice", output: { voiceId: "BreaticOld", prediction: "p-voice" }, inlineCostUsd: 0.12 },
        { position: 1, kind: "speak" as const, endpoint: "minimax/speech-2.8-hd", itemIndex: null, status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 },
      ],
    };
    const r = runner(fee === 0 ? {} : { ws_a: fee });
    const next = expectState(await r.ticketFromLegacy("voice-clone", speech, DEFAULT, options, legacy), "send");
    const speaking = expectState(await r.send(stored(next.ticket), live()), "running");
    const done = expectState(await r.poll(stored(speaking.ticket), live()), "done");
    expect(done.costs).toContainEqual(fee === 0
      ? { state: "known", usd: 0.12, source: "reported", upstream: "ws_a" }
      : { state: "known", usd: 0.12 * (1 + fee), upstreamUsd: 0.12, source: "reported", upstream: "ws_a" });
  });
});

describe("pacing and the deadline", () => {
  it("asks again after the caller's poll interval", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : result("p1", "processing")));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const before = Date.now();
    const again = expectState(await r.poll(stored(running.ticket), live()), "running");
    expect(again.askAgainAt).toBeGreaterThanOrEqual(before + POLL_MS);
    expect(again.askAgainAt).toBeLessThanOrEqual(Date.now() + POLL_MS);
  });

  it("requires the poll interval", () => {
    // @ts-expect-error pollIntervalMs is required: a missing one asked again at once.
    expect(() => createMediaRunner(provider(), { mediaLimits: { maxMediaBytes: 1 } })).not.toThrow();
  });

  it("calls a submit cut by its deadline timer DeadlinePassed, though the clock reads a moment before it", async () => {
    a.answer(() => "hang");
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options), "send");
    const real = Date.now.bind(Date);
    const started = real();
    const deadlineAt = started + 300;
    // The timer fires on time; the clock read after it lags, as a timer firing early would see it.
    vi.spyOn(Date, "now").mockImplementation(() => (real() >= started + 200 ? real() - 150 : real()));
    await expect(r.send(stored(planned.ticket), { deadlineAt })).rejects.toBeInstanceOf(DeadlinePassed);
  });
});

describe("a billing read is a side request", () => {
  it("hands back a finished run within the side-request limit while its billing endpoint hangs, its cost missing", async () => {
    a.answer(({ method, path }) => (path === "/billings/search" ? "hang" : method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"])));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const started = Date.now();
    const done = expectState(await r.poll(stored(running.ticket), { deadlineAt: started + 600_000 }), "done");
    expect(Date.now() - started).toBeLessThan(SIDE_REQUEST_MS + 5_000);
    expect(done.costs).toEqual([{ state: "missing", reason: "billing_query_failed", upstream: "ws_a" }]);
  }, 60_000);

  it("hands back a finished run of two predictions within one side-request limit while its billing endpoint hangs", async () => {
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return "hang";
      if (method === "POST") return path === "/minimax/voice-clone" ? accepted("p-voice") : accepted("p-speak");
      return path.includes("p-voice") ? result("p-voice", "completed", []) : result("p-speak", "completed", ["https://out.example/s.mp3"]);
    });
    const r = runner();
    let answer: MediaAnswer = await r.plan("voice-clone", speech, DEFAULT, options);
    let lastCallMs = 0;
    for (let turn = 0; turn < 6 && (answer.state === "send" || answer.state === "running"); turn++) {
      const started = Date.now();
      const bounds = { deadlineAt: started + 600_000 };
      answer = answer.state === "send" ? await r.send(stored(answer.ticket), bounds) : await r.poll(stored(answer.ticket), bounds);
      lastCallMs = Date.now() - started;
    }
    const done = expectState(answer, "done");
    expect(lastCallMs).toBeLessThan(SIDE_REQUEST_MS + 5_000);
    expect(done.costs).toEqual([{ state: "missing", reason: "billing_query_failed", upstream: "ws_a" }, { state: "missing", reason: "billing_query_failed", upstream: "ws_a" }]);
  }, 90_000);

  it("stops a billing read at the call's own deadline when that comes sooner, its cost missing", async () => {
    a.answer(({ method, path }) => (path === "/billings/search" ? "hang" : method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"])));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const started = Date.now();
    const done = expectState(await r.poll(stored(running.ticket), { deadlineAt: started + 2_000 }), "done");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(done.costs).toEqual([{ state: "missing", reason: "billing_query_failed", upstream: "ws_a" }]);
  });

  it("stops a billing read when the caller stops, its cost missing", async () => {
    a.answer(({ method, path }) => (path === "/billings/search" ? "hang" : method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"])));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    const stop = new AbortController();
    const started = Date.now();
    setTimeout(() => stop.abort(), 1_000);
    const done = expectState(await r.poll(stored(running.ticket), { deadlineAt: started + 600_000, signal: stop.signal }), "done");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(done.costs).toEqual([{ state: "missing", reason: "billing_query_failed", upstream: "ws_a" }]);
  });

  it("ends a last cost lookup within the side-request limit while the billing endpoint hangs, its cost missing", async () => {
    a.answer(() => "hang");
    const started = Date.now();
    const cost = await provider().cost.lookup({ upstream: "ws_a", predictionId: "p1" }, { lastAttempt: true });
    expect(Date.now() - started).toBeLessThan(SIDE_REQUEST_MS + 5_000);
    expect(cost.state).toBe("missing");
  }, 60_000);
});

describe("a run's billed predictions reach the caller once, however it ends (critical path)", () => {
  const SUBMITS = ["accept", "finishNow", "busy", "refused", "unreadable"] as const;
  const POLLS = ["processing", "completed", "failed"] as const;

  it("property: whatever the submits and polls answer", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...SUBMITS), { maxLength: 6 }), fc.array(fc.constantFrom(...POLLS), { maxLength: 6 }), fc.boolean(), fc.record({ ws_a: feeArb, ws_b: feeArb }), fc.integer({ min: 4, max: 30 }), async (submitScript, pollScript, onAccount, fees, k) => {
        const price = 2 ** -k;
        // On the payer's own WaveSpeed key (inner#1953) the run is held to that upstream and its failures are the key's.
        const keys = onAccount ? { keys: accountKeys({ ws_a: "acct-ws" }) } : {};
        vi.spyOn(Math, "random").mockReturnValue(0);
        let s = 0;
        let p = 0;
        let acceptedCount = 0;
        let unreadable = 0;
        const fake = ({ method, path }: { method: string; path: string }): ReturnType<typeof accepted> => {
          if (path === "/billings/search") return billing([{ type: "deduct", price }]);
          const id = path.split("/")[2] ?? "";
          if (method !== "POST") {
            const next = pollScript[p++] ?? "completed";
            return next === "completed" ? result(id, "completed", ["https://out.example/s.mp3"]) : next === "failed" ? result(id, "failed", [], "boom") : result(id, "processing");
          }
          const next = submitScript[s++] ?? "accept";
          if (next === "accept" || next === "finishNow") {
            acceptedCount++;
            return next === "accept" ? accepted(`p-${s}`) : finishedAtOnce(`p-${s}`, ["https://out.example/s.mp3"]);
          }
          if (next === "unreadable") {
            unreadable++;
            return { status: 200, raw: "<html>", contentType: "text/html" };
          }
          return next === "busy" ? { status: 503, body: {} } : { status: 400, body: { message: "bad" } };
        };
        a.answer(fake);
        b.answer(fake);
        const r = runner(fees);
        const reached: Cost[] = [];
        let answer: MediaAnswer = await r.plan("voice-clone", speech, DEFAULT, { ...options, ...keys });
        let ended = false;
        for (let turn = 0; turn < 16 && !ended && (answer.state === "send" || answer.state === "running"); turn++) {
          const ticket = stored((answer as { ticket: MediaTicket }).ticket);
          if (answer.state === "running") {
            answer = await r.poll(ticket, { ...live(), ...keys });
            continue;
          }
          try {
            answer = await r.send(ticket, { ...live(), ...keys });
          } catch (error) {
            reached.push(...costsOf(error));
            if (error instanceof NoAnswer) answer = await r.recover(ticket, { ...live(), ...keys });
            // A failure of the payer's key ends the run; what it was billed rides on the error.
            else if (error instanceof AccountKeyFailure) ended = true;
            else if (!(error instanceof SendNotAccepted)) throw error;
          }
        }
        if (ended) reached.push(...r.abandon(stored((answer as { ticket: MediaTicket }).ticket)).costs);
        else if (answer.state === "done" || answer.state === "failed") reached.push(...answer.costs);
        else reached.push(...r.abandon(stored((answer as { ticket: MediaTicket }).ticket)).costs);
        const billingEntries = reached.filter((c) => (c.state === "known" && c.source === "billing") || (c.state === "pending" && typeof c.lookup.predictionId === "string")).length;
        expect(billingEntries).toBe(acceptedCount);
        expect(reached.filter((c) => c.state === "missing")).toHaveLength(unreadable);
        if (onAccount) expect(reached.map((cost) => cost.payer)).toEqual(reached.map(() => "account"));
        for (const cost of reached) if (cost.state === "known") expect(rawCharged(cost, fees)).toBe(price);
        // A billing lookup left pending is rated the same way once it is answered.
        const p2 = provider(fees);
        for (const cost of reached) {
          if (cost.state !== "pending") continue;
          const found = await p2.cost.lookup(cost.lookup, { lastAttempt: true, ...(onAccount ? { keys: accountKeys({ ws_a: "acct-ws" }) } : {}) });
          expect(rawCharged(found, fees)).toBe(price);
        }
      }),
      { numRuns: 40 },
    );
  });
});

describe("a run's billed answers on fal and SandBase reach the caller once, however it ends (critical path)", () => {
  const FAL_SUBMITS = ["accept", "unreadable", "cut", "busy", "locked", "noModel", "cut503", "cut429", "cut403Locked", "cut400"] as const;
  const FAL_STATUSES = ["inProgress", "completed", "completedWithError"] as const;
  const FAL_RESULTS = ["ok", "dataUri", "busyForAPoll", "refused"] as const;
  const FAL_BILLINGS = ["events", "none", "forbidden", "busy", "malformed"] as const;
  /** A refusal whose body breaks off, with and without an id header: billed by nobody. */
  const CUT_REFUSALS = ["cut503", "cut503Named", "cut429", "cut429Named", "cut402", "cut402Named", "cut400", "cut400Named"] as const;
  const SB_SUBMITS = ["accept", "finishNow", "finishNowDataUri", "finishNowNoId", "failedNow", "overLimitNamed", "overLimitUnnamed", "unreadable", "cutNamed", "cutUnnamed", "cutEmptyTaskId", "emptyId", "emptyHeader", "busy", "balance", "noModel", ...CUT_REFUSALS] as const;
  const SB_ASKS = ["running", "completed", "completedEmpty", "dataUri", "failed", "overLimit", "busy"] as const;
  const SB_COSTS = ["settled", "unsettled", "unknown", "busy", "malformed", "noCost"] as const;
  /** The caller's media limit here: a SandBase answer carrying a bigger inline file is over the read limit. */
  const MAX_MEDIA_BYTES = 2_000;
  const smallDataUri = `data:audio/mpeg;base64,${Buffer.from("ID3 tiny").toString("base64")}`;
  const bigDataUri = `data:audio/mpeg;base64,${Buffer.alloc(MAX_MEDIA_BYTES * 2, 7).toString("base64")}`;
  const song = { prompt: "a song", params: { song: "https://cdn.example/a.mp3" } };

  /**
   * fal (on fake a) with a reference upload before the song, and SandBase (on fake b) with the song alone.
   * @param falFirst - Whether fal has the lower weight.
   * @param fees - The top-up fee each upstream's credits carry; none by default.
   * @returns The raw configuration.
   */
  function resellers(falFirst: boolean, fees: Fees = {}): ProviderConfigInput {
    return {
      upstreams: withFees({
        fal: { kind: "fal", base_url: a.url, billing_url: `${a.url}/v1`, key_env: "FAL_KEY" },
        // A completed run without outputs fails at the next poll, so the property reaches that ending too.
        sandbase: { kind: "sandbase", base_url: `${b.url}/v1`, key_env: "SANDBASE_API_KEY", empty_output_wait_ms: 1 },
      }, fees),
      media: {
        models: {
          song: {
            upstreams: [
              {
                upstream: "fal",
                weight: falFirst ? 1 : 2,
                model_id: "mureka/song",
                prompt_field: "prompt",
                params: { song: { field: "reference_id" } },
                extra_steps: [{ kind: "upload_reference", endpoint: "mureka/upload", at: "before", for_param: "song" }],
                output_field: "audio",
                pricing,
              },
              { upstream: "sandbase", weight: falFirst ? 2 : 1, model_id: "mureka/song", prompt_field: "prompt", params: { song: { field: "song_url" } }, pricing },
            ],
          },
        },
      },
    };
  }

  /**
   * The next answer of a script, or its default once the script is spent.
   * @param script - The script.
   * @param fallback - The default.
   * @returns The answer.
   */
  const draw = <T>(script: { list: readonly T[]; at: number }, fallback: T): T => script.list[script.at++] ?? fallback;

  it("property: whatever fal and SandBase answer to submits, questions and cost lookups", async () => {
    const scripts = fc.record({
      falFirst: fc.boolean(),
      falSubmit: fc.array(fc.constantFrom(...FAL_SUBMITS), { maxLength: 5 }),
      falStatus: fc.array(fc.constantFrom(...FAL_STATUSES), { maxLength: 5 }),
      falResult: fc.array(fc.constantFrom(...FAL_RESULTS), { maxLength: 4 }),
      falBilling: fc.array(fc.constantFrom(...FAL_BILLINGS), { maxLength: 3 }),
      sbSubmit: fc.array(fc.constantFrom(...SB_SUBMITS), { maxLength: 5 }),
      sbAsk: fc.array(fc.constantFrom(...SB_ASKS), { maxLength: 4 }),
      sbCost: fc.array(fc.constantFrom(...SB_COSTS), { maxLength: 3 }),
      // The turn at which the caller's deadline has passed or the caller stopped, if any.
      endAt: fc.option(fc.nat(8), { nil: undefined }),
      endBy: fc.constantFrom("deadline", "abort"),
      fees: fc.record({ fal: feeArb, sandbase: feeArb }),
      onAccount: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(scripts, async (s) => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        const at = <T>(list: readonly T[]): { list: readonly T[]; at: number } => ({ list, at: 0 });
        const falSubmit = at(s.falSubmit);
        const falStatus = at(s.falStatus);
        const falResult = at(s.falResult);
        const falBilling = at(s.falBilling);
        const sbSubmit = at(s.sbSubmit);
        const sbAsk = at(s.sbAsk);
        const sbCost = at(s.sbCost);
        // Every billed answer the fakes gave: an id, unique across both, whose number n also gives its billed dollars,
        // 2 ** -n, a power of two so that each one is told apart and every product is exact; or none.
        let n = 0;
        const billedAs: string[] = [];
        let anonymous = 0;
        // Whether the last billing answer each id got was a failed read (a refusal, a 503 after the transport's sends,
        // a body the reader cannot read): such a cost is missing at once, never looked up again.
        const billingFailed = new Map<string, boolean>();
        const falKinds = new Map<string, "upload" | "song">();
        let resultBusy = 0;
        const usdOf = (id: string): number => 2 ** -Number(id.slice(1));
        /**
         * Bill a new id on one of the fakes.
         * @param prefix - `r` for fal, `s` for SandBase.
         * @returns The id.
         */
        const bill = (prefix: string): string => {
          const id = `${prefix}${++n}`;
          billedAs.push(id);
          return id;
        };
        a.answer(({ method, path, query }): Reply | undefined => {
          if (path === "/v1/models/billing-events") {
            const id = new URLSearchParams(query).get("request_id") ?? "";
            const next = draw(falBilling, "events");
            billingFailed.set(id, next === "forbidden" || next === "busy" || next === "malformed");
            if (next === "busy") return { status: 503, body: { detail: "busy" } };
            if (next === "malformed") return { status: 200, body: { billing_events: [{ request_id: id, cost_total: "a lot", quantity: 1 }], has_more: false } };
            if (next === "forbidden") return { status: 403, body: { error: { type: "authorization_error", message: "forbidden" } } };
            return { status: 200, body: { billing_events: next === "none" ? [] : [{ request_id: id, cost_total: usdOf(id), quantity: 1 }], has_more: false } };
          }
          if (method === "POST") {
            const next = draw(falSubmit, "accept");
            if (next === "accept") {
              const id = bill("r");
              falKinds.set(id, path === "/mureka/upload" ? "upload" : "song");
              return { status: 200, body: { request_id: id, status_url: `${a.url}/q/requests/${id}/status`, response_url: `${a.url}/q/requests/${id}`, queue_position: 0 } };
            }
            if (next === "unreadable") {
              anonymous++;
              return { status: 200, raw: "<html>ok</html>", contentType: "text/html" };
            }
            if (next === "cut") {
              anonymous++;
              return { status: 200, raw: "{\"request_id\":\"r", contentType: "application/json", cut: true };
            }
            if (next === "busy") return { status: 503, body: { detail: "busy" } };
            if (next.startsWith("cut")) {
              const raw = next === "cut403Locked" ? "{\"detail\":\"User is locked. Reason: Exhausted bal" : "{\"detail\":\"bu";
              return { status: Number(next.slice(3, 6)), raw, contentType: "application/json", cut: true };
            }
            if (next === "locked") return { status: 403, body: { detail: "User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing." } };
            return { status: 404, body: { detail: 'Application "mureka" not found' } };
          }
          const asked = /^\/q\/requests\/([^/]+)(\/status)?$/.exec(path);
          if (asked === null) return undefined;
          const id = asked[1]!;
          if (asked[2] !== undefined) {
            const next = draw(falStatus, "completed");
            if (next === "inProgress") return { status: 202, body: { status: "IN_PROGRESS" } };
            return { status: 200, body: next === "completed" ? { status: "COMPLETED" } : { status: "COMPLETED", error: "content policy violation" } };
          }
          if (resultBusy > 0) {
            resultBusy--;
            return { status: 503, body: { detail: "busy" } };
          }
          const next = draw(falResult, "ok");
          if (next === "busyForAPoll") {
            // Every delivery of this poll's result read answers 503.
            resultBusy = 2;
            return { status: 503, body: { detail: "busy" } };
          }
          if (next === "refused") return { status: 422, body: { detail: [{ msg: "no media generated", type: "no_media_generated" }] } };
          if (falKinds.get(id) === "upload") return { status: 200, body: { id: `upload-${id}`, purpose: "reference" } };
          return { status: 200, body: { audio: { url: next === "dataUri" ? smallDataUri : `https://out.example/${id}.mp3` } } };
        });
        b.answer(({ method, path }): Reply | undefined => {
          if (method === "POST" && path === "/v1/run") {
            const next = draw(sbSubmit, "accept");
            const done = (url: string): { id?: string; status: string; outputs: { url: string }[] } => ({ status: "completed", outputs: [{ url }] });
            if (next === "accept") return { status: 202, body: { id: bill("s"), status: "pending" } };
            if (next === "finishNow" || next === "finishNowDataUri") {
              const id = bill("s");
              return { status: 200, body: { ...done(next === "finishNow" ? `https://out.example/${id}.mp3` : smallDataUri), id } };
            }
            if (next === "overLimitNamed") {
              const id = bill("s");
              return { status: 200, headers: { "x-task-id": id }, body: { ...done(bigDataUri), id } };
            }
            if (next === "failedNow") return { status: 200, body: { id: bill("s"), status: "failed", error: "boom" } };
            if (next === "cutNamed") return { status: 202, raw: `{"id":"${bill("s")}","sta`, contentType: "application/json", headers: { "x-request-id": `s${n}` }, cut: true };
            if (next === "emptyId") {
              anonymous++;
              return { status: 202, body: { id: "", status: "pending" } };
            }
            if (next === "emptyHeader") {
              anonymous++;
              return { status: 200, headers: { "x-task-id": "" }, body: done("https://out.example/empty-header.mp3") };
            }
            if (next === "cutEmptyTaskId") return { status: 202, raw: `{"id":"${bill("s")}","sta`, contentType: "application/json", headers: { "x-task-id": "", "x-request-id": `s${n}` }, cut: true };
            if (next === "cutUnnamed") {
              anonymous++;
              return { status: 202, raw: "{\"id\":\"s", contentType: "application/json", cut: true };
            }
            if (next === "finishNowNoId" || next === "overLimitUnnamed" || next === "unreadable") {
              anonymous++;
              if (next === "unreadable") return { status: 200, raw: "<html>ok</html>", contentType: "text/html" };
              return { status: 200, body: done(next === "finishNowNoId" ? "https://out.example/no-id.mp3" : bigDataUri) };
            }
            if (next === "busy") return { status: 503, body: { error: "busy" } };
            if ((CUT_REFUSALS as readonly string[]).includes(next)) {
              const headers = next.endsWith("Named") ? { "x-task-id": `refused${n}`, "x-request-id": `refused${n}` } : undefined;
              return { status: Number(next.slice(3, 6)), raw: "{\"error\":\"insufficient bal", contentType: "application/json", headers, cut: true };
            }
            if (next === "balance") return { status: 402, body: { error: "insufficient balance" } };
            return { status: 404, body: { error: "model not found: mureka/song" } };
          }
          const run = /^\/v1\/run\/([^/]+)$/.exec(path);
          if (run !== null) {
            const id = run[1]!;
            const next = draw(sbAsk, "completed");
            if (next === "busy") return { status: 503, body: { error: "busy" } };
            if (next === "completedEmpty") return { status: 200, body: { id, status: "completed" } };
            if (next === "running") return { status: 200, body: { id, status: "running" } };
            if (next === "failed") return { status: 200, body: { id, status: "failed", error: "boom" } };
            const url = next === "completed" ? `https://out.example/${id}.mp3` : next === "dataUri" ? smallDataUri : bigDataUri;
            return { status: 200, body: { id, status: "completed", outputs: [{ url }] } };
          }
          const cost = /^\/v1\/tasks\/([^/]+)\/cost$/.exec(path);
          if (cost === null) return undefined;
          const next = draw(sbCost, "settled");
          billingFailed.set(cost[1]!, next === "busy" || next === "malformed" || next === "noCost");
          if (next === "busy") return { status: 503, body: { error: "busy" } };
          if (next === "malformed") return { status: 200, body: { id: cost[1], settled: true, currency: "USD", cost: "n/a" } };
          if (next === "noCost") return { status: 200, body: { id: cost[1], settled: true, currency: "USD" } };
          if (next === "unknown") return { status: 404, body: { error: "task not found" } };
          return { status: 200, body: { id: cost[1], settled: next === "settled", currency: "USD", cost: String(usdOf(cost[1]!)) } };
        });
        const keys: Record<string, string> = { FAL_KEY: "fal-key", SANDBASE_API_KEY: "sb-key" };
        const p = createProvider({ config: resellers(s.falFirst, s.fees), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
        const r = createMediaRunner(p, { mediaLimits: { maxMediaBytes: MAX_MEDIA_BYTES }, pollIntervalMs: 0 });
        const reached: Cost[] = [];
        // On the payer's own keys (inner#1953) the run is held to the first upstream the account holds a key for.
        const held = s.onAccount ? { keys: accountKeys({ fal: "acct-fal", sandbase: "acct-sb" }) } : {};
        let answer: MediaAnswer = await r.plan("song", song, DEFAULT, { ...options, ...held });
        let givenUp = false;
        for (let turn = 0; turn < 24 && (answer.state === "send" || answer.state === "running"); turn++) {
          const ticket = stored((answer as { ticket: MediaTicket }).ticket);
          const ended = turn === s.endAt;
          const bounds = { ...(!ended ? live() : s.endBy === "deadline" ? { deadlineAt: Date.now() - 1 } : { deadlineAt: Date.now() + 60_000, signal: AbortSignal.abort() }), ...held };
          try {
            answer = answer.state === "running" ? await r.poll(ticket, bounds) : await r.send(ticket, bounds);
          } catch (error) {
            reached.push(...costsOf(error));
            // A failure of the payer's key, as a deadline or the caller's stop, ends the run.
            if (error instanceof DeadlinePassed || error instanceof Aborted || error instanceof AccountKeyFailure) {
              // The caller gives the run up: what the ticket still holds comes from abandon.
              reached.push(...r.abandon(ticket).costs);
              givenUp = true;
              break;
            }
            if (error instanceof NoAnswer) answer = await r.recover(ticket, { ...live(), ...held });
            else if (!(error instanceof SendNotAccepted)) throw error;
          }
          if (ended) break;
        }
        if (!givenUp) {
          if (answer.state === "done" || answer.state === "failed") reached.push(...answer.costs);
          else reached.push(...r.abandon(stored((answer as { ticket: MediaTicket }).ticket)).costs);
        }
        const identified: string[] = [];
        let missing = 0;
        for (const cost of reached) {
          if (cost.state === "missing") missing++;
          else if (cost.state === "pending") {
            identified.push(String(cost.lookup.predictionId));
            expect(cost.lookup.upstream).toBe(String(cost.lookup.predictionId).startsWith("r") ? "fal" : "sandbase");
          } else {
            expect(cost.source).toBe("billing");
            const raw = rawCharged(cost, s.fees);
            const id = billedAs.find((x) => usdOf(x) === raw);
            expect(id).toBeDefined();
            identified.push(id!);
          }
          if (s.onAccount) expect(cost.payer).toBe("account");
        }
        const unread = billedAs.filter((id) => billingFailed.get(id) === true);
        expect(identified.sort()).toEqual(billedAs.filter((id) => !unread.includes(id)).sort());
        expect(missing).toBe(anonymous + unread.length);
      }),
      { numRuns: 60 },
    );
  });

  it.each([
    ["fal", 503, false, true],
    ["fal", 429, false, true],
    ["fal", 400, false, false],
    ["sandbase", 503, false, true],
    ["sandbase", 503, true, true],
    ["sandbase", 429, false, true],
    ["sandbase", 429, true, true],
    ["sandbase", 402, false, true],
    ["sandbase", 402, true, true],
    ["sandbase", 400, false, false],
    ["sandbase", 400, true, false],
  ] as const)("a %s submit answered %i whose body breaks off (id header: %s) is that status, nothing billed; moves on: %s", async (first, status, named, moves) => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const refuse = (): Reply => ({ status, raw: "{\"error\":\"insufficient bal", contentType: "application/json", headers: named ? { "x-task-id": "t1", "x-request-id": "t1" } : undefined, cut: true });
    (first === "fal" ? a : b).answer(({ method }) => (method === "POST" ? refuse() : undefined));
    const keys: Record<string, string> = { FAL_KEY: "fal-key", SANDBASE_API_KEY: "sb-key" };
    const p = createProvider({ config: resellers(first === "fal"), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
    const r = createMediaRunner(p, { mediaLimits: { maxMediaBytes: MAX_MEDIA_BYTES }, pollIntervalMs: 0 });
    const planned = expectState(await r.plan("song", song, DEFAULT, options), "send");
    const answer = await r.send(stored(planned.ticket), live());
    if (moves) expect(expectState(answer, "send").warnings.map((w) => w.code)).toContain("upstream_switched");
    else expect(expectState(answer, "failed").costs).toEqual([]);
  });
});

describe("a refusal whose body cannot be read is still its status", () => {
  const oversized = (status: number): ReturnType<typeof accepted> => ({ status, raw: "x".repeat(11 * 1024 * 1024), contentType: "text/plain" });

  it("a submit answered 503 with a body over the limit moves to the next upstream", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer(() => oversized(503));
    const moved = expectState(await submitVideo(runner()) as MediaAnswer, "send");
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
  });

  it("a submit answered 400 with a body over the limit fails the run", async () => {
    a.answer(() => oversized(400));
    expectState(await submitVideo(runner()) as MediaAnswer, "failed");
  });

  it("a poll answered 503 with a body over the limit is still running", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : oversized(503)));
    const r = runner();
    const running = expectState(await submitVideo(r) as MediaAnswer, "running");
    expectState(await r.poll(stored(running.ticket), live()), "running");
  });
});


describe("the optional rig after a 3D generation (inner#1692)", () => {
  const MODEL = "https://out.example/model.glb";
  const RIGGED = "https://out.example/rigged.glb";
  const GENERATE = "/tripo3d/h3.1/text-to-3d";
  const RIG = "/tripo3d/rig";
  const knight = (params: Record<string, unknown>): { prompt: string; params: Record<string, unknown> } => ({ prompt: "a knight", params: { texture: true, ...params } });

  /** How the rig ends: done with a model, failed, done with no output, refused at submit, or finished at once with no output. */
  type RigEnd = "rigged" | "failed" | "empty" | "refused" | "emptyAtOnce";

  /**
   * A WaveSpeed fake for one Tripo run: the generation p-gen bills 0.4; the rig p-rig
   * bills 0.3 when its prediction completed, with or without a model, and is deducted
   * and refunded when it failed.
   * @param rig - How the rig ends.
   * @param generation - How the generation ends.
   * @returns The route.
   */
  const tripoUpstream = (rig: RigEnd, generation: "completed" | "failed" = "completed") =>
    ({ method, path, body }: { method: string; path: string; body: unknown }): ReturnType<typeof accepted> => {
      if (path === "/billings/search") {
        const id = (body as { prediction_uuids: string[] }).prediction_uuids[0];
        if (id === "p-gen") return billing([{ type: "deduct", price: 0.4 }]);
        return rig === "failed" ? billing([{ type: "deduct", price: 0.3 }, { type: "refund", price: 0.3 }]) : billing([{ type: "deduct", price: 0.3 }]);
      }
      if (method === "POST") {
        if (path === GENERATE) return accepted("p-gen");
        if (rig === "refused") return { status: 400, body: { message: "cannot rig this model" } };
        if (rig === "emptyAtOnce") return finishedAtOnce("p-rig", []);
        return accepted("p-rig");
      }
      if (path.includes("p-gen")) return generation === "completed" ? result("p-gen", "completed", [MODEL]) : result("p-gen", "failed", [], "boom");
      if (rig === "failed") return result("p-rig", "failed", [], "rig failed");
      // A submit that finished at once with no outputs is read as still running (adapter.ts), so it is asked again.
      if (rig === "empty" || rig === "emptyAtOnce") return result("p-rig", "completed", []);
      return result("p-rig", "completed", [RIGGED]);
    };

  /**
   * Drive a run to its end as the caller does, sending and polling each stored ticket.
   * @param r - The runner.
   * @param first - The plan's answer.
   * @returns The last answer.
   */
  async function drive(r: MediaRunner, first: MediaAnswer): Promise<MediaAnswer> {
    let answer = first;
    for (let turn = 0; turn < 8 && (answer.state === "send" || answer.state === "running"); turn++) {
      answer = answer.state === "send" ? await r.send(stored(answer.ticket), live()) : await r.poll(stored(answer.ticket), live());
    }
    return answer;
  }

  /**
   * The predictions a run's costs account for: each one either looked up later or billed now.
   * @param costs - The answer's costs.
   * @returns The prediction ids, sorted, one entry per time it is reported.
   */
  const reported = (costs: readonly Cost[]): string[] => [
    ...costs.flatMap((c) => (c.state === "pending" && typeof c.lookup.predictionId === "string" ? [c.lookup.predictionId] : [])),
    ...billedIds(a.seen),
  ].sort();
  const knownUsd = (costs: readonly Cost[]): number => costs.reduce((sum, c) => sum + (c.state === "known" ? c.usd : 0), 0);

  it.each([
    ["off", { rig_skeleton: false }],
    ["absent", {}],
  ])("asks for no rig when rig_skeleton is %s", async (_what, params) => {
    a.answer(tripoUpstream("rigged"));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight(params), DEFAULT, options)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBeUndefined();
    expect(submits(a.seen).map((s) => s.path)).toEqual([GENERATE]);
  });

  it("sends the generation without the switch, then rigs the generated model for VRM bones", async () => {
    a.answer(tripoUpstream("rigged"));
    const r = runner();
    const planned = expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send");
    expect(planned.step.kind).toBe("generate");
    const generating = expectState(await r.send(stored(planned.ticket), live()), "running");
    expect(submits(a.seen)[0]).toMatchObject({ path: GENERATE, body: { prompt: "a knight", texture: true } });
    expect(submits(a.seen)[0]!.body).not.toHaveProperty("rig_skeleton");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    expect(toRig.step.kind).toBe("rig");
    const rigging = expectState(await r.send(stored(toRig.ticket), live()), "running");
    expect(submits(a.seen)[1]).toMatchObject({ path: RIG });
    expect(submits(a.seen)[1]!.body).toEqual({ model: MODEL, rig_type: "auto", spec: "vrm", out_format: "glb" });
    const done = expectState(await r.poll(stored(rigging.ticket), live()), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: RIGGED }]);
    expect(done.notice).toBeUndefined();
    expect(reported(done.costs)).toEqual(["p-gen", "p-rig"]);
    expect(knownUsd(done.costs)).toBeCloseTo(0.7, 9);
  });

  it.each<[string, RigEnd, string[], number]>([
    ["the rig prediction fails", "failed", ["p-gen", "p-rig"], 0],
    ["the rig prediction finishes with no output", "empty", ["p-gen", "p-rig"], 0.3],
    ["the rig submit finishes at once with no output", "emptyAtOnce", ["p-gen", "p-rig"], 0.3],
    ["the rig submit is refused with a 400", "refused", ["p-gen"], 0],
  ])("delivers the unrigged model with notice rig_failed when %s, the passed-over rig reported apart", async (_what, rig, predictions, rigUsd) => {
    a.answer(tripoUpstream(rig));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(done.servedBy).toBe("ws_a");
    expect(reported([...done.costs, ...done.passedOverCosts])).toEqual(predictions);
    // The delivered model costs the generation; what the failed rig cost, if anything, is reported apart.
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(done.passedOverCosts).toHaveLength(predictions.length - 1);
    expect(knownUsd(done.passedOverCosts)).toBeCloseTo(rigUsd, 9);
    expect([...done.costs, ...done.passedOverCosts].filter((c) => c.state === "missing")).toEqual([]);
    expect(submits(a.seen).map((s) => s.path)).toEqual([GENERATE, RIG]);
  });

  it("reports nothing apart when the rig rigged", async () => {
    a.answer(tripoUpstream("rigged"));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "done");
    expect(done.passedOverCosts).toEqual([]);
  });

  it("delivers the generated model with rig_failed when the rig submit is answered 503 on the caller's final try", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer((req) => (req.method === "POST" && req.path === RIG ? { status: 503, body: {} } : tripoUpstream("rigged")(req)));
    const r = runner();
    const generating = expectState(await r.send(stored(expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send").ticket), live()), "running");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    await expect(r.send(stored(toRig.ticket), live())).rejects.toBeInstanceOf(SendNotAccepted);
    const done = expectState(await r.send(stored(toRig.ticket), { ...live(), final: true }), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(done.passedOverCosts).toEqual([]);
  });

  it("delivers the generated model with rig_failed when the upstream says it has no rig model", async () => {
    a.answer((req) => (req.method === "POST" && req.path === RIG ? { status: 400, body: { message: "Model not found." } } : tripoUpstream("rigged")(req)));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(done.passedOverCosts).toEqual([]);
  });

  it("passes over a rig submit whose answer cannot be read on the caller's final try, reporting the lost answer apart", async () => {
    a.answer((req) => (req.method === "POST" && req.path === RIG ? { status: 200, raw: "<html>", contentType: "text/html" } : tripoUpstream("rigged")(req)));
    const r = runner();
    const generating = expectState(await r.send(stored(expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send").ticket), live()), "running");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    await expect(r.send(stored(toRig.ticket), live())).rejects.toBeInstanceOf(NoAnswer);
    const done = expectState(await r.send(stored(toRig.ticket), { ...live(), final: true }), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(done.passedOverCosts.filter((c) => c.state === "missing")).toHaveLength(1);
  });

  it("passes over a rig the upstream answers 4xx about while it runs, reporting its prediction apart", async () => {
    a.answer((req) => (req.method === "GET" && req.path.includes("p-rig") ? { status: 404, body: { message: "gone" } } : tripoUpstream("rigged")(req)));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(reported([...done.costs, ...done.passedOverCosts])).toEqual(["p-gen", "p-rig"]);
  });

  it("passes over a rig whose poll answer cannot be read, as the worker's step runner did with a non-JSON answer", async () => {
    a.answer((req) => (req.method === "GET" && req.path.includes("p-rig") ? { status: 200, raw: "<html>", contentType: "text/html" } : tripoUpstream("rigged")(req)));
    const r = runner();
    const done = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(knownUsd(done.costs)).toBeCloseTo(0.4, 9);
    expect(reported([...done.costs, ...done.passedOverCosts])).toEqual(["p-gen", "p-rig"]);
  });

  it("keeps waiting on a rig the upstream answers 429 about while it runs, as the worker's step runner did", async () => {
    a.answer((req) => (req.method === "GET" && req.path.includes("p-rig") ? { status: 429, body: {} } : tripoUpstream("rigged")(req)));
    const r = runner();
    const generating = expectState(await r.send(stored(expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send").ticket), live()), "running");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    const rigging = expectState(await r.send(stored(toRig.ticket), live()), "running");
    expectState(await r.poll(stored(rigging.ticket), live()), "running");
  });

  it("still throws for a busy generation on the final try: only an optional step is passed over", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer(() => ({ status: 503, body: {} }));
    b.answer(() => ({ status: 503, body: {} }));
    const r = runner();
    const planned = expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send");
    let answer: MediaAnswer = planned;
    // Each busy upstream switches to the next; the last one throws.
    for (let turn = 0; turn < 4 && answer.state === "send"; turn++) {
      try {
        answer = await r.send(stored(answer.ticket), { ...live(), final: true });
      } catch (error) {
        expect(error).toBeInstanceOf(SendNotAccepted);
        return;
      }
    }
    throw new Error(`expected SendNotAccepted, ended ${answer.state}`);
  });

  it("still fails the run when the generation fails, sending no rig", async () => {
    a.answer(tripoUpstream("rigged", "failed"));
    const r = runner();
    const failed = expectState(await drive(r, await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options)), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect(failed.costs).toEqual([lookupOf("p-gen")]);
    expect(submits(a.seen).map((s) => s.path)).toEqual([GENERATE]);
  });

  it("keeps a rig submit answered 503 on the upstream for the caller to retry, and abandon hands back both steps", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    a.answer((req) => (req.method === "POST" && req.path === RIG ? { status: 503, body: {} } : tripoUpstream("rigged")(req)));
    b.answer(() => accepted("p-b"));
    const r = runner();
    const generating = expectState(await r.send(stored(expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send").ticket), live()), "running");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    await expect(r.send(stored(toRig.ticket), live())).rejects.toBeInstanceOf(SendNotAccepted);
    expect(submits(b.seen)).toHaveLength(0);
    expect(r.abandon(stored(toRig.ticket)).costs).toEqual([lookupOf("p-gen")]);
  });

  it("abandon of a ticket waiting on the rig hands back the generation and the rig", async () => {
    a.answer(tripoUpstream("rigged"));
    const r = runner();
    const generating = expectState(await r.send(stored(expectState(await r.plan("tripo", knight({ rig_skeleton: true }), DEFAULT, options), "send").ticket), live()), "running");
    const toRig = expectState(await r.poll(stored(generating.ticket), live()), "send");
    const rigging = expectState(await r.send(stored(toRig.ticket), live()), "running");
    expect(r.abandon(stored(rigging.ticket)).costs).toEqual([lookupOf("p-gen"), lookupOf("p-rig")]);
  });

  it("continues a worker task whose rig already failed by delivering the generated model, as the worker's step runner did", async () => {
    a.answer(tripoUpstream("failed"));
    const legacy = {
      steps: [
        { position: 0, kind: "generate" as const, endpoint: "tripo3d/h3.1/text-to-3d", itemIndex: null, status: "done" as const, predictionId: "p-gen", output: { urls: [MODEL], prediction: "p-gen" }, inlineCostUsd: 0 },
        { position: 1, kind: "rig" as const, endpoint: "tripo3d/rig", itemIndex: null, status: "failed" as const, predictionId: "p-rig", output: { error: "rig failed" }, inlineCostUsd: 0 },
      ],
    };
    const r = runner();
    const done = expectState(await drive(r, await r.ticketFromLegacy("tripo", knight({ rig_skeleton: true }), DEFAULT, options, legacy)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(reported([...done.costs, ...done.passedOverCosts])).toEqual(["p-gen", "p-rig"]);
    expect(done.passedOverCosts).toHaveLength(1);
    expect(submits(a.seen)).toHaveLength(0);
  });

  it("continues a worker task whose always-asked rig was refused before any prediction by delivering the generated model", async () => {
    a.answer(tripoUpstream("refused"));
    const legacy = {
      steps: [
        { position: 0, kind: "generate" as const, endpoint: "tripo3d/h3.1/text-to-3d", itemIndex: null, status: "done" as const, predictionId: "p-gen", output: { urls: [MODEL], prediction: "p-gen" }, inlineCostUsd: 0 },
        { position: 1, kind: "rig" as const, endpoint: "tripo3d/rig", itemIndex: null, status: "failed" as const, predictionId: null, output: { error: "cannot rig this model" }, inlineCostUsd: 0 },
      ],
    };
    const r = runner();
    const done = expectState(await drive(r, await r.ticketFromLegacy("tripo-always-rigged", knight({}), DEFAULT, options, legacy)), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: MODEL }]);
    expect(done.notice).toBe("rig_failed");
    expect(reported([...done.costs, ...done.passedOverCosts])).toEqual(["p-gen"]);
    expect(submits(a.seen)).toHaveLength(0);
  });

  describe("property (critical path): whatever the generation and the rig answer", () => {
    const SUBMITS = ["accept", "finishNow", "finishEmpty", "busy", "refused", "unreadable", "noModel"] as const;
    const POLLS = ["processing", "completed", "empty", "failed", "gone", "busy", "unreadable"] as const;

    it("every accepted prediction reaches the caller once, an optional rig never fails the run, and the outputs and notice follow the rig", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom(...SUBMITS), { maxLength: 8 }),
          fc.array(fc.constantFrom(...POLLS), { maxLength: 8 }),
          fc.constantFrom<"on" | "off" | "absent">("on", "off", "absent"),
          // After this many refused sends, the caller makes its final try.
          fc.integer({ min: 0, max: 4 }),
          async (submitScript, pollScript, rigSwitch, triesBeforeFinal) => {
            vi.spyOn(Math, "random").mockReturnValue(0);
            let s = 0;
            let p = 0;
            let acceptedCount = 0;
            let unreadable = 0;
            let rigSubmits = 0;
            let rigAccepted = 0;
            let notAccepted = 0;
            // The rig's last final answer: rigged, or not rigged (failed, refused, no output).
            let rigFate: "rigged" | "lost" | undefined;
            const fake = ({ method, path }: { method: string; path: string }): ReturnType<typeof accepted> => {
              if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
              if (method !== "POST") {
                const id = path.split("/")[2] ?? "";
                const isRig = id.startsWith("rig-");
                const next = pollScript[p++] ?? "completed";
                if (next === "processing") return result(id, "processing");
                if (next === "busy") return { status: 429, body: {} };
                if (next === "unreadable") {
                  // The generation is never unreadable while it runs here: only the rig is passed over.
                  if (!isRig) return result(id, "processing");
                  rigFate = "lost";
                  return { status: 200, raw: "<html>", contentType: "text/html" };
                }
                // The generation is never refused while it runs here: only the rig is passed over.
                if (next === "gone") {
                  if (!isRig) return result(id, "processing");
                  rigFate = "lost";
                  return { status: 404, body: { message: "gone" } };
                }
                if (next === "completed") {
                  if (isRig) rigFate = "rigged";
                  return result(id, "completed", [isRig ? RIGGED : MODEL]);
                }
                if (isRig) rigFate = "lost";
                return next === "empty" ? result(id, "completed", []) : result(id, "failed", [], "boom");
              }
              const isRig = path === RIG;
              if (isRig) rigSubmits++;
              const next = submitScript[s++] ?? "accept";
              const id = `${isRig ? "rig" : "gen"}-${s}`;
              if (next === "accept" || next === "finishNow" || next === "finishEmpty") {
                acceptedCount++;
                if (isRig) rigAccepted++;
                if (next === "accept") return accepted(id);
                if (isRig) rigFate = next === "finishNow" ? "rigged" : "lost";
                return finishedAtOnce(id, next === "finishNow" ? [isRig ? RIGGED : MODEL] : []);
              }
              if (next === "unreadable") {
                unreadable++;
                if (isRig) rigFate = "lost";
                return { status: 200, raw: "<html>", contentType: "text/html" };
              }
              if ((next === "refused" || next === "noModel") && isRig) rigFate = "lost";
              if (next === "noModel") return { status: 400, body: { message: "Model not found." } };
              if (next === "busy" && isRig) rigFate = "lost";
              return next === "busy" ? { status: 503, body: {} } : { status: 400, body: { message: "bad" } };
            };
            a.answer(fake);
            b.answer(fake);
            const r = runner();
            const reached: Cost[] = [];
            const params = rigSwitch === "absent" ? {} : { rig_skeleton: rigSwitch === "on" };
            let answer: MediaAnswer = await r.plan("tripo", knight(params), DEFAULT, options);
            for (let turn = 0; turn < 24 && (answer.state === "send" || answer.state === "running"); turn++) {
              const ticket = stored((answer as { ticket: MediaTicket }).ticket);
              if (answer.state === "running") {
                answer = await r.poll(ticket, live());
                continue;
              }
              try {
                answer = await r.send(ticket, { ...live(), final: notAccepted >= triesBeforeFinal });
              } catch (error) {
                reached.push(...costsOf(error));
                if (error instanceof NoAnswer) {
                  notAccepted++;
                  answer = await r.recover(ticket, live());
                } else if (!(error instanceof SendNotAccepted)) throw error;
                else notAccepted++;
              }
            }
            if (answer.state === "done") reached.push(...answer.costs, ...answer.passedOverCosts);
            else if (answer.state === "failed") reached.push(...answer.costs);
            else reached.push(...r.abandon(stored((answer as { ticket: MediaTicket }).ticket)).costs);

            const billingEntries = reached.filter((c) => (c.state === "known" && c.source === "billing") || (c.state === "pending" && typeof c.lookup.predictionId === "string")).length;
            expect(billingEntries).toBe(acceptedCount);
            expect(reached.filter((c) => c.state === "missing")).toHaveLength(unreadable);
            if (rigSwitch !== "on") expect(rigSubmits).toBe(0);
            // Only the generation fails a run; a run that reached the rig ends done or still going.
            if (answer.state === "failed") expect(rigSubmits).toBe(0);
            if (answer.state === "done") {
              if (rigSwitch === "on" && rigFate === "rigged") {
                expect(answer.outputs).toEqual([{ kind: "url", url: RIGGED }]);
                expect(answer.notice).toBeUndefined();
              } else if (rigSwitch === "on") {
                expect(rigFate).toBe("lost");
                expect(answer.outputs).toEqual([{ kind: "url", url: MODEL }]);
                expect(answer.notice).toBe("rig_failed");
                // The passed-over rig's prediction, when one was accepted, is reported apart from the delivered run.
                expect(answer.passedOverCosts.filter((c) => c.state !== "missing")).toHaveLength(rigAccepted);
              } else {
                expect(answer.outputs).toEqual([{ kind: "url", url: MODEL }]);
                expect(answer.notice).toBeUndefined();
              }
              if (answer.notice === undefined) expect(answer.passedOverCosts).toEqual([]);
            }
          },
        ),
        { numRuns: 60 },
      );
    });
  });
});

describe("a run's billed answers on OpenRouter's synchronous image API reach the caller once, however it ends (critical path)", () => {
  /** What OpenRouter (on fake a) answers a call: each billed answer names a generation `gen-n` or, read off, none. */
  const OR_CALLS = ["statedCost", "unstatedCost", "noOutput", "unreadableNamed", "unreadableAnonymous", "cutNamed", "overLimitNamed", "balance", "keySpent", "noModel", "busy", "moderation"] as const;
  /** What its `GET /generation` answers. */
  const OR_GENERATIONS = ["settled", "unsettled", "busy"] as const;
  /** What WaveSpeed (on fake b), the upstream after it, answers a submit. */
  const WS_SUBMITS = ["finishNow", "busy", "refused"] as const;
  const MAX_MEDIA_BYTES = 2_000;
  const image = { prompt: "a fox", params: {} };

  /**
   * OpenRouter's image API first (WaveSpeed dearer, so it stays first whatever the fee), WaveSpeed after it.
   * @param fees - The top-up fee each upstream's credits carry.
   * @returns The raw configuration.
   */
  function syncConfig(fees: Fees): ProviderConfigInput {
    return {
      upstreams: withFees({
        openrouter: { kind: "openrouter", base_url: `${a.url}/api/v1`, key_env: "OPENROUTER_API_KEY" },
        ws: { kind: "wavespeed", base_url: b.url, key_env: "WS_KEY" },
      }, fees),
      media: {
        models: {
          image: {
            upstreams: [
              { upstream: "openrouter", weight: 1, model_id: "google/gemini-3-pro-image", api: "image", prompt_field: "prompt", pricing: { ...pricing, base_price: 100_000 } },
              { upstream: "ws", weight: 2, model_id: "ws/image", prompt_field: "prompt", pricing: { ...pricing, base_price: 1_000_000 } },
            ],
          },
        },
      },
    };
  }

  it("property: whatever the call, its generation lookups and the next upstream answer", async () => {
    const scripts = fc.record({
      calls: fc.array(fc.constantFrom(...OR_CALLS), { maxLength: 5 }),
      generations: fc.array(fc.constantFrom(...OR_GENERATIONS), { maxLength: 3 }),
      wsSubmits: fc.array(fc.constantFrom(...WS_SUBMITS), { maxLength: 4 }),
      // The turn at which the caller's deadline has passed or the caller stopped, if any.
      endAt: fc.option(fc.nat(6), { nil: undefined }),
      endBy: fc.constantFrom("deadline", "abort"),
      fees: fc.record({ openrouter: feeArb, ws: feeArb }),
      onAccount: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(scripts, async (s) => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        const at = { calls: 0, generations: 0, ws: 0 };
        // Every billed answer: an id whose number n gives its billed dollars, 2 ** -n, exact and told apart; or none.
        let n = 0;
        const billedAs: string[] = [];
        let anonymous = 0;
        let settleAll = false;
        const usdOf = (id: string): number => 2 ** -Number(id.replace(/^\D+/, ""));
        const bill = (prefix: string): string => {
          const id = `${prefix}${++n}`;
          billedAs.push(id);
          return id;
        };
        a.answer(({ method, path, query }): Reply | undefined => {
          if (path === "/api/v1/generation") {
            const id = new URLSearchParams(query).get("id") ?? "";
            const next = settleAll ? "settled" : s.generations[at.generations++] ?? "settled";
            if (next === "busy") return { status: 503, body: { error: { code: 503, message: "busy" } } };
            return { status: 200, body: { data: { id, total_cost: next === "settled" ? usdOf(id) : null } } };
          }
          if (method !== "POST" || path !== "/api/v1/images") return undefined;
          const next = s.calls[at.calls++] ?? "statedCost";
          const url = { url: "https://storage.example/i.png", media_type: "image/png" };
          if (next === "statedCost" || next === "unstatedCost" || next === "noOutput") {
            const id = bill("gen-");
            const usage = next === "unstatedCost" ? {} : { usage: { cost: usdOf(id) } };
            return { status: 200, headers: { "x-generation-id": id }, body: { created: 1, data: [next === "noOutput" ? {} : url], ...usage } };
          }
          if (next === "unreadableNamed") return { status: 200, raw: "<html>", contentType: "text/html", headers: { "x-generation-id": bill("gen-") } };
          if (next === "cutNamed") return { status: 200, raw: "{\"data\":[{\"url\":\"https://st", contentType: "application/json", headers: { "x-generation-id": bill("gen-") }, cut: true };
          if (next === "overLimitNamed") return { status: 200, headers: { "x-generation-id": bill("gen-") }, body: { data: [{ b64_json: Buffer.alloc(MAX_MEDIA_BYTES * 2, 7).toString("base64") }] } };
          if (next === "unreadableAnonymous") {
            anonymous++;
            return { status: 200, raw: "<html>", contentType: "text/html" };
          }
          if (next === "balance") return { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } };
          if (next === "keySpent") return { status: 403, body: { error: { code: 403, message: "Key limit", metadata: { limit_source: "openrouter_key_limit" } } } };
          if (next === "noModel") return { status: 404, body: { error: { code: 404, message: "No endpoints found" } } };
          if (next === "busy") return { status: 503, body: { error: { code: 503, message: "No provider" } } };
          return { status: 403, body: { error: { code: 403, message: "flagged", metadata: { reasons: ["violence"] } } } };
        });
        b.answer(({ method, path, body }): Reply | undefined => {
          if (path === "/billings/search") {
            const ids = (body as { prediction_uuids?: string[] }).prediction_uuids ?? [];
            return billing(ids.map((id) => ({ type: "deduct" as const, price: usdOf(id) })));
          }
          if (method !== "POST") return undefined;
          const next = s.wsSubmits[at.ws++] ?? "finishNow";
          if (next === "finishNow") return finishedAtOnce(bill("w"), ["https://out.example/w.png"]);
          return next === "busy" ? { status: 503, body: {} } : { status: 400, body: { message: "bad" } };
        });
        const keys: Record<string, string> = { OPENROUTER_API_KEY: "or-key", WS_KEY: "ws-key" };
        const p = createProvider({ config: syncConfig(s.fees), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
        const r = createMediaRunner(p, { mediaLimits: { maxMediaBytes: MAX_MEDIA_BYTES }, pollIntervalMs: 0 });
        const held = s.onAccount ? { keys: accountKeys({ openrouter: "acct-or" }) } : {};
        const reached: Cost[] = [];
        let answer: MediaAnswer = await r.plan("image", image, DEFAULT, { ...options, ...held });
        let givenUp = false;
        for (let turn = 0; turn < 12 && (answer.state === "send" || answer.state === "running"); turn++) {
          const ticket = stored((answer as { ticket: MediaTicket }).ticket);
          const ended = turn === s.endAt;
          const bounds = { ...(!ended ? live() : s.endBy === "deadline" ? { deadlineAt: Date.now() - 1 } : { deadlineAt: Date.now() + 60_000, signal: AbortSignal.abort() }), ...held };
          try {
            answer = answer.state === "running" ? await r.poll(ticket, bounds) : await r.send(ticket, bounds);
          } catch (error) {
            reached.push(...costsOf(error));
            if (error instanceof DeadlinePassed || error instanceof Aborted || error instanceof AccountKeyFailure) {
              reached.push(...r.abandon(ticket).costs);
              givenUp = true;
              break;
            }
            if (error instanceof NoAnswer) answer = await r.recover(ticket, { ...live(), ...held });
            else if (!(error instanceof SendNotAccepted)) throw error;
          }
          if (ended) break;
        }
        if (!givenUp) {
          if (answer.state === "done" || answer.state === "failed") reached.push(...answer.costs);
          else reached.push(...r.abandon(stored((answer as { ticket: MediaTicket }).ticket)).costs);
        }
        const identified: string[] = [];
        let missing = 0;
        const pending: Extract<Cost, { state: "pending" }>[] = [];
        for (const cost of reached) {
          if (s.onAccount) expect(cost.payer).toBe("account");
          if (cost.state === "missing") {
            missing++;
            continue;
          }
          if (cost.state === "pending") {
            const id = String(cost.lookup.predictionId ?? cost.lookup.generationId);
            expect(cost.lookup.upstream).toBe(id.startsWith("gen-") ? "openrouter" : "ws");
            identified.push(id);
            pending.push(cost);
            continue;
          }
          const raw = rawCharged(cost, s.fees);
          const id = billedAs.find((x) => usdOf(x) === raw);
          expect(id, `a known cost of ${String(raw)} belongs to a billed answer`).toBeDefined();
          expect(cost.upstream).toBe(id!.startsWith("gen-") ? "openrouter" : "ws");
          identified.push(id!);
        }
        expect(identified.sort()).toEqual([...billedAs].sort());
        expect(missing).toBe(anonymous);
        // A lookup left pending is rated the same way, once, when OpenRouter or WaveSpeed answers it.
        settleAll = true;
        for (const cost of pending) {
          const found = await p.cost.lookup(cost.lookup, { lastAttempt: true, ...held });
          expect(rawCharged(found, s.fees)).toBe(usdOf(String(cost.lookup.predictionId ?? cost.lookup.generationId)));
        }
      }),
      { numRuns: 60 },
    );
  });
});
