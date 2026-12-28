// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaBinding, ProviderConfigInput } from "../../../config/schema.js";
import { NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "../../../errors.js";
import { NoAnswer } from "../../../http/errors.js";
import { createProvider, type Provider } from "../../../provider.js";
import { accountKeys } from "../../../__tests__/keys-harness.js";
import { createMediaRunner, ticketState, type MediaAnswer, type MediaRunner, type MediaTicket } from "../../runner.js";
import { billing, fakeUpstream, finishedAtOnce, submits, type FakeUpstream, type Reply, type Route } from "../../__tests__/fake-upstream.js";

const pricing = { kind: "formula", base_price: 100_000, formula: "", discount_rate: 100 };
/** WaveSpeed costs ten times as much here, so OpenRouter stays the cheapest even with its fee. */
const dearer = { ...pricing, base_price: 1_000_000 };
/** The largest file the caller takes in these cases. */
const MAX_MEDIA_BYTES = 2_000;
/** A fee large enough that a second multiplication would show. */
const FEE = 0.5;

let or: FakeUpstream;
let ws: FakeUpstream;

beforeEach(async () => {
  or = await fakeUpstream();
  ws = await fakeUpstream();
});

afterEach(async () => {
  await Promise.all([or.close(), ws.close()]);
});

/**
 * One OpenRouter binding.
 * @param api - The generation API.
 * @param extra - The rest of the binding.
 * @returns The binding.
 */
const onOpenRouter = (api: NonNullable<MediaBinding["api"]>, extra: Partial<MediaBinding>): MediaBinding => ({ upstream: "openrouter", weight: 1, model_id: "vendor/model", api, prompt_field: "prompt", pricing, ...extra });

/**
 * The configuration: OpenRouter with a top-up fee, and a WaveSpeed-kind fake to move on to.
 * @returns The raw configuration.
 */
function config(): ProviderConfigInput {
  const ws2 = { upstream: "ws", weight: 2, model_id: "ws/model", prompt_field: "prompt", pricing: dearer };
  return {
    upstreams: {
      openrouter: { kind: "openrouter", base_url: `${or.url}/api/v1`, key_env: "OPENROUTER_API_KEY", top_up_fee: FEE },
      ws: { kind: "wavespeed", base_url: ws.url, key_env: "WS_KEY" },
    },
    media: {
      models: {
        veo: { upstreams: [onOpenRouter("video", { model_id: "google/veo-3.1", params: { duration: { field: "duration" } }, fixed: { provider: { only: ["google-vertex"] } } })] },
        "veo-or-ws": { upstreams: [onOpenRouter("video", { model_id: "google/veo-3.1" }), ws2] },
        image: { upstreams: [onOpenRouter("image", { model_id: "google/gemini-3-pro-image", params: { aspect_ratio: { field: "aspect_ratio" } } }), ws2] },
        krea: { upstreams: [onOpenRouter("image", { model_id: "krea/krea-2-large", params: { creativity: { field: "provider.options.krea.creativity" } } })] },
        tts: { upstreams: [onOpenRouter("speech", { model_id: "openai/gpt-4o-mini-tts", prompt_field: "input", params: { voice: { field: "voice" } } })] },
        stems: { upstreams: [onOpenRouter("speech", { model_id: "bytedance-seed/seed-audio-1-5", prompt_field: "input", fixed: { separate_tracks: true } })] },
        lyria: { upstreams: [onOpenRouter("music", { model_id: "google/lyria-3" })] },
      },
    },
  };
}

/**
 * A runner over the fakes.
 * @returns The runner and its provider.
 */
function runner(): { run: MediaRunner; provider: Provider } {
  const keys: Record<string, string> = { OPENROUTER_API_KEY: "or-key", WS_KEY: "ws-key" };
  const provider = createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
  return { run: createMediaRunner(provider, { mediaLimits: { maxMediaBytes: MAX_MEDIA_BYTES }, pollIntervalMs: 0 }), provider };
}

const stored = (ticket: MediaTicket): MediaTicket => JSON.parse(JSON.stringify(ticket)) as MediaTicket;
const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options = { idempotencyKey: "task-1", sourceKeys: {}, clones: [], durations: {} };

/**
 * Narrow an answer to one state.
 * @param answer - The answer.
 * @param state - The state expected.
 * @returns The answer, narrowed.
 */
function expectState<S extends MediaAnswer["state"]>(answer: MediaAnswer, state: S): Extract<MediaAnswer, { state: S }> {
  expect(answer.state).toBe(state);
  return answer as Extract<MediaAnswer, { state: S }>;
}

/**
 * Plan a run of a model.
 * @param r - The runner.
 * @param model - The model.
 * @param params - Our params.
 * @param keys - The account's keys, when the run is on them.
 * @returns The plan's send answer.
 */
async function planned(r: MediaRunner, model: string, params: Record<string, unknown> = {}, keys?: Record<string, string>): Promise<Extract<MediaAnswer, { state: "send" }>> {
  return expectState(await r.plan(model, { prompt: "a fox", params }, { mode: "default" }, { ...options, ...(keys === undefined ? {} : { keys: accountKeys(keys) }) }), "send");
}

/**
 * Plan and send a run of a model.
 * @param r - The runner.
 * @param model - The model.
 * @param params - Our params.
 * @param keys - The account's keys, when the run is on them.
 * @returns The send's answer.
 */
async function sent(r: MediaRunner, model: string, params: Record<string, unknown> = {}, keys?: Record<string, string>): Promise<MediaAnswer> {
  const first = await planned(r, model, params, keys);
  return r.send(stored(first.ticket), { ...live(), ...(keys === undefined ? {} : { keys: accountKeys(keys) }) });
}

/**
 * The generation answer of `GET /generation`.
 * @param totalCost - What it cost, or null while OpenRouter has not settled it.
 * @returns The reply.
 */
const generation = (totalCost: number | null): Reply => ({ status: 200, body: { data: { id: "g", total_cost: totalCost, native_tokens_prompt: 0, native_tokens_completion: 0 } } });

/**
 * A video job answer.
 * @param id - The job id.
 * @param fields - Its status and the rest.
 * @returns The reply.
 */
const job = (id: string, fields: Record<string, unknown>): Reply => ({ status: 200, body: { id, generation_id: id, polling_url: `/api/v1/videos/${id}`, ...fields } });

/**
 * An OpenRouter error answer.
 * @param status - The status.
 * @param message - Its words.
 * @param metadata - Its metadata.
 * @returns The reply.
 */
const refused = (status: number, message: string, metadata?: Record<string, unknown>): Reply => ({ status, body: { error: { code: status, message, ...(metadata === undefined ? {} : { metadata }) } } });

/**
 * A streamed chat answer of server-sent events, ending `[DONE]`.
 * @param chunks - The chunks.
 * @returns The reply.
 */
const stream = (chunks: unknown[]): Reply => ({ status: 200, raw: [...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), ": keep-alive\n\n", "data: [DONE]\n\n"].join(""), contentType: "text/event-stream" });

/**
 * One audio chunk of a streamed chat answer.
 * @param id - The generation id.
 * @param bytes - The audio in it.
 * @returns The chunk.
 */
const audioChunk = (id: string, bytes: Buffer): unknown => ({ id, choices: [{ index: 0, delta: { audio: { data: bytes.toString("base64"), transcript: "" } } }] });

/** A WAV file's first bytes and some samples, split across two chunks. */
const WAV = [Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1"), Buffer.from([1, 2, 3, 4])];

/**
 * The fake's routes for a video job that is asked about through a list of answers.
 * @param answers - What each question about job `gen-vid-1` answers, the last one repeated.
 * @param extra - More routes.
 * @returns The route.
 */
function videoJob(answers: Reply[], extra: Route = () => undefined): Route {
  let asked = 0;
  return (req) => {
    if (req.method === "POST" && req.path === "/api/v1/videos") return { status: 202, body: { id: "gen-vid-1", polling_url: "/api/v1/videos/gen-vid-1", status: "pending" } };
    if (req.path === "/api/v1/videos/gen-vid-1") return answers[Math.min(asked++, answers.length - 1)];
    return extra(req);
  };
}

describe("an OpenRouter video", () => {
  it("submits the mapped body with the binding's provider and Bearer auth, and is not a synchronous step", async () => {
    const { run } = runner();
    or.answer(videoJob([job("gen-vid-1", { status: "pending" })]));
    const first = await planned(run, "veo", { duration: 6 });
    expect(first.step).toEqual({ kind: "generate" });
    const running = expectState(await run.send(stored(first.ticket), live()), "running");
    const submit = submits(or.seen)[0]!;
    expect(submit.path).toBe("/api/v1/videos");
    expect(submit.authorization).toBe("Bearer or-key");
    expect(submit.body).toEqual({ model: "google/veo-3.1", prompt: "a fox", duration: 6, provider: { only: ["google-vertex"] } });
    expect(running.state).toBe("running");
  });

  it("keeps running while pending, in progress, completed without urls or unreadable, then finishes on the signed urls and the completed job's cost, with the fee", async () => {
    const { run } = runner();
    const completed = job("gen-vid-1", { status: "completed", urls: ["https://storage.example/v.mp4?token=t"], unsigned_urls: ["/api/v1/videos/gen-vid-1/content?index=0"], usage: { cost: 0.5, is_byok: false } });
    or.answer(videoJob([
      job("gen-vid-1", { status: "pending" }),
      job("gen-vid-1", { status: "in_progress", status_detail: "generating", progress: 40 }),
      job("gen-vid-1", { status: "completed" }),
      { status: 200, body: { status: 7 } },
      completed,
    ]));
    let answer = await sent(run, "veo");
    for (let polls = 0; polls < 4; polls++) answer = await run.poll(stored(expectState(answer, "running").ticket), live());
    const done = expectState(await run.poll(stored(expectState(answer, "running").ticket), live()), "done");
    expect(done.outputs).toEqual([{ kind: "url", url: "https://storage.example/v.mp4?token=t" }]);
    expect(done.costs).toEqual([{ state: "known", usd: 0.75, upstreamUsd: 0.5, source: "reported", upstream: "openrouter" }]);
    expect(or.seen.some((s) => s.path === "/api/v1/generation")).toBe(false);
  });

  it("fails with OpenRouter's words, its cost then looked up by the job and its generation", async () => {
    const { run, provider } = runner();
    or.answer(videoJob([job("gen-vid-1", { status: "failed", error: "The prompt was flagged" })], ({ path }) => (path === "/api/v1/generation" ? generation(0.25) : undefined)));
    const failed = expectState(await run.poll(stored(expectState(await sent(run, "veo"), "running").ticket), live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe("The prompt was flagged");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-vid-1" } }]);
    const found = await provider.cost.lookup({ upstream: "openrouter", predictionId: "gen-vid-1" }, { lastAttempt: false });
    expect(found).toEqual({ state: "known", usd: 0.375, upstreamUsd: 0.25, source: "billing", tokens: { input: 0, cachedInput: 0, output: 0, reasoning: 0 }, upstream: "openrouter" });
    expect(or.seen.find((s) => s.path === "/api/v1/generation")!.query).toBe("id=gen-vid-1");
  });

  it.each([["cancelled"], ["expired"]])("a job %s without words fails saying so", async (status) => {
    const { run } = runner();
    or.answer(videoJob([job("gen-vid-1", { status })]));
    const failed = expectState(await run.poll(stored(expectState(await sent(run, "veo"), "running").ticket), live()), "failed");
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe(`the job ended ${status}`);
  });

  it("a completed job whose cost is not stated yet is looked up by its generation, pending until OpenRouter settles it", async () => {
    const { run, provider } = runner();
    let settled = false;
    or.answer(videoJob([job("gen-vid-1", { status: "completed", urls: ["https://storage.example/v.mp4"], usage: { cost: null } })], ({ path }) => (path === "/api/v1/generation" ? generation(settled ? 0.5 : null) : undefined)));
    const done = expectState(await run.poll(stored(expectState(await sent(run, "veo"), "running").ticket), live()), "done");
    expect(done.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", generationId: "gen-vid-1" } }]);
    settled = true;
    const found = await provider.cost.lookup((done.costs[0] as { lookup: { upstream: string } }).lookup, { lastAttempt: false });
    expect(found).toMatchObject({ state: "known", usd: 0.75, upstreamUsd: 0.5, source: "billing", upstream: "openrouter" });
  });

  it("a job whose cost read fails is looked up by its generation, warning the read failed", async () => {
    const { run } = runner();
    let completed = false;
    or.answer(videoJob([job("gen-vid-1", { status: "completed", urls: ["https://storage.example/v.mp4"] })], ({ path }) => (path === "/api/v1/generation" ? generation(0.5) : undefined)));
    const running = expectState(await sent(run, "veo"), "running");
    // The billing read of the job (after the poll that completed it) is refused.
    const route = videoJob([job("gen-vid-1", { status: "completed", urls: ["https://storage.example/v.mp4"] })], ({ path }) => (path === "/api/v1/generation" ? generation(0.5) : undefined));
    or.answer((req) => {
      if (req.path !== "/api/v1/videos/gen-vid-1") return route(req);
      if (completed) return refused(403, "forbidden");
      completed = true;
      return route(req);
    });
    const done = expectState(await run.poll(stored(running.ticket), live()), "done");
    expect(done.costs).toEqual([expect.objectContaining({ state: "known", usd: 0.75, source: "billing" })]);
    expect(done.warnings).toEqual([expect.objectContaining({ code: "billing_query_rejected" })]);
  });

  it("a submit answered without a job id it can read fails the run with its cost missing", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 202, body: { status: "pending" } }));
    const failed = expectState(await sent(run, "veo"), "failed");
    expect(failed.reason).toBeInstanceOf(NoAnswer);
    expect(failed.costs).toEqual([expect.objectContaining({ state: "missing" })]);
  });

  it("a 400 naming the slug no model has is a missing model, and the run moves to the next upstream", async () => {
    const { run } = runner();
    or.answer(() => refused(400, "google/veo-3.1 is not a valid model ID"));
    const moved = expectState(await sent(run, "veo-or-ws"), "send");
    expect(moved.warnings).toEqual([expect.objectContaining({ code: "upstream_switched", detail: expect.objectContaining({ failure: "model_not_found" }) })]);
  });
});

describe("an OpenRouter image, made in the one request", () => {
  /** The image answer of a call. */
  const images = (data: unknown[], cost?: number): Reply => ({ status: 200, body: { created: 1748372400, data, ...(cost === undefined ? {} : { usage: { cost } }) }, headers: { "x-generation-id": "gen-img-1" } });

  it("is a synchronous step, sends a url answer at the cheapest endpoint, and finishes at once with its stated cost rated once with the fee", async () => {
    const { run } = runner();
    or.answer(({ path }) => (path === "/api/v1/images" ? images([{ url: "https://storage.example/i.png", media_type: "image/png" }], 0.04) : undefined));
    const first = await planned(run, "image", { aspect_ratio: "16:9" });
    expect(first.step).toEqual({ kind: "generate", sync: true });
    // The stored ticket says so too, for a caller that picks the send up again from what it stored.
    expect(ticketState(stored(first.ticket))).toEqual({ phase: "send", step: "generate", sync: true });
    const done = expectState(await run.send(stored(first.ticket), live()), "done");
    expect(submits(or.seen)[0]!.body).toEqual({ model: "google/gemini-3-pro-image", prompt: "a fox", aspect_ratio: "16:9", response_format: "url", provider: { sort: "price" } });
    expect(done.outputs).toEqual([{ kind: "url", url: "https://storage.example/i.png" }]);
    expect(done.costs).toEqual([{ state: "known", usd: 0.06, upstreamUsd: 0.04, source: "reported", upstream: "openrouter" }]);
    // The stated cost is the bill: nothing asks OpenRouter again.
    expect(or.seen.map((s) => s.path)).toEqual(["/api/v1/images"]);
  });

  it("keeps the cheapest endpoint beside a provider option the binding passes through", async () => {
    const { run } = runner();
    or.answer(() => images([{ url: "https://storage.example/i.png" }], 0.06));
    expectState(await sent(run, "krea", { creativity: "high" }), "done");
    expect(submits(or.seen)[0]!.body).toMatchObject({ provider: { sort: "price", options: { krea: { creativity: "high" } } } });
  });

  it("on an account's own key carries no fee and is marked the account's", async () => {
    const { run } = runner();
    or.answer(() => images([{ url: "https://storage.example/i.png" }], 0.04));
    const done = expectState(await sent(run, "image", {}, { openrouter: "acct-or" }), "done");
    expect(submits(or.seen)[0]!.authorization).toBe("Bearer acct-or");
    expect(done.costs).toEqual([{ state: "known", usd: 0.04, source: "reported", upstream: "openrouter", payer: "account", part: "media" }]);
  });

  it("an image OpenRouter could not link comes back inline, as its bytes", async () => {
    const { run } = runner();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    or.answer(() => images([{ b64_json: png.toString("base64"), media_type: "image/webp" }, { b64_json: png.toString("base64") }], 0.04));
    const done = expectState(await sent(run, "image"), "done");
    expect(done.outputs).toEqual([
      { kind: "bytes", bytes: new Uint8Array(png), contentType: "image/webp" },
      { kind: "bytes", bytes: new Uint8Array(png), contentType: "image/png" },
    ]);
  });

  it("an answer with neither a link nor inline data fails the step, its stated cost still counted once", async () => {
    const { run } = runner();
    or.answer(() => images([{ media_type: "image/png" }], 0.04));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.costs).toEqual([{ state: "known", usd: 0.06, upstreamUsd: 0.04, source: "reported", upstream: "openrouter" }]);
  });

  it("an answer that states no cost is billed by its generation", async () => {
    const { run } = runner();
    or.answer(({ path }) => (path === "/api/v1/generation" ? generation(0.04) : images([{ url: "https://storage.example/i.png" }])));
    const done = expectState(await sent(run, "image"), "done");
    expect(done.costs).toEqual([expect.objectContaining({ state: "known", usd: 0.06, upstreamUsd: 0.04, source: "billing" })]);
    expect(or.seen.find((s) => s.path === "/api/v1/generation")!.query).toBe("id=gen-img-1");
  });

  it("an answer without the header is billed by the generation its body names", async () => {
    const { run } = runner();
    or.answer(({ path }) => (path === "/api/v1/generation" ? generation(0.04) : { status: 200, body: { id: "gen-img-9", created: 1, data: [{ url: "https://storage.example/i.png" }] } }));
    const done = expectState(await sent(run, "image"), "done");
    expect(done.costs).toEqual([expect.objectContaining({ state: "known", usd: 0.06, upstreamUsd: 0.04, source: "billing" })]);
    expect(or.seen.find((s) => s.path === "/api/v1/generation")!.query).toBe("id=gen-img-9");
  });

  it("an answer it cannot read fails the step, billed by the generation its header names", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, raw: "<html>", contentType: "text/html", headers: { "x-generation-id": "gen-img-2" } }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-img-2" } }]);
  });

  it("an answer it cannot read naming no generation fails the run with its cost missing", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, raw: "<html>", contentType: "text/html" }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.reason).toBeInstanceOf(NoAnswer);
    expect(failed.costs).toEqual([expect.objectContaining({ state: "missing" })]);
  });

  it("an answer cut off before its end and naming no generation fails the run with its cost missing", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, raw: "{\"data\":[{\"url\":\"https://st", contentType: "application/json", cut: true }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.reason).toBeInstanceOf(NoAnswer);
    expect(failed.costs).toEqual([expect.objectContaining({ state: "missing" })]);
  });

  it("an answer cut off before its end fails the step, billed by its generation", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, raw: "{\"data\":[{\"url\":\"https://st", contentType: "application/json", headers: { "x-generation-id": "gen-img-3" }, cut: true }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-img-3" } }]);
  });

  it("an answer larger than the media limit fails the step, billed by its generation", async () => {
    const { run } = runner();
    or.answer(() => images([{ b64_json: Buffer.alloc(MAX_MEDIA_BYTES * 2, 7).toString("base64") }], 0.04));
    const failed = expectState(await sent(run, "image"), "failed");
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toMatch(/larger than the media limit/);
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-img-1" } }]);
  });

  it.each([
    ["402, any budget", refused(402, "Insufficient credits", { limit_source: "openrouter_credits" }), "insufficient_balance"],
    // A 402 naming the provider behind OpenRouter is that provider's (measured: OpenAI out of credits, inner#2160).
    ["402 of the provider behind it", refused(402, "You have no credits remaining.", { provider_name: "OpenAI" }), "provider_unavailable"],
    ["403 of a spent key", refused(403, "Key limit exceeded", { limit_source: "openrouter_key_limit" }), "insufficient_balance"],
    ["404, no endpoint for the model", refused(404, "No endpoints found for google/gemini-3-pro-image"), "model_not_found"],
    ["429", refused(429, "Rate limited"), "http_status"],
    ["503", refused(503, "No available provider"), "http_status"],
  ])("refused with %s, the run moves to the next upstream, which is not synchronous", async (_name, reply, failure) => {
    const { run } = runner();
    or.answer(() => reply);
    ws.answer(({ path }) => (path === "/billings/search" ? billing([{ type: "deduct", price: 0.1 }]) : finishedAtOnce("p-ws", ["https://out.example/ws.png"])));
    const moved = expectState(await sent(run, "image"), "send");
    expect(moved.warnings).toEqual([expect.objectContaining({ code: "upstream_switched", detail: expect.objectContaining({ from: "openrouter", to: "ws", failure }) })]);
    expect(moved.step).toEqual({ kind: "generate" });
    const done = expectState(await run.send(stored(moved.ticket), live()), "done");
    expect(done.servedBy).toBe("ws");
  });

  it("a moderation refusal is the request's, and the run does not move on", async () => {
    const { run } = runner();
    or.answer(() => refused(403, "Your input was flagged", { reasons: ["violence"], flagged_input: "a fox...", provider_name: "google", model_slug: "google/gemini-3-pro-image" }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect((failed.reason as UpstreamRequestRejected).upstreamError).toBe("Your input was flagged");
    expect(submits(ws.seen)).toEqual([]);
  });

  // The shape OpenRouter relays a provider's own refusal in, recorded in llm/__tests__/context-overflow.test.ts.
  it.each([
    ["a JSON error", '{"error":{"message":"Unable to process input image","type":"invalid_request_error"}}', "Unable to process input image"],
    ["plain text", "image prompt rejected: unsafe", "image prompt rejected: unsafe"],
    ["JSON without a message", '{"detail":"too large"}', '{"detail":"too large"}'],
    ["nothing", "", "Provider returned error"],
  ])("hands over the words of the provider behind it, relayed as %s", async (_name, raw, words) => {
    const { run } = runner();
    or.answer(() => refused(400, "Provider returned error", { raw, provider_name: "Google" }));
    const failed = expectState(await sent(run, "image"), "failed");
    expect((failed.reason as UpstreamRequestRejected).upstreamError).toBe(words);
  });

  it("a moderation refusal whose body is no JSON is still the request's", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 403, raw: "forbidden", contentType: "text/plain" }));
    expect(expectState(await sent(run, "image"), "failed").reason).toBeInstanceOf(UpstreamRequestRejected);
  });
});

describe("OpenRouter speech, made in the one request", () => {
  it("is a synchronous step, asks for a link, and is billed by the generation its header names", async () => {
    const { run, provider } = runner();
    let settled = false;
    or.answer(({ path }) => {
      if (path === "/api/v1/audio/speech") return { status: 200, body: { url: "https://openrouter.example/speech/1.mp3", expires_at: 1748458800, media_type: "audio/mpeg" }, headers: { "x-generation-id": "gen-tts-1" } };
      return path === "/api/v1/generation" ? generation(settled ? 0.01 : null) : undefined;
    });
    const first = await planned(run, "tts", { voice: "alloy" });
    expect(first.step).toEqual({ kind: "generate", sync: true });
    const done = expectState(await run.send(stored(first.ticket), live()), "done");
    expect(submits(or.seen)[0]!.body).toEqual({ model: "openai/gpt-4o-mini-tts", input: "a fox", voice: "alloy", output_delivery: "url", provider: { sort: "price" } });
    expect(done.outputs).toEqual([{ kind: "url", url: "https://openrouter.example/speech/1.mp3" }]);
    expect(done.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", generationId: "gen-tts-1" } }]);
    settled = true;
    const found = await provider.cost.lookup({ upstream: "openrouter", generationId: "gen-tts-1" }, { lastAttempt: false });
    expect(found).toMatchObject({ state: "known", usd: 0.015, upstreamUsd: 0.01, source: "billing", upstream: "openrouter" });
  });

  it("takes the audio bytes OpenRouter streams instead of a link, billed by the generation its header names", async () => {
    // OpenRouter falls back to the raw audio when the account keeps no data or has no workspace (POST /audio/speech).
    const { run } = runner();
    const audio = Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1"), Buffer.from([0xff, 0x01, 0x80, 0x7f])]);
    or.answer(({ path }) => {
      if (path === "/api/v1/audio/speech") return { status: 200, raw: audio, contentType: "audio/wav", headers: { "x-generation-id": "gen-tts-3" } };
      return path === "/api/v1/generation" ? generation(null) : undefined;
    });
    const done = expectState(await sent(run, "tts"), "done");
    expect(done.outputs).toEqual([{ kind: "bytes", bytes: new Uint8Array(audio), contentType: "audio/wav" }]);
    expect(done.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", generationId: "gen-tts-3" } }]);
  });

  it("fails the step on audio with no bytes in it, billed by the generation its header names", async () => {
    const { run } = runner();
    or.answer(({ path }) => {
      if (path === "/api/v1/audio/speech") return { status: 200, raw: Buffer.alloc(0), contentType: "audio/wav", headers: { "x-generation-id": "gen-tts-4" } };
      return path === "/api/v1/generation" ? generation(null) : undefined;
    });
    const failed = expectState(await sent(run, "tts"), "failed");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-tts-4" } }]);
  });

  it("reads separated tracks as outputs in their order, each labelled with its track type", async () => {
    const { run } = runner();
    const bgm = Buffer.from("ID3 bgm");
    or.answer(({ path }) => {
      if (path === "/api/v1/audio/speech") {
        return {
          status: 200,
          headers: { "x-generation-id": "gen-tts-5" },
          body: { tracks: [
            { type: "speaker", description: "all speech", url: "https://openrouter.example/speech/s.mp3", expires_at: 1748458800, media_type: "audio/mpeg" },
            { type: "bgm", description: "background music", audio: bgm.toString("base64"), media_type: "audio/mpeg" },
          ] },
        };
      }
      return path === "/api/v1/generation" ? generation(null) : undefined;
    });
    const done = expectState(await sent(run, "stems"), "done");
    expect(submits(or.seen)[0]!.body).toMatchObject({ separate_tracks: true, output_delivery: "url" });
    expect(done.outputs).toEqual([
      { kind: "url", url: "https://openrouter.example/speech/s.mp3", label: "speaker" },
      { kind: "bytes", bytes: new Uint8Array(bgm), contentType: "audio/mpeg", label: "bgm" },
    ]);
    expect(done.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", generationId: "gen-tts-5" } }]);
  });

  it("fails the step on no tracks or a track with no audio, billed by its generation", async () => {
    for (const tracks of [[], [{ type: "speaker", media_type: "audio/mpeg" }]]) {
      const { run } = runner();
      or.answer(({ path }) => (path === "/api/v1/audio/speech" ? { status: 200, headers: { "x-generation-id": "gen-tts-6" }, body: { tracks } } : generation(null)));
      const failed = expectState(await sent(run, "stems"), "failed");
      expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-tts-6" } }]);
    }
  });

  it("an answer without a link fails the step, billed by its generation", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, body: { expires_at: 1 }, headers: { "x-generation-id": "gen-tts-2" } }));
    const failed = expectState(await sent(run, "tts"), "failed");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-tts-2" } }]);
  });
});

describe("OpenRouter music (Lyria), streamed from chat completions", () => {
  it("is a synchronous step, sends the prompt as the message, and finishes on the joined audio and its stated cost", async () => {
    const { run } = runner();
    or.answer(() => stream([
      audioChunk("gen-mus-1", WAV[0]!),
      audioChunk("gen-mus-1", WAV[1]!),
      { id: "gen-mus-1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 0, cost: 0.08 } },
    ]));
    const first = await planned(run, "lyria");
    expect(first.step).toEqual({ kind: "generate", sync: true });
    const done = expectState(await run.send(stored(first.ticket), live()), "done");
    const submit = submits(or.seen)[0]!;
    expect(submit.path).toBe("/api/v1/chat/completions");
    expect(submit.body).toEqual({ model: "google/lyria-3", messages: [{ role: "user", content: "a fox" }], modalities: ["text", "audio"], stream: true });
    expect(done.outputs).toEqual([{ kind: "bytes", bytes: new Uint8Array(Buffer.concat(WAV)), contentType: "audio/wav" }]);
    expect(done.costs).toEqual([{ state: "known", usd: 0.12, upstreamUsd: 0.08, source: "reported", upstream: "openrouter" }]);
    expect(or.seen.map((s) => s.path)).toEqual(["/api/v1/chat/completions"]);
  });

  it("joins audio whose base64 the stream split inside a group of four characters", async () => {
    const { run } = runner();
    const song = Buffer.from(Array.from({ length: 1016 }, (_, i) => i % 251));
    const text = song.toString("base64");
    const pieces = [text.slice(0, 401), text.slice(401, 777), text.slice(777)];
    or.answer(() => stream([
      ...pieces.map((data) => ({ id: "gen-mus-5", choices: [{ index: 0, delta: { audio: { data, transcript: "" } } }] })),
      { id: "gen-mus-5", choices: [], usage: { cost: 0.08 } },
    ]));
    const done = expectState(await sent(run, "lyria"), "done");
    expect(done.outputs).toEqual([{ kind: "bytes", bytes: new Uint8Array(song), contentType: "audio/pcm" }]);
  });

  it("names an MP3 by its ID3 tag or its first frame header", async () => {
    const { run } = runner();
    for (const [id, head] of [["gen-mus-6", Buffer.from("ID3\x04\x00", "latin1")], ["gen-mus-7", Buffer.from([0xff, 0xfb, 0x90, 0x64])]] as const) {
      or.answer(() => stream([audioChunk(id, head), { id, choices: [], usage: { cost: 0.08 } }]));
      const done = expectState(await sent(run, "lyria"), "done");
      expect(done.outputs).toEqual([{ kind: "bytes", bytes: new Uint8Array(head), contentType: "audio/mpeg" }]);
    }
  });

  it("raw audio that is no WAV file is PCM", async () => {
    const { run } = runner();
    or.answer(() => stream([audioChunk("gen-mus-2", Buffer.from([0, 1, 0, 2])), { id: "gen-mus-2", choices: [], usage: { cost: 0.08 } }]));
    const done = expectState(await sent(run, "lyria"), "done");
    expect(done.outputs).toEqual([{ kind: "bytes", bytes: new Uint8Array([0, 1, 0, 2]), contentType: "audio/pcm" }]);
  });

  it("a stream that ends in an error fails the step with OpenRouter's words, its stated cost counted once", async () => {
    const { run } = runner();
    or.answer(() => stream([audioChunk("gen-mus-3", WAV[0]!), { id: "gen-mus-3", error: { code: 502, message: "Provider returned error" }, usage: { cost: 0.08 } }]));
    const failed = expectState(await sent(run, "lyria"), "failed");
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe("Provider returned error");
    expect(failed.costs).toEqual([{ state: "known", usd: 0.12, upstreamUsd: 0.08, source: "reported", upstream: "openrouter" }]);
  });

  it("tells a content refusal from any other failure, in a stream and at submit (inner#2417)", async () => {
    const { run } = runner();
    const reasonOf = async (model: string, reply: Reply): Promise<unknown> => {
      or.answer(() => reply);
      return (expectState(await sent(run, model), "failed").reason as UpstreamTaskFailed | UpstreamRequestRejected).reason;
    };
    const ended = (metadata?: object): Reply => stream([{ id: "gen-mus-8", error: { code: 403, message: "no", ...(metadata && { metadata }) }, usage: { cost: 0 } }]);
    expect(await reasonOf("lyria", ended({ error_type: "content_policy_violation" }))).toBe("content_blocked");
    expect(await reasonOf("lyria", ended())).toBeUndefined();
    expect(await reasonOf("veo", refused(403, "no", { error_type: "refusal" }))).toBe("content_blocked");
    expect(await reasonOf("veo", refused(400, "no"))).toBeUndefined();
  });

  it("a stream without audio fails the step, billed by its generation", async () => {
    const { run } = runner();
    or.answer(() => stream([{ id: "gen-mus-4", choices: [{ index: 0, delta: { content: "no music" } }] }]));
    const failed = expectState(await sent(run, "lyria"), "failed");
    expect(failed.costs).toEqual([{ state: "pending", lookup: { upstream: "openrouter", predictionId: "gen-mus-4" } }]);
  });

  it("an answer with no event in it fails the run with its cost missing", async () => {
    const { run } = runner();
    or.answer(() => ({ status: 200, raw: "data: [DONE]\n\n", contentType: "text/event-stream" }));
    expect(expectState(await sent(run, "lyria"), "failed").reason).toBeInstanceOf(NoAnswer);
  });
});

describe("a model OpenRouter alone serves", () => {
  it("refused for want of balance fails the run with no upstream left", async () => {
    const { run } = runner();
    or.answer(() => refused(402, "Insufficient credits"));
    const reason = expectState(await sent(run, "veo"), "failed").reason;
    expect(reason).toBeInstanceOf(NoUpstreamAvailable);
    // What OpenRouter said stays on the reason, for the log to tell which refusal it was.
    expect((reason as NoUpstreamAvailable).reasons).toEqual([expect.objectContaining({ upstream: "openrouter", kind: "failed", failure: "insufficient_balance", said: expect.stringContaining("Insufficient credits") })]);
  });
});
