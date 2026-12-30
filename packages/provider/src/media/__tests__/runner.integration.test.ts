// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { MediaBinding, ProviderConfigInput } from "../../config/schema.js";
import { DeadlinePassed, NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "../../errors.js";
import { Aborted, NoAnswer } from "../../http/errors.js";
import { estimateCost } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import type { Route } from "../../routing/route.js";
import { createMediaRunner, ticketState, type MediaAnswer, type MediaClone, type MediaRunner, type MediaTicket, type PlanOptions } from "../runner.js";
import { wavespeedAdapter } from "../wavespeed/adapter.js";
import { accepted, billedIds, billing, driven, fakeUpstream, finishedAtOnce, result, submits, type FakeUpstream, type Reply } from "./fake-upstream.js";
import { accountKeys } from "../../__tests__/keys-harness.js";

const pricing = { kind: "formula", base_price: 0, formula: "", discount_rate: 100 };
const DEFAULT: Route = { mode: "default" };

/**
 * The video model of these cases, bound to both fake upstreams.
 * @returns Its bindings.
 */
function seedance(): MediaBinding[] {
  const binding = (upstream: string, weight: number): MediaBinding => ({
    upstream,
    weight,
    model_id: "bytedance/seedance",
    prompt_field: "prompt",
    params: { duration: { field: "duration" }, aspect_ratio: { field: "aspect_ratio", values: { "16:9": "landscape" } } },
    pricing,
  });
  return [binding("ws_a", 1), binding("ws_b", 2)];
}

/** A voice clone model: the clone, then speech in the cloned voice. */
const voiceClone: MediaBinding[] = [
  {
    upstream: "ws_a",
    weight: 1,
    model_id: "minimax/voice-clone",
    params: { audio: { field: "audio" } },
    reused_by: "audio",
    extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after" }],
    pricing,
  },
];

/** Mureka's song model: each source it carries is uploaded or cloned first, and the song reads their ids. */
const mureka: MediaBinding[] = [
  {
    upstream: "ws_a",
    weight: 1,
    model_id: "mureka-ai/mureka-v9.5/generate-song",
    prompt_field: "prompt",
    params: { lyrics: { field: "lyrics" }, song: { field: "reference_id" }, melody: { field: "melody_id" }, vocal: { field: "vocal_id" } },
    extra_steps: [
      { kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song" },
      { kind: "upload_melody", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "melody" },
      { kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before", for_param: "vocal" },
    ],
    pricing,
  },
];

let a: FakeUpstream;
let b: FakeUpstream;

beforeEach(async () => {
  a = await fakeUpstream();
  b = await fakeUpstream();
});

afterEach(async () => {
  await Promise.all([a.close(), b.close()]);
});

/**
 * The configuration of these cases: two WaveSpeed-kind upstreams on the fakes, and an OpenRouter-kind one that binds
 * the model WaveSpeed does not.
 * @returns The raw configuration.
 */
function config(): ProviderConfigInput {
  return {
    upstreams: {
      ws_a: { kind: "wavespeed", base_url: a.url, key_env: "WS_A_KEY", concurrency: 1 },
      ws_b: { kind: "wavespeed", base_url: b.url, key_env: "WS_B_KEY" },
      or_c: { kind: "openrouter", base_url: b.url, key_env: "OR_C_KEY" },
    },
    media: {
      models: {
        seedance: { upstreams: seedance() },
        "off-wavespeed": { upstreams: [{ upstream: "or_c", weight: 1, model_id: "vendor/x", api: "video", prompt_field: "prompt", params: { duration: { field: "duration" } }, pricing }] },
        // ws_a takes only 5 s runs now; a run it took before the provider layer may have been 10 s.
        "seedance-limited": { upstreams: seedance().map((b) => (b.upstream === "ws_a" ? { ...b, params: { ...b.params, duration: { field: "duration", supported: [5] } } } : b)) },
        "voice-clone": { upstreams: voiceClone },
        "voice-clone-both": { upstreams: [voiceClone[0]!, { ...voiceClone[0]!, upstream: "ws_b", weight: 2 }] },
        // As shipped: the speech step reads the prompt, the clone step sends none.
        "voice-clone-text": { upstreams: [{ ...voiceClone[0]!, prompt_field: "text" }] },
        // ws_a clones for $1.60 and ws_b for $1.52; each speaks for $0.01.
        "voice-clone-priced": {
          upstreams: (["ws_a", "ws_b"] as const).map((upstream, i): MediaBinding => ({
            ...voiceClone[0]!,
            upstream,
            weight: i + 1,
            extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after", pricing: { ...pricing, base_price: 10_000 } }],
            pricing: { ...pricing, base_price: upstream === "ws_a" ? 1_600_000 : 1_520_000 },
          })),
        },
        mureka: { upstreams: mureka },
        // ws_a clones a vocal for $7.50 and sings for $0.225; ws_b for $5.00 and $0.15.
        "mureka-priced": {
          upstreams: (["ws_a", "ws_b"] as const).map((upstream, i): MediaBinding => ({
            ...mureka[0]!,
            upstream,
            weight: i + 1,
            extra_steps: [{ kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before", for_param: "vocal", pricing: { ...pricing, base_price: upstream === "ws_a" ? 7_500_000 : 5_000_000 } }],
            pricing: { ...pricing, base_price: upstream === "ws_a" ? 225_000 : 150_000 },
          })),
        },
        // ws_a bills $0.10 per second of the source clip, ws_b $0.30 a call.
        lipsync: {
          upstreams: [
            {
              upstream: "ws_a",
              weight: 1,
              model_id: "sync/lipsync",
              params: { video: { field: "video" } },
              pricing: { kind: "formula", base_price: 100_000, formula: '{"total_price": get_duration(video) * base_price}', discount_rate: 100 },
            },
            { upstream: "ws_b", weight: 2, model_id: "sync/lipsync", params: { video: { field: "video" } }, pricing: { ...pricing, base_price: 300_000 } },
          ],
        },
        // ws_a bills $0.10 per million pixels of the source's frame, ws_b $0.30 a call.
        enlarge: {
          upstreams: [
            {
              upstream: "ws_a",
              weight: 1,
              model_id: "sync/enlarge",
              params: { video: { field: "clip" } },
              pricing: { kind: "formula", base_price: 100_000, formula: '{"total_price": get_pixels(video, 4000000) / 1000000 * base_price}', discount_rate: 100 },
            },
            { upstream: "ws_b", weight: 2, model_id: "sync/enlarge", params: { video: { field: "clip" } }, pricing: { ...pricing, base_price: 300_000 } },
          ],
        },
        "seedance-priced": {
          upstreams: seedance().map((b) => ({ ...b, pricing: { ...pricing, base_price: b.upstream === "ws_a" ? 200_000 : 100_000 } })),
        },
      },
    },
  };
}

/**
 * A runner over the fakes.
 * @param keys - The environment the runner reads keys from.
 * @returns The runner.
 */
function runner(keys: Record<string, string> = { WS_A_KEY: "key-a", WS_B_KEY: "key-b" }): MediaRunner {
  const provider = createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 2, cleanText: (t) => t });
  return createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
}

/**
 * What the caller's database gives back: the ticket through JSON.
 * @param ticket - The ticket as provider answered it.
 * @returns The ticket as the caller reads it back.
 */
const stored = (ticket: MediaTicket): MediaTicket => JSON.parse(JSON.stringify(ticket)) as MediaTicket;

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

const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options = (clones: MediaClone[] = []): PlanOptions => ({
  idempotencyKey: "task-1",
  sourceKeys: { "https://cdn.example/a.mp3": "sha-a" },
  clones,
  durations: {},
});
const video = { prompt: "a fox in snow", params: { duration: 5, aspect_ratio: "16:9" } };

describe("ticketState", () => {
  it("reads a stored ticket's phase, and the step a send ticket sends next", async () => {
    a.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    expect(ticketState(stored(planned.ticket))).toEqual({ phase: "send", step: "generate" });
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expect(ticketState(stored(running.ticket))).toEqual({ phase: "running" });
  });

  it("refuses what is not a ticket provider wrote", () => {
    expect(() => ticketState({ version: 1 })).toThrow(/Not a ticket provider wrote/);
    expect(() => ticketState({ version: 1, phase: "send", steps: [] })).toThrow(/Not a ticket provider wrote/);
  });
});

describe("plan", () => {
  it("sends nothing and answers a send ticket for the model's own call", async () => {
    const answer = expectState(await runner().plan("seedance", video, DEFAULT, options()), "send");
    expect(answer.step.kind).toBe("generate");
    expect(a.seen).toHaveLength(0);
    expect(b.seen).toHaveLength(0);
  });

  it("places the run on the lowest weight that is configured", async () => {
    const r = runner({ WS_B_KEY: "key-b" });
    a.answer(() => accepted("p1"));
    b.answer(() => accepted("p1"));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    await r.send(stored(planned.ticket), live());
    expect(submits(a.seen)).toHaveLength(0);
    expect(submits(b.seen)).toHaveLength(1);
  });

  it("answers failed with NoUpstreamAvailable naming each missing key when nothing is configured", async () => {
    const answer = expectState(await runner({}).plan("seedance", video, DEFAULT, options()), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((answer.reason as NoUpstreamAvailable).reasons).toEqual([
      { upstream: "ws_a", kind: "missing_key", envVar: "WS_A_KEY" },
      { upstream: "ws_b", kind: "missing_key", envVar: "WS_B_KEY" },
    ]);
    expect(answer.costs).toEqual([]);
  });

  it("places the run on the cheapest configured upstream in cheapest mode", async () => {
    const r = runner();
    b.answer(() => accepted("p1"));
    const planned = expectState(await r.plan("seedance-priced", video, { mode: "cheapest" }, options()), "send");
    await r.send(stored(planned.ticket), live());
    expect(submits(a.seen)).toHaveLength(0);
    expect(submits(b.seen)).toHaveLength(1);
  });

  // inner#2504: the frame's size decides where a run billed by the pixels goes; one not known counts as the largest.
  it.each([[{ video: [2_000_000] }, "ws_a"], [{ video: [3_500_000] }, "ws_b"], [undefined, "ws_b"]] as const)("plans a run billed by its frame of %j pixels on %s", async (pixels, upstream) => {
    const r = runner();
    a.answer(() => accepted("p1"));
    b.answer(() => accepted("p1"));
    const planned = expectState(await r.plan("enlarge", { prompt: "", params: { video: "https://cdn.example/v.mp4" } }, DEFAULT, { ...options(), ...(pixels && { pixels: { video: [...pixels.video] } }) }), "send");
    await r.send(stored(planned.ticket), live());
    expect([submits(a.seen).length, submits(b.seen).length]).toEqual(upstream === "ws_a" ? [1, 0] : [0, 1]);
  });

  it("prices a clip-length formula with the clip lengths the caller passes in cheapest mode", async () => {
    const r = runner();
    a.answer(() => accepted("p1"));
    b.answer(() => accepted("p1"));
    const clip = { prompt: "", params: { video: "https://cdn.example/v.mp4" } };
    const planned = expectState(await r.plan("lipsync", clip, { mode: "cheapest" }, { ...options(), durations: { video: [10] } }), "send");
    await r.send(stored(planned.ticket), live());
    expect(submits(a.seen)).toHaveLength(0);
    expect(submits(b.seen)).toHaveLength(1);
  });

  it("refuses a route naming an upstream the model is not bound to as not offered (inner#2312)", async () => {
    const failed = expectState(await runner().plan("voice-clone", video, { mode: "upstream", upstream: "ws_b" }, options()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "ws_b", kind: "not_offered" }]);
  });
});

describe("send", () => {
  it("submits our params under the binding's field names with the upstream's key, and answers running", async () => {
    a.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "running");
    expect(answer.askAgainAt).toBeGreaterThan(Date.now() - 1_000);
    const [submit] = submits(a.seen);
    expect(submit?.path).toBe("/bytedance/seedance");
    expect(submit?.body).toEqual({ prompt: "a fox in snow", duration: 5, aspect_ratio: "landscape" });
    expect(submit?.authorization).toBe("Bearer key-a");
  });

  it("answers done at once when the submit already carries the outputs, with the billed cost", async () => {
    a.answer(({ method, path }) => {
      if (method === "POST" && path === "/billings/search") return billing([{ type: "deduct", price: 0.2 }]);
      return finishedAtOnce("p1", ["https://out.example/v.mp4"]);
    });
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "done");
    expect(answer.outputs).toEqual([{ kind: "url", url: "https://out.example/v.mp4" }]);
    expect(answer.costs).toEqual([{ state: "known", usd: 0.2, source: "billing", upstream: "ws_a" }]);
    expect(answer.servedBy).toBe("ws_a");
  });

  it.each([
    ["a 503", (): Promise<void> => Promise.resolve(a.answer(() => ({ status: 503, body: {} })))],
    ["a 429", (): Promise<void> => Promise.resolve(a.answer(() => ({ status: 429, body: {} })))],
    ["a refused connection", (): Promise<void> => a.close()],
  ])("moves to the next upstream after %s before any step was accepted, without sending there yet", async (_name, fail) => {
    await fail();
    b.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
    expect(b.seen).toHaveLength(0);
    await r.send(stored(moved.ticket), live());
    expect(submits(b.seen)).toHaveLength(1);
  });

  // Measured 2026-10-26: WaveSpeed answers an unknown model id with this 400.
  const MODEL_NOT_FOUND = { status: 400, body: { code: 400, message: "Model not found." } };

  it("moves to the next upstream when this one says it has no such model, without sending there yet", async () => {
    a.answer(() => MODEL_NOT_FOUND);
    b.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
    expect(b.seen).toHaveLength(0);
  });

  it("moves on for a model-not-found answer longer than a log snippet", async () => {
    const trace = Array.from({ length: 12 }, (_, i) => `upstream trace line ${i} for request ws-req-0000000000`);
    a.answer(() => ({ status: 400, body: { ...MODEL_NOT_FOUND.body, data: { trace } } }));
    b.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(JSON.stringify({ ...MODEL_NOT_FOUND.body, data: { trace } }).length).toBeGreaterThan(500);
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
  });

  it("answers failed with NoUpstreamAvailable naming model_not_found when no upstream has the model", async () => {
    a.answer(() => MODEL_NOT_FOUND);
    const r = runner({ WS_A_KEY: "key-a" });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((failed.reason as NoUpstreamAvailable).reasons).toContainEqual({ upstream: "ws_a", kind: "failed", failure: "model_not_found", said: JSON.stringify(MODEL_NOT_FOUND.body) });
  });

  it("names the status of an earlier upstream's failure among the reasons", async () => {
    a.answer(() => ({ status: 503, body: {} }));
    b.answer(() => MODEL_NOT_FOUND);
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    const failed = expectState(await r.send(stored(moved.ticket), live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([
      { upstream: "ws_a", kind: "failed", failure: "http_status", status: 503, said: "{}" },
      { upstream: "ws_b", kind: "failed", failure: "model_not_found", said: JSON.stringify(MODEL_NOT_FOUND.body) },
    ]);
  });

  it("names the status of a refused submit on UpstreamRequestRejected", async () => {
    a.answer(() => ({ status: 422, body: { code: 422, message: "Invalid duration" } }));
    const r = runner({ WS_A_KEY: "key-a" });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect((failed.reason as UpstreamRequestRejected).status).toBe(422);
    expect(failed.reason.cause).toBeDefined();
  });

  it.each<[string, Record<string, unknown>, string | undefined]>([
    ["the message of WaveSpeed's answer", { body: { code: 400, message: "audio duration must be at most 60 seconds", data: null } }, "audio duration must be at most 60 seconds"],
    ["the answer as it stands when it holds no message", { raw: "upstream refused", contentType: "text/plain" }, "upstream refused"],
    ["none for an empty answer", { raw: "", contentType: "text/plain" }, undefined],
  ])("hands over the upstream's own words about a refused submit: %s", async (_name, reply, words) => {
    a.answer(() => ({ status: 400, ...reply }));
    const r = runner({ WS_A_KEY: "key-a" });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const reason = expectState(await r.send(stored(planned.ticket), live()), "failed").reason as UpstreamRequestRejected;
    expect(reason).toBeInstanceOf(UpstreamRequestRejected);
    expect(reason.upstreamError).toBe(words);
    // The message still names the request, for the log.
    expect(reason.message).toContain("answered 400");
  });

  // The answer WaveSpeed gives an account without credits, recorded from a real run (2026-11-14).
  it("moves on when WaveSpeed says in words that the account is out of credits", async () => {
    a.answer(() => ({ status: 400, body: { code: 400, message: "Insufficient credits. Please top up your account to continue (https://wavespeed.ai/top-up)." } }));
    b.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(moved.warnings.map((w) => w.code)).toContain("upstream_switched");
  });

  it("fails a task the upstream ended for our account's balance as no upstream available, never as the model's failure", async () => {
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p1") : { status: 200, body: { code: 200, data: { id: "p1", status: "failed", code: 1407, error: "insufficient credits" } } };
    });
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([expect.objectContaining({ upstream: "ws_a", kind: "failed", failure: "insufficient_balance" })]);
    expect(failed.costs).toHaveLength(1);
    expect(submits(b.seen)).toHaveLength(0);
  });

  it("keeps a parameter 400 as a refusal of the request, not a missing model", async () => {
    a.answer(() => ({ status: 400, body: { code: 400, message: 'Invalid request body: field "prompt" is required; please provide a value' } }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect(b.seen).toHaveLength(0);
  });

  it.each([500, 502, 503, 504])("answers failed on a %i when there is no next upstream, naming it, nothing billed", async (status) => {
    a.answer(() => ({ status, body: {} }));
    const r = runner({ WS_A_KEY: "key-a" });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    // ws_b, skipped for its missing key when the run was planned, is named before it.
    expect((answer.reason as NoUpstreamAvailable).reasons.at(-1)).toMatchObject({ upstream: "ws_a", kind: "failed", status });
    expect(answer.costs).toEqual([]);
    expect(submits(a.seen)).toHaveLength(1);
  });

  it("answers failed on a 503 in upstream mode, never trying another upstream", async () => {
    a.answer(() => ({ status: 503, body: {} }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, { mode: "upstream", upstream: "ws_a" }, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect(b.seen).toHaveLength(0);
  });

  it("answers failed when the last upstream cannot be connected to", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const r = runner({ WS_A_KEY: "key-a" });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    await a.close();
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect(answer.costs).toEqual([]);
    a = await fakeUpstream();
  });

  it("answers failed with UpstreamRequestRejected on a 400, never trying another upstream", async () => {
    a.answer(() => ({ status: 400, body: { message: "duration must be 5 or 10" } }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect(b.seen).toHaveLength(0);
  });

  it("answers failed with one missing cost when the connection drops after the request arrived, sending it nowhere else", async () => {
    a.answer(() => "reset");
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(NoAnswer);
    expect(answer.costs).toEqual([expect.objectContaining({ state: "missing" })]);
    expect(submits(a.seen)).toHaveLength(1);
    expect(b.seen).toHaveLength(0);
  });

  it("sends nothing once the deadline has passed", async () => {
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    await expect(r.send(stored(planned.ticket), { deadlineAt: Date.now() - 1 })).rejects.toBeInstanceOf(DeadlinePassed);
    expect(a.seen).toHaveLength(0);
  });

  it("refuses a ticket that is not waiting to be sent", async () => {
    a.answer(() => accepted("p1"));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    await expect(r.send(stored(running.ticket), live())).rejects.toThrow();
    expect(submits(a.seen)).toHaveLength(1);
  });
});

describe("poll", () => {
  /**
   * Plan and send the video run on ws_a.
   * @param r - The runner.
   * @returns The running ticket.
   */
  async function sent(r: MediaRunner): Promise<MediaTicket> {
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    return stored(expectState(await r.send(stored(planned.ticket), live()), "running").ticket);
  }

  it("answers running while the prediction is still going, asking once", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : result("p1", "processing")));
    const answer = expectState(await r.poll(await sent(r), live()), "running");
    expect(answer.askAgainAt).toBeGreaterThan(Date.now() - 1_000);
    expect([answer.clones, answer.retiredClones, answer.warnings]).toEqual([[], [], []]);
    expect(a.seen.filter((s) => s.method === "GET").map((s) => s.path)).toEqual(["/predictions/p1/result"]);
  });

  it("answers done with the outputs and the billed cost, deducts less refunds", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.2 }, { type: "refund", price: 0.05 }]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"]);
    });
    const answer = expectState(await r.poll(await sent(r), live()), "done");
    expect(answer.outputs).toEqual([{ kind: "url", url: "https://out.example/v.mp4" }]);
    expect(answer.costs).toHaveLength(1);
    expect(answer.costs[0]).toMatchObject({ state: "known", source: "billing" });
    expect((answer.costs[0] as { usd: number }).usd).toBeCloseTo(0.15, 12);
    expect(answer.servedBy).toBe("ws_a");
    expect(billedIds(a.seen)).toEqual(["p1"]);
    expect(submits(a.seen)).toHaveLength(1);
  });

  it("answers a pending cost when billing has no line yet", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"]);
    });
    const answer = expectState(await r.poll(await sent(r), live()), "done");
    expect(answer.costs).toHaveLength(1);
    expect(answer.costs[0]).toMatchObject({ state: "pending", lookup: { upstream: "ws_a" } });
  });

  it("reads WaveSpeed's content moderation code as a content refusal, after acceptance and at submit (inner#2417)", async () => {
    const r = runner();
    const flagged = (code: number): Reply => ({ status: 200, body: { code: 200, data: { id: "p1", status: "failed", code, error: "flagged" } } });
    for (const [code, reason] of [[1200, "content_blocked"], [5000, undefined]] as const) {
      a.answer(({ method, path }) => (path === "/billings/search" ? billing([]) : method === "POST" ? accepted("p1") : flagged(code)));
      expect((expectState(await r.poll(await sent(r), live()), "failed").reason as UpstreamTaskFailed).reason).toBe(reason);
      a.answer(() => ({ status: 400, body: { code, message: "flagged" } }));
      const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
      expect((expectState(await r.send(stored(planned.ticket), live()), "failed").reason as UpstreamRequestRejected).reason).toBe(reason);
    }
  });

  it("answers failed with UpstreamTaskFailed carrying the upstream's words", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p1") : result("p1", "failed", [], "content policy");
    });
    const answer = expectState(await r.poll(await sent(r), live()), "failed");
    expect(answer.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((answer.reason as UpstreamTaskFailed).upstreamError).toBe("content policy");
  });

  it("asks nothing after the deadline unless it is the final ask", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.2 }]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"]);
    });
    const ticket = await sent(r);
    const before = a.seen.length;
    await expect(r.poll(ticket, { deadlineAt: Date.now() - 1 })).rejects.toBeInstanceOf(DeadlinePassed);
    expect(a.seen).toHaveLength(before);
    const answer = expectState(await r.poll(ticket, { deadlineAt: Date.now() - 1, finalAsk: true }), "done");
    expect(answer.costs[0]).toMatchObject({ state: "known", usd: 0.2 });
  });
});

describe("a run of several steps", () => {
  const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };

  it("hands each next step back as a send ticket; poll itself never sends", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      if (method === "POST" && path === "/minimax/voice-clone") return accepted("p-voice");
      if (method === "POST" && path === "/minimax/speech-2.8-hd") return accepted("p-speak");
      if (path === "/predictions/p-voice/result") return result("p-voice", "completed", []);
      return result("p-speak", "completed", ["https://out.example/s.mp3"]);
    });
    const versions: number[] = [];
    const keep = (answer: MediaAnswer): MediaAnswer => {
      if ("ticket" in answer) versions.push(answer.ticket.version);
      return answer;
    };

    const planned = expectState(keep(await r.plan("voice-clone", speech, DEFAULT, options())), "send");
    expect(planned.step.kind).toBe("voice");
    const cloning = expectState(keep(await r.send(stored(planned.ticket), live())), "running");
    const clone = submits(a.seen)[0]?.body as Record<string, unknown>;
    expect(clone.audio).toBe("https://cdn.example/a.mp3");
    expect(String(clone.custom_voice_id)).toMatch(/^Breatic/);

    const next = expectState(keep(await r.poll(stored(cloning.ticket), live())), "send");
    expect(next.step.kind).toBe("speak");
    expect(submits(a.seen)).toHaveLength(1);
    expect(next.clones).toEqual([{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: clone.custom_voice_id }]);

    const speaking = expectState(keep(await r.send(stored(next.ticket), live())), "running");
    expect(submits(a.seen)[1]?.body).toEqual({ text: "hello there", voice_id: clone.custom_voice_id });

    const done = expectState(await r.poll(stored(speaking.ticket), live()), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: "https://out.example/s.mp3" }]);
    expect(billedIds(a.seen).sort()).toEqual(["p-speak", "p-voice"]);
    expect(done.costs).toHaveLength(2);
    expect(versions).toEqual([...versions].sort((x, y) => x - y));
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("uses this upstream's cached clone and skips the clone step", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p-speak") : result("p-speak", "processing")));
    const cached: MediaClone[] = [
      { upstream: "ws_b", kind: "voice", sourceKey: "sha-a", upstreamId: "voice-on-b" },
      { upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "voice-on-a" },
    ];
    const planned = expectState(await r.plan("voice-clone", speech, DEFAULT, options(cached)), "send");
    expect(planned.step.kind).toBe("speak");
    await r.send(stored(planned.ticket), live());
    expect(submits(a.seen).map((s) => s.body)).toEqual([{ text: "hello there", voice_id: "voice-on-a" }]);
  });

  it("answers the cached clone the upstream says is gone as retired when the run fails", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p-speak") : result("p-speak", "failed", [], "Voice ID does not exist");
    });
    const cached: MediaClone[] = [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "voice-on-a" }];
    const planned = expectState(await r.plan("voice-clone", speech, DEFAULT, options(cached)), "send");
    const speaking = expectState(await r.send(stored(planned.ticket), live()), "running");
    const failed = expectState(await r.poll(stored(speaking.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect(failed.retiredClones).toEqual(cached);
  });
});

describe("WaveSpeed answers at the edges of their shapes", () => {
  it("clones a voice under our id for the task, Breatic and the task key's letters and digits, sending no prompt", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p-voice") : result("p-voice", "processing")));
    const planned = expectState(await r.plan("voice-clone-text", { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } }, DEFAULT, { ...options(), idempotencyKey: "task-1_x.Y" }), "send");
    await r.send(stored(planned.ticket), live());
    expect(submits(a.seen)[0]?.body).toEqual({ audio: "https://cdn.example/a.mp3", custom_voice_id: "Breatictask1xY" });
  });

  it("answers failed with one missing cost when a submit answers 2xx without the data it reads", async () => {
    const r = runner();
    a.answer(() => ({ status: 200, body: { code: 200 } }));
    b.answer(() => accepted("p-b"));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(answer.reason).toBeInstanceOf(NoAnswer);
    expect(answer.costs).toEqual([expect.objectContaining({ state: "missing" })]);
    expect(submits(b.seen)).toHaveLength(0);
  });

  it("answers failed when a submit names an empty prediction id and no outputs", async () => {
    const r = runner();
    a.answer(() => ({ status: 200, body: { code: 200, data: { id: "", status: "created", outputs: [] } } }));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    expect(expectState(await r.send(stored(planned.ticket), live()), "failed").reason).toBeInstanceOf(NoAnswer);
  });

  it("moves a ticket off an upstream the configuration no longer binds the model to, before sending it there (inner#2312)", async () => {
    const planned = expectState(await runner().plan("seedance", video, DEFAULT, options()), "send");
    expect(planned.ticket.upstream).toBe("ws_a");
    const raw = config();
    raw.media.models.seedance = { upstreams: seedance().filter((b) => b.upstream !== "ws_a") };
    const later = createMediaRunner(createProvider({ config: raw, keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t }), { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
    const moved = expectState(await later.send(stored(planned.ticket), live()), "send");
    expect(moved.ticket.upstream).not.toBe("ws_a");
    expect(a.seen).toHaveLength(0);
  });

  it("answers failed with a submit error of no known kind as it is, its cost missing, moving to no other upstream", async () => {
    const thrown = new TypeError("the adapter broke");
    const submit = vi.spyOn(wavespeedAdapter, "submit").mockRejectedValue(thrown);
    try {
      const planned = expectState(await runner().plan("seedance", video, DEFAULT, options()), "send");
      const answer = expectState(await runner().send(stored(planned.ticket), live()), "failed");
      expect(answer.reason).toBe(thrown);
      expect(answer.costs).toEqual([expect.objectContaining({ state: "missing" })]);
      expect(submit).toHaveBeenCalledTimes(1);
    } finally {
      submit.mockRestore();
    }
  });

  it("keeps a prediction submitted with null outputs running", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? { status: 200, body: { code: 200, data: { id: "p1", status: "created", outputs: null } } } : result("p1", "processing")));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    expectState(await r.send(stored(planned.ticket), live()), "running");
  });

  it("keeps a prediction running while its result answer is not an object", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : { status: 200, raw: "null", contentType: "application/json" }));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expectState(await r.poll(stored(running.ticket), live()), "running");
  });

  it("fails a prediction answered failed without an error with no words of the upstream's", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p1") : { status: 200, body: { code: 200, data: { id: "p1", status: "failed" } } };
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBeUndefined();
    expect(failed.reason.message).toBe("ws_a failed the task");
  });

  it("fails a prediction answered completed without outputs", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p1") : { status: 200, body: { code: 200, data: { id: "p1", status: "completed" } } };
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expectState(await r.poll(stored(running.ticket), live()), "failed");
  });

  it("stays on the upstream when a refusal other than a 400 says the model is not found", async () => {
    const r = runner();
    a.answer(() => ({ status: 404, body: { code: 404, message: "Model not found." } }));
    b.answer(() => accepted("p-b"));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(submits(b.seen)).toHaveLength(0);
  });
});

describe("recover", () => {
  it("answers the same send ticket with a duplicate-cost warning for an upstream that cannot be asked, sending nothing", async () => {
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const answer = expectState(await r.recover(stored(planned.ticket), live()), "send");
    expect(answer.step.kind).toBe("generate");
    expect(answer.warnings.map((w) => w.code)).toContain("potential_duplicate_cost");
    expect(a.seen).toHaveLength(0);
  });
});

describe("cheapest mode with a live clone", () => {
  it("plans on the upstream that already holds the run's clone, which charges only the speech", async () => {
    const r = runner();
    const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };
    const fresh = expectState(await r.plan("voice-clone-priced", speech, { mode: "cheapest" }, options()), "send");
    expect((fresh.ticket as unknown as { upstream: string }).upstream).toBe("ws_b");
    const held = expectState(await r.plan("voice-clone-priced", speech, { mode: "cheapest" }, {
      ...options(),
      sourceKeys: { "https://cdn.example/a.mp3": "sha-a" },
      clones: [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "BreaticOld" }],
    }), "send");
    expect((held.ticket as unknown as { upstream: string }).upstream).toBe("ws_a");
  });

  const provider = (): ReturnType<typeof createProvider> => createProvider({ config: config(), keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
  const estimated = async (model: string, input: { prompt: string; params: Record<string, unknown> }, planOptions: PlanOptions): Promise<unknown> => {
    const p = provider();
    const prepared = { ...input, durations: planOptions.durations, placeholders: [], durationsMissing: [], known: { sourceKeys: planOptions.sourceKeys, clones: planOptions.clones } };
    return estimateCost(p.pricingRules(model), p.availability(model), prepared, { mode: "cheapest" });
  };

  it("estimates the upstream and price the plan sends to", async () => {
    const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };
    const held = options([{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "BreaticOld" }]);
    const planned = expectState(await runner().plan("voice-clone-priced", speech, { mode: "cheapest" }, held), "send");
    expect((planned.ticket as unknown as { upstream: string }).upstream).toBe("ws_a");
    expect(await estimated("voice-clone-priced", speech, held)).toEqual({ usd: 0.01, bound: "exact", upstream: "ws_a" });
  });

  it("plans a song on the upstream holding its vocal clone, and estimates it there", async () => {
    const song = { prompt: "pop", params: { lyrics: "la la", vocal: "https://cdn.example/vocal.mp3" } };
    const keys = { idempotencyKey: "task-1", sourceKeys: { "https://cdn.example/vocal.mp3": "sha-vocal" }, durations: {} };
    const fresh = expectState(await runner().plan("mureka-priced", song, { mode: "cheapest" }, { ...keys, clones: [] }), "send");
    expect((fresh.ticket as unknown as { upstream: string }).upstream).toBe("ws_b");
    const held = { ...keys, clones: [{ upstream: "ws_a", kind: "vocal" as const, sourceKey: "sha-vocal", upstreamId: "163346152292353" }] };
    const planned = expectState(await runner().plan("mureka-priced", song, { mode: "cheapest" }, held), "send");
    expect((planned.ticket as unknown as { upstream: string }).upstream).toBe("ws_a");
    expect(await estimated("mureka-priced", song, held)).toEqual({ usd: 0.225, bound: "exact", upstream: "ws_a" });
  });

  const holderSets = [[], ["ws_a"], ["ws_b"], ["ws_a", "ws_b"]];
  it.each(["mureka-priced", "voice-clone-priced"].flatMap((model) => holderSets.map((holders) => ({ model, holders }))))(
    "estimates the upstream the plan sends $model to when $holders hold the clone",
    async ({ model, holders }) => {
      const vocal = model === "mureka-priced";
      const planOptions: PlanOptions = {
        idempotencyKey: "task-1",
        sourceKeys: { "https://cdn.example/vocal.mp3": "sha-vocal", "https://cdn.example/a.mp3": "sha-a" },
        clones: holders.map((upstream) => ({ upstream, kind: vocal ? "vocal" : "voice", sourceKey: vocal ? "sha-vocal" : "sha-a", upstreamId: `id-${upstream}` })),
        durations: {},
      };
      const input = vocal
        ? { prompt: "pop", params: { lyrics: "la la", vocal: "https://cdn.example/vocal.mp3" } }
        : { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };
      const planned = expectState(await runner().plan(model, input, { mode: "cheapest" }, planOptions), "send");
      const estimate = (await estimated(model, input, planOptions)) as { upstream: string };
      expect(estimate.upstream).toBe((planned.ticket as unknown as { upstream: string }).upstream);
    },
  );
});

describe("ticketFromLegacy", () => {
  it("continues a submitted step by its stored prediction id without submitting again", async () => {
    const r = runner();
    a.answer(() => result("p-old", "processing"));
    const legacy = {
      steps: [{ position: 0, kind: "generate" as const, endpoint: "bytedance/seedance", status: "submitted" as const, predictionId: "p-old", output: {}, inlineCostUsd: 0 }],
    };
    const answer = expectState(await r.ticketFromLegacy("seedance", video, DEFAULT, options(), legacy), "running");
    await r.poll(stored(answer.ticket), live());
    expect(a.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /predictions/p-old/result"]);
  });

  it("keeps a run WaveSpeed took on that WaveSpeed binding though its input checks would refuse the run now", async () => {
    const r = runner();
    a.answer(() => result("p-old", "processing"));
    const legacy = {
      steps: [{ position: 0, kind: "generate" as const, endpoint: "bytedance/seedance", status: "submitted" as const, predictionId: "p-old", output: {}, inlineCostUsd: 0 }],
    };
    const answer = expectState(await r.ticketFromLegacy("seedance-limited", { ...video, params: { ...video.params, duration: 10 } }, DEFAULT, options(), legacy), "running");
    await r.poll(stored(answer.ticket), live());
    expect(a.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /predictions/p-old/result"]);
    expect(b.seen).toHaveLength(0);
  });

  it("fails a legacy run whose WaveSpeed key is gone, naming the key, without asking anyone", async () => {
    const r = runner({ WS_B_KEY: "key-b" });
    const answer = expectState(await r.ticketFromLegacy("seedance", video, DEFAULT, options(), { providerTaskId: "p-old" }), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((answer.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "ws_a", kind: "missing_key", envVar: "WS_A_KEY" }]);
    expect(answer.costs).toEqual([]);
    expect([...a.seen, ...b.seen]).toHaveLength(0);
  });

  it("fails a legacy run of a model with no WaveSpeed binding with a typed reason", async () => {
    const r = runner({ WS_A_KEY: "key-a", WS_B_KEY: "key-b", OR_C_KEY: "key-c" });
    const answer = expectState(await r.ticketFromLegacy("off-wavespeed", video, DEFAULT, options(), { providerTaskId: "p-old" }), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect(answer.costs).toEqual([]);
    expect(b.seen).toHaveLength(0);
  });

  it("keeps a stored prediction on WaveSpeed's binding, not the first upstream in the order", async () => {
    const r = runner();
    a.answer(() => result("p-old", "processing"));
    const answer = expectState(await r.ticketFromLegacy("seedance-limited", { ...video, params: { ...video.params, duration: 10 } }, DEFAULT, options(), { providerTaskId: "p-old" }), "running");
    await r.poll(stored(answer.ticket), live());
    expect(a.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /predictions/p-old/result"]);
  });

  it("plans a step still pending from the run's input and what the done steps answered", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      return method === "POST" ? accepted("p-speak") : result("p-speak", "completed", ["https://out.example/s.mp3"]);
    });
    const legacy = {
      steps: [
        { position: 0, kind: "voice" as const, endpoint: "minimax/voice-clone", status: "done" as const, predictionId: "p-voice", output: { voiceId: "BreaticOld", prediction: "p-voice" }, inlineCostUsd: 0 },
        { position: 1, kind: "speak" as const, endpoint: "minimax/speech-2.8-hd", status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 },
      ],
    };
    const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };
    const next = expectState(await r.ticketFromLegacy("voice-clone", speech, DEFAULT, options(), legacy), "send");
    expect(next.step.kind).toBe("speak");
    const speaking = expectState(await r.send(stored(next.ticket), live()), "running");
    expect(submits(a.seen).map((s) => s.body)).toEqual([{ text: "hello there", voice_id: "BreaticOld" }]);
    const done = expectState(await r.poll(stored(speaking.ticket), live()), "done");
    expect(billedIds(a.seen).sort()).toEqual(["p-speak", "p-voice"]);
    expect(done.costs).toHaveLength(2);
  });
});

describe("poll — answers that are not the task's ending", () => {
  /**
   * Plan and send the video run on ws_a, then make every result question answer as given.
   * @param r - The runner.
   * @param reply - The answer to each result question.
   * @returns The running ticket.
   */
  async function sentThen(r: MediaRunner, reply: () => ReturnType<typeof result> | "reset"): Promise<MediaTicket> {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : reply()));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    return stored(expectState(await r.send(stored(planned.ticket), live()), "running").ticket);
  }

  it.each([408, 500, 502, 503, 429])("answers running when the question got a %i", async (status) => {
    const r = runner();
    const ticket = await sentThen(r, () => ({ status, body: {} }));
    expectState(await r.poll(ticket, live()), "running");
    expect(b.seen).toHaveLength(0);
  });

  it.each([
    ["no data, only a code and a message", { code: 500, message: "internal" }],
    ["data that is null", { code: 200, data: null }],
    ["a status that is not a string", { code: 200, data: { status: 5 } }],
    ["no status", { code: 200, data: { outputs: [] } }],
  ])("answers running, as the poll before provider did, when a 200 answer carries %s", async (_name, body) => {
    const r = runner();
    const ticket = await sentThen(r, () => ({ status: 200, body }));
    expectState(await r.poll(ticket, live()), "running");
  });

  it("answers running when the question got no answer", async () => {
    const r = runner();
    const ticket = await sentThen(r, () => "reset");
    expectState(await r.poll(ticket, live()), "running");
  });

  it.each([401, 403, 404])("throws on a %i, the upstream's own refusal of the question", async (status) => {
    const r = runner();
    const ticket = await sentThen(r, () => ({ status, body: { message: "no" } }));
    await expect(r.poll(ticket, live())).rejects.toThrow();
  });

  it("throws on a 200 answer that is not JSON", async () => {
    const r = runner();
    const ticket = await sentThen(r, () => ({ status: 200, body: undefined }));
    await expect(r.poll(ticket, live())).rejects.toThrow();
  });
});

describe("the outputs of a finished run", () => {
  it("keeps every output, in the order the upstream gave them", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/1.png", "https://out.example/2.png"]);
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const done = expectState(await r.poll(stored(running.ticket), live()), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: "https://out.example/1.png" }, { kind: "url", url: "https://out.example/2.png" }]);
  });

  it.each([
    ["a url with a comma", "https://out.example/a,b.png", { kind: "url", url: "https://out.example/a,b.png" }],
    ["a data URI without a type, as text", "data:,hi", { kind: "bytes", bytes: new Uint8Array([104, 105]), contentType: "text/plain" }],
    // Each %XX is one byte, not UTF-8; a stray "%" stays as it is.
    ["a percent-encoded data URI, byte for byte", "data:image/jpeg,%FF%D8%FF%E0A%", { kind: "bytes", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 65, 37]), contentType: "image/jpeg" }],
  ])("delivers %s", async (_label, url, output) => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", [url]);
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expect(expectState(await r.poll(stored(running.ticket), live()), "done").outputs).toEqual([output]);
  });

  it("answers failed when the last step finished with no output", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.1 }]);
      return method === "POST" ? accepted("p1") : result("p1", "completed", []);
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expectState(await r.poll(stored(running.ticket), live()), "failed");
  });

});

describe("WaveSpeed billing", () => {
  /**
   * Run the video model to its end with the billing search answering as given.
   * @param answer - The billing answer.
   * @returns The done answer.
   */
  async function billedWith(answer: ReturnType<typeof billing> | { status: number; body: unknown }): Promise<Extract<MediaAnswer, { state: "done" }>> {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return answer;
      return method === "POST" ? accepted("p1") : result("p1", "completed", ["https://out.example/v.mp4"]);
    });
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    return expectState(await r.poll(stored(running.ticket), live()), "done");
  }

  it("adds up every line when one prediction was billed more than once", async () => {
    const done = await billedWith(billing([{ type: "deduct", price: 0.01 }, { type: "deduct", price: 0.02 }]));
    expect((done.costs[0] as { usd: number }).usd).toBeCloseTo(0.03, 12);
  });

  it("leaves out lines that are neither a deduction nor a refund", async () => {
    const done = await billedWith({
      status: 200,
      body: { code: 200, data: { items: [{ billing_type: "deduct", order: { price: 0.0026 } }, { billing_type: "adjust", order: { price: 5 } }] } },
    });
    expect((done.costs[0] as { usd: number }).usd).toBeCloseTo(0.0026, 12);
  });

  it("warns about a deducting line without a price and counts the rest", async () => {
    const done = await billedWith({
      status: 200,
      body: { code: 200, data: { items: [{ billing_type: "deduct", order: { price: 0.01 } }, { billing_type: "deduct", order: {} }] } },
    });
    expect((done.costs[0] as { usd: number }).usd).toBeCloseTo(0.01, 12);
    expect(done.warnings.map((w) => w.code)).toContain("billing_line_without_price");
  });

  it("answers missing with a warning when the lookup is refused", async () => {
    const done = await billedWith({ status: 500, body: {} });
    expect(done.costs[0]).toEqual({ state: "missing", reason: "billing_query_rejected", upstream: "ws_a" });
    expect(done.warnings.map((w) => w.code)).toContain("billing_query_rejected");
  });

  it("does not read the shape it used to assume, and makes the cost missing at once", async () => {
    const done = await billedWith({ status: 200, body: { data: [{ price: 9.99 }] } });
    expect(done.costs[0]).toEqual({ state: "missing", reason: "billing_query_unreadable", upstream: "ws_a" });
    expect(done.warnings.map((w) => w.code)).toContain("billing_query_unreadable");
  });
});

describe("Mureka's steps", () => {
  const song = { prompt: "pop", params: { lyrics: "la la", song: "https://cdn.example/song.mp3", vocal: "https://cdn.example/vocal.mp3" } };
  const keys = { idempotencyKey: "task-1", sourceKeys: { "https://cdn.example/vocal.mp3": "sha-vocal" } };

  it("uploads the reference, clones the vocal, then sends the song with their ids", async () => {
    const r = runner();
    a.answer(({ method, path, body }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.01 }]);
      if (method === "POST" && path === "/mureka-ai/create-upload-id") return accepted("p-up");
      if (method === "POST" && path === "/mureka-ai/vocal-clone") return accepted("p-voc");
      if (method === "POST") return accepted("p-song");
      if (path === "/predictions/p-up/result") return result("p-up", "completed", [{ id: "u1", purpose: "reference", reference_id: "ref-1" }]);
      if (path === "/predictions/p-voc/result") return result("p-voc", "completed", [{ id: "v1", vocal_id: "voc-1" }]);
      void body;
      return result("p-song", "completed", ["https://out.example/song.mp3"]);
    });
    let answer: MediaAnswer = await r.plan("mureka", song, DEFAULT, { ...keys, clones: [], durations: {} });
    const kinds: string[] = [];
    while (answer.state === "send" || answer.state === "running") {
      if (answer.state === "send") kinds.push(answer.step.kind);
      answer = answer.state === "send" ? await r.send(stored(answer.ticket), live()) : await r.poll(stored(answer.ticket), live());
      if (answer.clones.length > 0) expect(answer.clones).toEqual([{ upstream: "ws_a", kind: "vocal", sourceKey: "sha-vocal", upstreamId: "voc-1" }]);
    }
    expect(kinds).toEqual(["upload_reference", "vocal", "generate"]);
    const bodies = submits(a.seen).map((s) => s.body);
    expect(bodies[0]).toEqual({ audio: "https://cdn.example/song.mp3", purpose: "reference" });
    expect(bodies[1]).toEqual({ audio: "https://cdn.example/vocal.mp3" });
    expect(bodies[2]).toEqual({ prompt: "pop", lyrics: "la la", reference_id: "ref-1", vocal_id: "voc-1" });
    expect(expectState(answer, "done").costs).toHaveLength(3);
  });

  it("hands back only the vocal as a clone, and uploads the reference again whatever the cache holds", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.01 }]);
      if (method === "POST" && path === "/mureka-ai/create-upload-id") return accepted("p-up");
      if (method === "POST" && path === "/mureka-ai/vocal-clone") return accepted("p-voc");
      if (method === "POST") return accepted("p-song");
      if (path === "/predictions/p-up/result") return result("p-up", "completed", [{ id: "u1", purpose: "reference", reference_id: "ref-1" }]);
      if (path === "/predictions/p-voc/result") return result("p-voc", "completed", [{ id: "v1", vocal_id: "voc-1" }]);
      return result("p-song", "completed", ["https://out.example/song.mp3"]);
    });
    const sourceKeys = { ...keys.sourceKeys, "https://cdn.example/song.mp3": "sha-song" };
    const uploaded = [{ upstream: "ws_a", kind: "upload_reference", sourceKey: "sha-song", upstreamId: "ref-old" }] as unknown as MediaClone[];
    let answer: MediaAnswer = await r.plan("mureka", song, DEFAULT, { ...keys, sourceKeys, clones: uploaded, durations: {} });
    expect(expectState(answer, "send").step.kind).toBe("upload_reference");
    const clones: MediaClone[] = [];
    while (answer.state === "send" || answer.state === "running") {
      answer = answer.state === "send" ? await r.send(stored(answer.ticket), live()) : await r.poll(stored(answer.ticket), live());
      clones.push(...answer.clones);
    }
    expect(clones).toEqual([{ upstream: "ws_a", kind: "vocal", sourceKey: "sha-vocal", upstreamId: "voc-1" }]);
  });

  it("goes straight to the song when the run carries no source", async () => {
    const answer = expectState(await runner().plan("mureka", { prompt: "pop", params: { lyrics: "la la" } }, DEFAULT, { ...keys, clones: [], durations: {} }), "send");
    expect(answer.step.kind).toBe("generate");
  });

  it("clones the vocal when this upstream holds only a voice clone of the same recording", async () => {
    const voice: MediaClone[] = [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-vocal", upstreamId: "BreaticVoice" }];
    const planned = expectState(await runner().plan("mureka", { prompt: "a song", params: { vocal: "https://cdn.example/vocal.mp3" } }, DEFAULT, { ...keys, clones: voice, durations: {} }), "send");
    expect(planned.step.kind).toBe("vocal");
  });

  it("uses a cached vocal and keeps it through Mureka's general refusal", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST"
        ? accepted("p-song")
        : result("p-song", "failed", [], "The provider rejected the request. Please check your inputs and try again.");
    });
    const cached: MediaClone[] = [{ upstream: "ws_a", kind: "vocal", sourceKey: "sha-vocal", upstreamId: "163346152292353" }];
    const planned = expectState(await r.plan("mureka", { prompt: "a song", params: { vocal: "https://cdn.example/vocal.mp3" } }, DEFAULT, { ...keys, clones: cached, durations: {} }), "send");
    expect(planned.step.kind).toBe("generate");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    expect(submits(a.seen)[0]?.body).toMatchObject({ vocal_id: "163346152292353" });
    const failed = expectState(await r.poll(stored(running.ticket), live()), "failed");
    expect(failed.retiredClones).toEqual([]);
  });
});

describe("ticketFromLegacy — the rows a run before the provider layer stored", () => {
  it.each([["no task id and no steps", {}], ["an empty step list", { steps: [] }]])("plans the run afresh from %s", async (_label, legacy) => {
    const answer = expectState(await runner().ticketFromLegacy("seedance", video, DEFAULT, options(), legacy), "send");
    expect(answer.step.kind).toBe("generate");
  });

  it("runs the stored rows in their positions' order, each step reading the source of its own param", async () => {
    const r = runner();
    a.answer(({ method, path, body }) => {
      if (path === "/billings/search") return billing([]);
      if (method === "POST" && path === "/mureka-ai/create-upload-id") return accepted(`p-${(body as { purpose: string }).purpose}`);
      if (method === "POST" && path === "/mureka-ai/vocal-clone") return accepted("p-voc");
      if (method === "POST") return accepted("p-song");
      if (path === "/predictions/p-reference/result") return result("p-reference", "completed", [{ reference_id: "ref-1" }]);
      if (path === "/predictions/p-melody/result") return result("p-melody", "completed", [{ melody_id: "mel-1" }]);
      if (path === "/predictions/p-voc/result") return result("p-voc", "completed", [{ vocal_id: "voc-1" }]);
      return result("p-song", "processing");
    });
    const row = (position: number, kind: "upload_reference" | "upload_melody" | "vocal" | "generate", endpoint: string) => ({ position, kind, endpoint, status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 });
    const legacy = {
      steps: [
        row(0, "upload_reference", "mureka-ai/create-upload-id"),
        row(3, "generate", "mureka-ai/mureka-v9.5/generate-song"),
        row(2, "vocal", "mureka-ai/vocal-clone"),
        row(1, "upload_melody", "mureka-ai/create-upload-id"),
      ],
    };
    const input = { prompt: "pop", params: { song: "https://cdn.example/song.mp3", melody: "https://cdn.example/melody.mp3", vocal: "https://cdn.example/vocal.mp3" } };
    const answer = await r.ticketFromLegacy("mureka", input, DEFAULT, options(), legacy);
    const { kinds } = await driven(r, answer, { bounds: live, stopAfter: "generate" });
    expect(kinds).toEqual(["upload_reference", "upload_melody", "vocal", "generate"]);
    expect(submits(a.seen).map((s) => s.body)).toEqual([
      { audio: "https://cdn.example/song.mp3", purpose: "reference" },
      { audio: "https://cdn.example/melody.mp3", purpose: "melody" },
      { audio: "https://cdn.example/vocal.mp3" },
      { prompt: "pop", reference_id: "ref-1", melody_id: "mel-1", vocal_id: "voc-1" },
    ]);
  });

  it("finishes a run resumed by its stored provider task id with the outputs", async () => {
    const r = runner();
    a.answer(({ path }) => (path === "/billings/search" ? billing([{ type: "deduct", price: 0.1 }]) : result("p-old", "completed", ["https://out.example/old.mp4"])));
    const running = expectState(await r.ticketFromLegacy("seedance", video, DEFAULT, options(), { providerTaskId: "p-old" }), "running");
    const done = expectState(await r.poll(stored(running.ticket), live()), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: "https://out.example/old.mp4" }]);
  });
});

describe("poll at the deadline", () => {
  it("calls a result question the deadline cuts DeadlinePassed", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : "hang"));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    await expect(r.poll(stored(running.ticket), { deadlineAt: Date.now() + 300 })).rejects.toBeInstanceOf(DeadlinePassed);
  });

  it("throws the caller's stop of a final ask as it is", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : "hang"));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const error = await r.poll(stored(running.ticket), { deadlineAt: Date.now() - 1, finalAsk: true, signal: stop.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Aborted);
  });
});

describe("a switch to the next upstream", () => {
  it("hands back a newer ticket version", async () => {
    const r = runner();
    a.answer(() => ({ status: 503, body: {} }));
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const moved = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(moved.ticket.version).toBeGreaterThan(planned.ticket.version);
  });

  it("is not taken once a step finished at once without an id, which fixed the upstream", async () => {
    const r = runner();
    a.answer(({ path }) => (path === "/minimax/voice-clone" ? { status: 200, body: { code: 200, data: { status: "completed", outputs: ["https://out.example/preview.mp3"] } } } : { status: 503, body: {} }));
    b.answer(() => accepted("p-b"));
    const planned = expectState(await r.plan("voice-clone-both", { prompt: "hi", params: { audio: "https://cdn.example/a.mp3" } }, DEFAULT, options()), "send");
    const speak = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(speak.step.kind).toBe("speak");
    expect(expectState(await r.send(stored(speak.ticket), live()), "failed").reason).toBeInstanceOf(NoUpstreamAvailable);
    expect(submits(b.seen)).toHaveLength(0);
  });
});

describe("which clones a failure retires", () => {
  it("retires only the clone of the gone kind and id on the upstream that said so", async () => {
    const r = runner();
    a.answer(({ method, path }) => {
      if (path === "/billings/search") return billing([]);
      return method === "POST" ? accepted("p-speak") : result("p-speak", "failed", [], "Voice ID does not exist");
    });
    const cached: MediaClone[] = [
      { upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" },
      { upstream: "ws_b", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" },
      { upstream: "ws_a", kind: "vocal", sourceKey: "sha-a", upstreamId: "v-1" },
    ];
    const planned = expectState(await r.plan("voice-clone", { prompt: "hi", params: { audio: "https://cdn.example/a.mp3" } }, DEFAULT, options(cached)), "send");
    const speaking = expectState(await r.send(stored(planned.ticket), live()), "running");
    const failed = expectState(await r.poll(stored(speaking.ticket), live()), "failed");
    expect(failed.retiredClones).toEqual([cached[0]]);
  });

  it("retires nothing when the run failed other than by the upstream's task", async () => {
    const r = runner();
    a.answer(() => ({ status: 400, body: { code: 400, message: "duration must be 5 or 10" } }));
    const cached: MediaClone[] = [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "v-1" }];
    const planned = expectState(await r.plan("voice-clone", { prompt: "hi", params: { audio: "https://cdn.example/a.mp3" } }, DEFAULT, options(cached)), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect(failed.retiredClones).toEqual([]);
  });
});

describe("cheapest mode and the sources' lengths", () => {
  it("ranks an upstream that bills by a source's length at its price when the length is known", async () => {
    const planned = expectState(await runner().plan("lipsync", { prompt: "", params: { video: "https://cdn.example/v.mp4" } }, { mode: "cheapest" }, { ...options(), durations: { video: [2] } }), "send");
    expect((planned.ticket as unknown as { upstream: string }).upstream).toBe("ws_a");
  });

  it("ranks an upstream that bills by a source the run does not carry at its price", async () => {
    const planned = expectState(await runner().plan("lipsync", { prompt: "", params: { video: null } }, { mode: "cheapest" }, options()), "send");
    expect((planned.ticket as unknown as { upstream: string }).upstream).toBe("ws_a");
  });
});

describe("ticketFromLegacy — what earlier pickups left", () => {
  const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };

  it("continues a 3D task by its stored provider task id", async () => {
    const r = runner();
    a.answer(() => result("p-3d", "processing"));
    const answer = expectState(await r.ticketFromLegacy("seedance", video, DEFAULT, options(), { providerTaskId: "p-3d" }), "running");
    await r.poll(stored(answer.ticket), live());
    expect(a.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /predictions/p-3d/result"]);
  });

  it("answers failed with the upstream's own words for a step that already failed", async () => {
    const legacy = {
      steps: [{ position: 0, kind: "generate" as const, endpoint: "bytedance/seedance", status: "failed" as const, predictionId: "p1", output: { error: "content policy" }, inlineCostUsd: 0 }],
    };
    const failed = expectState(await runner().ticketFromLegacy("seedance", video, DEFAULT, options(), legacy), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe("content policy");
  });

  it("continues a submitted clone step by its own prediction even with a cached clone", async () => {
    const r = runner();
    a.answer(() => result("p-voice", "processing"));
    const legacy = {
      steps: [
        { position: 0, kind: "voice" as const, endpoint: "minimax/voice-clone", status: "submitted" as const, predictionId: "p-voice", output: {}, inlineCostUsd: 0 },
        { position: 1, kind: "speak" as const, endpoint: "minimax/speech-2.8-hd", status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 },
      ],
    };
    const cached: MediaClone[] = [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "voice-on-a" }];
    const answer = expectState(await r.ticketFromLegacy("voice-clone", speech, DEFAULT, options(cached), legacy), "running");
    await r.poll(stored(answer.ticket), live());
    expect(a.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /predictions/p-voice/result"]);
  });

  it("uses a cached clone for a clone step that had not been sent, as a fresh plan does", async () => {
    const r = runner();
    a.answer(({ method }) => (method === "POST" ? accepted("p-speak") : result("p-speak", "processing")));
    const legacy = {
      steps: [
        { position: 0, kind: "voice" as const, endpoint: "minimax/voice-clone", status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 },
        { position: 1, kind: "speak" as const, endpoint: "minimax/speech-2.8-hd", status: "pending" as const, predictionId: null, output: {}, inlineCostUsd: 0 },
      ],
    };
    const cached: MediaClone[] = [{ upstream: "ws_a", kind: "voice", sourceKey: "sha-a", upstreamId: "voice-on-a" }];
    const answer = expectState(await r.ticketFromLegacy("voice-clone", speech, DEFAULT, options(cached), legacy), "send");
    expect(answer.step.kind).toBe("speak");
    await r.send(stored(answer.ticket), live());
    expect(submits(a.seen).map((s) => s.body)).toEqual([{ text: "hello there", voice_id: "voice-on-a" }]);
  });

  it.each([
    ["a list of urls", { urls: ["https://out.example/1.png", "https://out.example/2.png"], prediction: "p1" }, ["https://out.example/1.png", "https://out.example/2.png"]],
    ["one url, as steps stored it before lists", { url: "https://out.example/1.png", prediction: "p1" }, ["https://out.example/1.png"]],
  ])("answers done from a finished generate step that stored %s", async (_name, output, urls) => {
    const r = runner();
    a.answer(({ path }) => (path === "/billings/search" ? billing([{ type: "deduct", price: 0.1 }]) : undefined));
    const legacy = {
      steps: [{ position: 0, kind: "generate" as const, endpoint: "bytedance/seedance", status: "done" as const, predictionId: "p1", output, inlineCostUsd: 0 }],
    };
    let answer = await r.ticketFromLegacy("seedance", video, DEFAULT, options(), legacy);
    if (answer.state === "running") answer = await r.poll(stored(answer.ticket), live());
    expect(expectState(answer, "done").outputs).toEqual(urls.map((url) => ({ kind: "url", url })));
  });
});


describe("cost.lookup on WaveSpeed (critical path)", () => {
  const lookup = { upstream: "ws_a", predictionId: "p1" };
  const provider = (): ReturnType<typeof createProvider> =>
    createProvider({ config: config(), keyOf: (name) => ({ WS_A_KEY: "key-a" })[name], llmMaxRetries: 0, cleanText: (t) => t });

  it("reads the prediction's billing lines", async () => {
    a.answer(({ path }) => (path === "/billings/search" ? billing([{ type: "deduct", price: 0.1 }]) : undefined));
    expect(await provider().cost.lookup(lookup, { lastAttempt: false })).toEqual({ state: "known", usd: 0.1, source: "billing", upstream: "ws_a" });
    expect(billedIds(a.seen)).toEqual(["p1"]);
    expect(a.seen[0]?.authorization).toBe("Bearer key-a");
  });

  it("stays pending while billing has no line, and is missing on the last attempt", async () => {
    a.answer(({ path }) => (path === "/billings/search" ? billing([]) : undefined));
    expect(await provider().cost.lookup(lookup, { lastAttempt: false })).toEqual({ state: "pending", lookup });
    expect((await provider().cost.lookup(lookup, { lastAttempt: true })).state).toBe("missing");
  });

  // The transport already sent the query three times; a lookup that still failed is not asked again later.
  it.each([
    ["the connection resets", "reset" as const, "billing_query_failed"],
    ["billing answers 404", { status: 404, body: {} }, "billing_query_rejected"],
    ["billing answers a body that is not JSON", { status: 200, raw: "<html>", contentType: "text/html" }, "billing_query_failed"],
    ["billing answers JSON that is not a billing search", { status: 200, body: { data: [{ price: 9.99 }] } }, "billing_query_unreadable"],
  ] as const)("is missing on a non-last attempt when %s", async (_label, reply, reason) => {
    a.answer(({ path }) => (path === "/billings/search" ? reply : undefined));
    expect(await provider().cost.lookup(lookup, { lastAttempt: false })).toEqual({ state: "missing", reason, upstream: "ws_a" });
  });
});

describe("a run never leaves the upstream that accepted one of its steps (critical path)", () => {
  const speech = { prompt: "hello there", params: { audio: "https://cdn.example/a.mp3" } };
  const answers = { accept: null, "503": { status: 503, body: {} }, "429": { status: 429, body: {} }, missing: { status: 400, body: { code: 400, message: "Model not found." } } } as const;

  it("property: whatever the submits answer, in every mode", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...(Object.keys(answers) as (keyof typeof answers)[])), { maxLength: 8 }),
        fc.constantFrom<Route>({ mode: "default" }, { mode: "cheapest" }, { mode: "upstream", upstream: "ws_b" }),
        async (script, route) => {
          let n = 0;
          const fake = ({ method, path }: { method: string; path: string }): ReturnType<typeof accepted> => {
            if (path === "/billings/search") return billing([]);
            if (method !== "POST") return result(path.split("/")[2] ?? "", "completed", ["https://out.example/s.mp3"]);
            const next = script[n++] ?? "accept";
            return answers[next] ?? accepted(`p-${n}`);
          };
          a.answer(fake);
          b.answer(fake);
          const r = runner();
          let answer: MediaAnswer = await r.plan("voice-clone-both", speech, route, options());
          let stuckTo: string | undefined;
          for (let turn = 0; turn < 40 && (answer.state === "send" || answer.state === "running"); turn++) {
            const { ticket } = answer as unknown as { ticket: MediaTicket & { upstream: string; accepted?: boolean } };
            if (stuckTo !== undefined) expect(ticket.upstream).toBe(stuckTo);
            if (ticket.accepted === true) stuckTo = ticket.upstream;
            answer = answer.state === "send" ? await r.send(stored(ticket), live()) : await r.poll(stored(ticket), live());
          }
          if (stuckTo !== undefined && "ticket" in answer) expect((answer.ticket as unknown as { upstream: string }).upstream).toBe(stuckTo);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("send — what the upstream answers back", () => {
  it("answers failed when a submit that finished at once carries no output url", async () => {
    a.answer(({ path }) => (path === "/billings/search" ? billing([]) : finishedAtOnce("p1", [{ not: "a url" }])));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    expectState(await r.send(stored(planned.ticket), live()), "failed");
  });

  it("keeps a 400 whose body is not JSON as a refusal of the request", async () => {
    a.answer(() => ({ status: 400, raw: "<html>bad</html>", contentType: "text/html" }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
  });
});

describe("the per-upstream concurrency cap", () => {
  it("holds a second submit to a capped upstream until the first one has its answer", async () => {
    const body = JSON.stringify({ code: 200, data: { id: "p1", status: "created", outputs: [] } });
    a.answer(() => ({ status: 200, raw: body, contentType: "application/json", hold: true }));
    const r = runner();
    const first = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const second = expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: "task-2" }), "send");
    const sending = [r.send(stored(first.ticket), live()), r.send(stored(second.ticket), live())];
    await new Promise((done) => setTimeout(done, 200));
    expect(submits(a.seen)).toHaveLength(1);
    a.release();
    await new Promise((done) => setTimeout(done, 200));
    a.release();
    await Promise.all(sending);
    expect(submits(a.seen)).toHaveLength(2);
  });

  it("keeps counting the requests still in flight when one of several returns, so the cap holds", async () => {
    const held = JSON.stringify({ code: 200, data: { id: "p-held", status: "created", outputs: [] } });
    let n = 0;
    a.answer(() => (++n === 2 || n > 3 ? accepted(`p${n}`) : { status: 200, raw: held, contentType: "application/json", hold: true }));
    const raw = config();
    raw.upstreams["ws_a"]!.concurrency = 2;
    const r = createMediaRunner(createProvider({ config: raw, keyOf: (name) => ({ WS_A_KEY: "key-a", WS_B_KEY: "key-b" })[name], llmMaxRetries: 2, cleanText: (t) => t }), { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
    const plan = async (key: string): Promise<MediaTicket> => expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: key }), "send").ticket;
    const [first, second, third, fourth] = await Promise.all([plan("task-1"), plan("task-2"), plan("task-3"), plan("task-4")]);
    const sending = [r.send(stored(first), live())];
    await new Promise((done) => setTimeout(done, 100));
    // The second takes the other slot and returns at once, leaving the first in flight.
    expectState(await r.send(stored(second), live()), "running");
    sending.push(r.send(stored(third), live()));
    await new Promise((done) => setTimeout(done, 100));
    sending.push(r.send(stored(fourth), live()));
    await new Promise((done) => setTimeout(done, 200));
    expect(submits(a.seen)).toHaveLength(3);
    a.release();
    await Promise.all(sending);
    expect(submits(a.seen)).toHaveLength(4);
  });

  it("counts a payer's own key in slots of its own, so a call held on ours does not hold it (inner#1953)", async () => {
    const held = JSON.stringify({ code: 200, data: { id: "p1", status: "created", outputs: [] } });
    let n = 0;
    a.answer(({ path }) => (path === "/billings/search" ? billing([]) : ++n === 1 ? { status: 200, raw: held, contentType: "application/json", hold: true } : accepted(`p${n}`)));
    const r = runner();
    const keys = accountKeys({ ws_a: "acct-ws" });
    const ours = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const theirs = expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: "task-2", keys }), "send");
    const holding = r.send(stored(ours.ticket), live());
    await new Promise((done) => setTimeout(done, 100));
    expectState(await r.send(stored(theirs.ticket), { ...live(), keys }), "running");
    expect(submits(a.seen)).toHaveLength(2);
    a.release();
    await holding;
  });

  it("lets a held submit leave on its deadline or its signal, and the slot still serves the next one", async () => {
    const body = JSON.stringify({ code: 200, data: { id: "p1", status: "created", outputs: [] } });
    a.answer(() => ({ status: 200, raw: body, contentType: "application/json", hold: true }));
    const r = runner();
    const plan = async (key: string): Promise<MediaTicket> =>
      expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: key }), "send").ticket;
    const [first, late, stopped, next] = await Promise.all([plan("task-1"), plan("task-2"), plan("task-3"), plan("task-4")]);
    const sendingFirst = r.send(stored(first), live());
    await new Promise((done) => setTimeout(done, 100));
    const started = Date.now();
    const stop = new AbortController();
    const lateOutcome = r.send(stored(late), { deadlineAt: Date.now() + 300 }).catch((e: unknown) => e);
    const stoppedOutcome = r.send(stored(stopped), { ...live(), signal: stop.signal }).catch((e: unknown) => e);
    setTimeout(() => stop.abort(), 100);
    expect(await stoppedOutcome).toBeInstanceOf(Aborted);
    expect(await lateOutcome).toBeInstanceOf(DeadlinePassed);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(submits(a.seen)).toHaveLength(1);
    a.release();
    await sendingFirst;
    a.answer(() => accepted("p4"));
    expectState(await r.send(stored(next), live()), "running");
    expect(submits(a.seen)).toHaveLength(2);
  });

  it("serves held requests in the order they arrived, though the run that frees a slot asks again at once", async () => {
    const finished = JSON.stringify({ code: 200, data: { id: "pA", status: "completed", outputs: ["https://out.example/a.mp4"] } });
    let n = 0;
    a.answer(({ path }) => {
      if (path === "/billings/search") return billing([]);
      return ++n === 1 ? { status: 200, raw: finished, contentType: "application/json", hold: true } : accepted(`p${n}`);
    });
    const r = runner();
    const plan = async (prompt: string, key: string): Promise<MediaTicket> =>
      expectState(await r.plan("seedance", { ...video, prompt }, DEFAULT, { ...options(), idempotencyKey: key }), "send").ticket;
    const [first, second, third] = await Promise.all([plan("A", "task-1"), plan("B", "task-2"), plan("C", "task-3")]);
    const sending = [r.send(stored(first), live())];
    await new Promise((done) => setTimeout(done, 100));
    sending.push(r.send(stored(second), live()));
    await new Promise((done) => setTimeout(done, 50));
    sending.push(r.send(stored(third), live()));
    await new Promise((done) => setTimeout(done, 50));
    a.release();
    await Promise.all(sending);
    const order = a.seen.filter((s) => s.method === "POST").map((s) => (s.path === "/billings/search" ? "billing" : (s.body as { prompt?: string }).prompt));
    expect(order.filter((o) => o !== "billing")).toEqual(["A", "B", "C"]);
  });

  it("hands back a submit that finished at once though every slot is taken, reading its billing outside the cap", async () => {
    const finished = JSON.stringify({ code: 200, data: { id: "pY", status: "completed", outputs: ["https://out.example/y.mp4"] } });
    let n = 0;
    a.answer(({ path }) => {
      if (path === "/billings/search") return billing([{ type: "deduct", price: 0.2 }]);
      return ++n === 1 ? { status: 200, raw: finished, contentType: "application/json", hold: true } : "hang";
    });
    const r = runner();
    const plan = async (key: string): Promise<MediaTicket> => expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: key }), "send").ticket;
    const [first, second] = await Promise.all([plan("task-1"), plan("task-2")]);
    const sendingFirst = r.send(stored(first), { deadlineAt: Date.now() + 2_000 }).catch((e: unknown) => e);
    await new Promise((done) => setTimeout(done, 100));
    void r.send(stored(second), live()).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 50));
    a.release();
    const answer = expectState((await sendingFirst) as MediaAnswer, "done");
    expect(answer.outputs).toEqual([{ kind: "url", url: "https://out.example/y.mp4" }]);
    expect(answer.costs).toContainEqual(expect.objectContaining({ state: "known", usd: 0.2 }));
  });

  it("does not queue a submit whose signal already fired while the upstream is full", async () => {
    const body = JSON.stringify({ code: 200, data: { id: "p1", status: "created", outputs: [] } });
    a.answer(() => ({ status: 200, raw: body, contentType: "application/json", hold: true }));
    const r = runner();
    const first = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const second = expectState(await r.plan("seedance", video, DEFAULT, { ...options(), idempotencyKey: "task-2" }), "send");
    const sendingFirst = r.send(stored(first.ticket), live());
    await new Promise((done) => setTimeout(done, 100));
    const stop = new AbortController();
    stop.abort();
    expect(await r.send(stored(second.ticket), { ...live(), signal: stop.signal }).catch((e: unknown) => e)).toBeInstanceOf(Aborted);
    a.release();
    await sendingFirst;
    expect(submits(a.seen)).toHaveLength(1);
  });
});

/**
 * A runner over the fakes whose configuration also binds these models to ws_a.
 * @param models - Each model's one binding, on ws_a at weight 1.
 * @param keys - The environment the runner reads keys from.
 * @returns The runner.
 */
function runnerWith(models: Record<string, Omit<MediaBinding, "upstream" | "weight" | "pricing">>, keys: Record<string, string> = { WS_A_KEY: "key-a", WS_B_KEY: "key-b" }): MediaRunner {
  const raw = config();
  for (const [name, binding] of Object.entries(models)) raw.media.models[name] = { upstreams: [{ upstream: "ws_a", weight: 1, pricing, ...binding }] };
  const provider = createProvider({ config: raw, keyOf: (name) => keys[name], llmMaxRetries: 2, cleanText: (t) => t });
  return createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
}

describe("a step whose source the run does not carry", () => {
  it("is refused at its send, naming the param that holds no url, and nothing is submitted", async () => {
    const r = runner();
    const song = { prompt: "a song", params: { lyrics: "la", vocal: 42 } };
    const planned = expectState(await r.plan("mureka", song, DEFAULT, options()), "send");
    await expect(r.send(stored(planned.ticket), live())).rejects.toThrow("The vocal step needs a source in 'vocal'");
    expect(submits(a.seen)).toHaveLength(0);
  });

  it("is refused at its send when the binding names no param for it", async () => {
    const r = runnerWith({ "vocal-unnamed": { model_id: "mureka-ai/song", prompt_field: "prompt", params: {}, extra_steps: [{ kind: "vocal", endpoint: "mureka-ai/vocal-clone", at: "before" }] } });
    const planned = expectState(await r.plan("vocal-unnamed", { prompt: "a song", params: {} }, DEFAULT, options()), "send");
    await expect(r.send(stored(planned.ticket), live())).rejects.toThrow("The vocal step needs a source in ''");
    expect(submits(a.seen)).toHaveLength(0);
  });
});

describe("a run whose steps made no output", () => {
  it("fails a voice clone with no speech after it, still handing back the clone's prediction to bill", async () => {
    const r = runnerWith({ "clone-only": { model_id: "minimax/voice-clone", params: { audio: { field: "audio" } }, reused_by: "audio" } });
    a.answer(() => finishedAtOnce("p-voice", ["https://out.example/voice.json"]));
    const planned = expectState(await r.plan("clone-only", { prompt: "", params: { audio: "https://cdn.example/a.mp3" } }, DEFAULT, options()), "send");
    const failed = expectState(await r.send(stored(planned.ticket), live()), "failed");
    expect(failed.reason.message).toBe("The run produced no output");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "ws_a", predictionId: "p-voice" } }]);
  });
});

describe("an optional step before the model's own call that fails for good", () => {
  it("is passed over and the run goes on to the model's own call, with a warning", async () => {
    const r = runnerWith({
      "song-optional-reference": {
        model_id: "mureka-ai/song",
        prompt_field: "prompt",
        params: { song: { field: "reference_id" } },
        extra_steps: [{ kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song", optional: true }],
      },
    });
    a.answer(() => ({ status: 400, body: { code: 400, message: "unreadable reference" } }));
    const planned = expectState(await r.plan("song-optional-reference", { prompt: "a song", params: { song: "https://cdn.example/a.mp3" } }, DEFAULT, options()), "send");
    const next = expectState(await r.send(stored(planned.ticket), live()), "send");
    expect(next.step.kind).toBe("generate");
    expect(next.warnings).toEqual([{ code: "optional_step_failed", detail: { upstream: "ws_a", step: "upload_reference", error: expect.stringContaining("400") } }]);
  });
});

describe("an optional step whose task the upstream fails with words Postgres cannot store", () => {
  it("is passed over with the upstream's words cleaned on the ticket and in the warning (inner#2160)", async () => {
    const r = runnerWith({
      "song-optional-reference": {
        model_id: "mureka-ai/song",
        prompt_field: "prompt",
        params: { song: { field: "reference_id" } },
        extra_steps: [{ kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song", optional: true }],
      },
    });
    a.answer(({ method }) => (method === "POST" ? accepted("p-ref") : result("p-ref", "failed", [], "bad\u0000reference\ud83d")));
    const planned = expectState(await r.plan("song-optional-reference", { prompt: "a song", params: { song: "https://cdn.example/a.mp3" } }, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const next = expectState(await r.poll(stored(running.ticket), live()), "send");
    expect(next.step.kind).toBe("generate");
    const said = "ws_a failed the task: badreference\uFFFD";
    expect(JSON.stringify(next.ticket)).toContain(JSON.stringify({ error: said }));
    expect(next.warnings).toEqual([{ code: "optional_step_failed", detail: { upstream: "ws_a", step: "upload_reference", error: said } }]);
    expect(() => encodeURIComponent(JSON.stringify(next.ticket))).not.toThrow();
  });
});

describe("a run resumed where the upstream's key is gone", () => {
  it("still asks about its prediction, without a key, and throws the refusal it reads", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : { status: 401, body: { code: 401, message: "Unauthorized" } }));
    const planned = expectState(await runner().plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await runner().send(stored(planned.ticket), live()), "running");
    const error = await runner({ WS_B_KEY: "key-b" }).poll(stored(running.ticket), live()).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401 });
    const asked = a.seen.filter((s) => s.method === "GET");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.authorization).not.toContain("key-a");
  });
});

describe("a ticket stored before tickets carried the upstreams they left", () => {
  it("moves on and names only the failures it saw since", async () => {
    const MODEL_NOT_FOUND = { status: 400, body: { code: 400, message: "Model not found." } };
    a.answer(() => MODEL_NOT_FOUND);
    b.answer(() => MODEL_NOT_FOUND);
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const { reasons: _none, ...older } = stored(planned.ticket) as MediaTicket & { reasons?: unknown };
    const moved = expectState(await r.send(older, live()), "send");
    const failed = expectState(await r.send(stored(moved.ticket), live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([
      { upstream: "ws_a", kind: "failed", failure: "model_not_found", said: JSON.stringify(MODEL_NOT_FOUND.body) },
      { upstream: "ws_b", kind: "failed", failure: "model_not_found", said: JSON.stringify(MODEL_NOT_FOUND.body) },
    ]);
  });

  it("names only its own upstream when that one fails the task for our account's balance", async () => {
    a.answer(({ method }) => (method === "POST" ? accepted("p1") : { status: 200, body: { code: 200, data: { id: "p1", status: "failed", code: 1407, error: "insufficient credits" } } }));
    const r = runner();
    const planned = expectState(await r.plan("seedance", video, DEFAULT, options()), "send");
    const running = expectState(await r.send(stored(planned.ticket), live()), "running");
    const { reasons: _none, ...older } = stored(running.ticket) as MediaTicket & { reasons?: unknown };
    const failed = expectState(await r.poll(older, live()), "failed");
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([{ upstream: "ws_a", kind: "failed", failure: "insufficient_balance" }]);
  });
});

describe("ticketFromLegacy at the edges of what the worker stored", () => {
  it("fails a legacy run of a model the deployment no longer lists, asking no one", async () => {
    const answer = expectState(await runner().ticketFromLegacy("retired-model", video, DEFAULT, options(), { providerTaskId: "p-old" }), "failed");
    expect(answer.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((answer.reason as NoUpstreamAvailable).reasons).toEqual([]);
    expect([...a.seen, ...b.seen]).toHaveLength(0);
  });

  it("fails a legacy run whose failed step stored no words, naming the step", async () => {
    const legacy = {
      steps: [{ position: 0, kind: "generate" as const, endpoint: "bytedance/seedance", status: "failed" as const, predictionId: "p-old", output: {}, inlineCostUsd: 0 }],
    };
    const answer = expectState(await runner().ticketFromLegacy("seedance", video, DEFAULT, options(), legacy), "failed");
    expect(answer.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect(answer.reason.message).toContain("step generate failed");
  });
});

