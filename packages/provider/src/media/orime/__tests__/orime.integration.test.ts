// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderConfigInput } from "../../../config/schema.js";
import { NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "../../../errors.js";
import { createProvider, type Provider } from "../../../provider.js";
import { accountKeys } from "../../../__tests__/keys-harness.js";
import { createMediaRunner, type MediaAnswer, type MediaClone, type MediaRunner } from "../../runner.js";
import { accepted, driven, fakeUpstream, type FakeUpstream, type Reply } from "../../__tests__/fake-upstream.js";

const pricing = { kind: "formula", base_price: 100_000, formula: "", discount_rate: 100 };

let gw: FakeUpstream;
let ws: FakeUpstream;

beforeEach(async () => {
  gw = await fakeUpstream();
  ws = await fakeUpstream();
});

afterEach(async () => {
  await Promise.all([gw.close(), ws.close()]);
});

/**
 * The configuration: the gateway, exclusive, and WaveSpeed bindings it generates its own from.
 * @returns The raw configuration.
 */
function config(): ProviderConfigInput {
  return {
    upstreams: {
      orime: { kind: "orime", base_url: `${gw.url}/v1`, key_env: "ORIME_API_KEY", exclusive: true },
      wavespeed: { kind: "wavespeed", base_url: ws.url, key_env: "WS_KEY" },
    },
    media: {
      models: {
        image: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/image", prompt_field: "prompt", params: { ratio: { field: "aspect_ratio" } }, pricing }] },
        stems: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/stems", params: { audio: { field: "audio" } }, pricing }] },
        song: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "mureka-ai/generate-song",
            prompt_field: "prompt",
            params: { song: { field: "reference_id" } },
            extra_steps: [{ kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song", pricing }],
            pricing,
          }],
        },
        clone: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "minimax/voice-clone",
            params: { audio: { field: "audio" } },
            extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after", pricing }],
            reused_by: "audio",
            pricing,
          }],
        },
        tripo: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "tripo3d/text-to-3d",
            prompt_field: "prompt",
            params: { rig_skeleton: { field: "rig" } },
            extra_steps: [{ kind: "rig", endpoint: "tripo3d/rig", at: "after", for_param: "rig_skeleton", pricing }],
            pricing,
          }],
        },
      },
    },
  };
}

/**
 * A runner over the fakes.
 * @param keys - The deployment's keys.
 * @returns The runner and its provider.
 */
function runner(keys: Record<string, string> = { ORIME_API_KEY: "og-key", WS_KEY: "ws-key" }): { run: MediaRunner; provider: Provider } {
  const provider = createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
  return { run: createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 2_000 }, pollIntervalMs: 0 }), provider };
}

const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options = { idempotencyKey: "task-1", sourceKeys: {}, clones: [] as MediaClone[], durations: {} };

/**
 * Narrow an answer to one state.
 * @param answer - The answer.
 * @param state - The state expected.
 * @returns The answer, narrowed.
 */
function expectState<S extends MediaAnswer["state"]>(answer: MediaAnswer, state: S): Extract<MediaAnswer, { state: S }> {
  expect(answer.state, JSON.stringify(answer)).toBe(state);
  return answer as Extract<MediaAnswer, { state: S }>;
}

/** The gateway's answer to a task it took. */
const queued = (id: string): Reply => ({ status: 202, body: { id, status: "queued", urls: { get: `/v1/tasks/${id}` } } });

/**
 * The gateway's view of a task.
 * @param id - The task.
 * @param fields - Its status, outputs and cost.
 * @returns The reply.
 */
const task = (id: string, fields: Record<string, unknown>): Reply => ({ status: 200, body: { id, model: "m", created_at: 1, cost_status: "pending", ...fields } });

/**
 * A gateway error, in its OpenRouter shape.
 * @param status - The status.
 * @param message - Its words.
 * @returns The reply.
 */
const refused = (status: number, message: string): Reply => ({ status, body: { error: { code: status, message } } });

/**
 * The bodies the gateway was sent tasks with.
 * @returns Each `POST /v1/tasks` body, in order.
 */
const tasksSent = (): unknown[] => gw.seen.filter((s) => s.method === "POST" && s.path === "/v1/tasks").map((s) => s.body);

/**
 * Plan a run on the deployment's keys.
 * @param r - The runner.
 * @param model - The model.
 * @param input - The prompt and params.
 * @param route - How it chooses its upstream.
 * @param more - More plan options.
 * @returns The plan's answer.
 */
async function plan(r: MediaRunner, model: string, input: { prompt?: string; params?: Record<string, unknown> } = {}, route: Parameters<MediaRunner["plan"]>[2] = { mode: "default" }, more: Partial<Parameters<MediaRunner["plan"]>[3]> = {}): Promise<MediaAnswer> {
  return r.plan(model, { prompt: input.prompt ?? "", params: input.params ?? {} }, route, { ...options, ...more });
}

describe("the gateway as the exclusive media upstream (inner#2339)", () => {
  it("sends a run to the gateway under our own model id, our params and prompt as they are, on the gateway's key", async () => {
    gw.answer(({ method, path }) => (method === "POST" && path === "/v1/tasks" ? queued("task_1") : undefined));
    const { run } = runner();
    const first = expectState(await plan(run, "image", { prompt: "a fox", params: { ratio: "16:9" } }), "send");
    expectState(await run.send(first.ticket, live()), "running");
    expect(tasksSent()).toEqual([{ model: "image", input: { prompt: "a fox", ratio: "16:9" } }]);
    expect(gw.seen[0]?.authorization).toBe("Bearer og-key");
    expect(ws.seen).toEqual([]);
  });

  it("asks the gateway about the task until it succeeds, and delivers its files by their links", async () => {
    let asks = 0;
    gw.answer(({ method, path }) => {
      if (method === "POST" && path === "/v1/tasks") return queued("task_1");
      if (method === "GET" && path === "/v1/tasks/task_1") {
        asks += 1;
        if (asks === 1) return task("task_1", { status: "running" });
        return task("task_1", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/files/task_1/0", content_type: "image/png" }], cost_status: "settled", cost: 0.012, cost_source: "actual" });
      }
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox" }), { bounds: live });
    const done = expectState(answer, "done");
    expect(done.outputs).toEqual([{ kind: "url", url: "https://gw.test/files/task_1/0" }]);
    expect(done.servedBy).toBe("orime");
    // Two asks until it succeeds, and one read of what it cost when the run finishes.
    expect(asks).toBe(3);
  });

  it("labels each separated track with the type the gateway names, in the order it gave them", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_2");
      if (path === "/v1/tasks/task_2") {
        return task("task_2", { status: "succeeded", outputs: [
          { type: "file", url: "https://gw.test/f/0", content_type: "audio/mpeg", track: "speaker" },
          { type: "file", url: "https://gw.test/f/1", content_type: "audio/mpeg", track: "sfx" },
          { type: "file", url: "https://gw.test/f/2", content_type: "audio/mpeg", track: "bgm" },
        ] });
      }
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "stems", { params: { audio: "https://x.test/a.mp3" } }), { bounds: live });
    expect(expectState(answer, "done").outputs.map((o) => o.label)).toEqual(["speaker", "sfx", "bgm"]);
  });

  it("charges what the gateway reports for a settled task, with no top-up fee on it", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_3");
      if (path === "/v1/tasks/task_3") return task("task_3", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/f", content_type: "image/png" }], cost_status: "settled", cost: 0.0234, cost_source: "actual" });
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox" }), { bounds: live });
    expect(expectState(answer, "done").costs).toEqual([{ state: "known", usd: 0.0234, source: "billing", upstream: "orime" }]);
  });

  it("hands a task whose cost is not settled yet back as a lookup, and the lookup charges the cost once it settles", async () => {
    let settled = false;
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_4");
      if (path === "/v1/tasks/task_4") {
        const outputs = [{ type: "file", url: "https://gw.test/f", content_type: "image/png" }];
        return settled ? task("task_4", { status: "succeeded", outputs, cost_status: "settled", cost: 0.05, cost_source: "actual" }) : task("task_4", { status: "succeeded", outputs });
      }
      return undefined;
    });
    const { run, provider } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox" }), { bounds: live });
    const [cost] = expectState(answer, "done").costs;
    expect(cost).toMatchObject({ state: "pending", lookup: { upstream: "orime", predictionId: "task_4" } });
    if (cost?.state !== "pending") throw new Error("not pending");
    expect(await provider.cost.lookup(cost.lookup, { lastAttempt: false })).toMatchObject({ state: "pending" });
    settled = true;
    expect(await provider.cost.lookup(cost.lookup, { lastAttempt: false })).toMatchObject({ state: "known", usd: 0.05 });
  });

  it("charges nothing for a task the gateway settled as unbilled", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_5");
      if (path === "/v1/tasks/task_5") return task("task_5", { status: "failed", error: "The upstream failed the task", cost_status: "settled", cost: 0, cost_source: "unbilled" });
      return undefined;
    });
    const { run, provider } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox" }), { bounds: live });
    const failed = expectState(answer, "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBe("The upstream failed the task");
    // A failed task's cost is looked up later, as every upstream's is; the gateway settles it at nothing.
    const [cost] = failed.costs;
    if (cost?.state !== "pending") throw new Error(`not pending: ${JSON.stringify(cost)}`);
    expect(await provider.cost.lookup(cost.lookup, { lastAttempt: false })).toMatchObject({ state: "known", usd: 0 });
  });

  it("sends a run the application pinned to a reseller to the gateway as well", async () => {
    gw.answer(({ method }) => (method === "POST" ? queued("task_6") : undefined));
    const { run } = runner();
    const first = expectState(await plan(run, "image", { prompt: "a fox" }, { mode: "upstream", upstream: "wavespeed" }), "send");
    await run.send(first.ticket, live());
    expect(tasksSent()).toHaveLength(1);
    expect(ws.seen).toEqual([]);
  });

  it("runs on the reseller as before when the deployment has no gateway key", async () => {
    ws.answer(({ method }) => (method === "POST" ? accepted("ws-1") : undefined));
    const { run } = runner({ WS_KEY: "ws-key" });
    const first = expectState(await plan(run, "image", { prompt: "a fox" }), "send");
    await run.send(first.ticket, live());
    expect(gw.seen).toEqual([]);
    expect(ws.seen.map((s) => s.path)).toEqual(["/vendor/image"]);
  });

  it("runs a user's own key on that reseller directly, never through the gateway", async () => {
    ws.answer(({ method }) => (method === "POST" ? accepted("ws-2") : undefined));
    const { run } = runner();
    const keys = accountKeys({ wavespeed: "user-ws" });
    const first = expectState(await plan(run, "image", { prompt: "a fox" }, { mode: "default" }, { keys }), "send");
    await run.send(first.ticket, { ...live(), keys });
    expect(tasksSent()).toEqual([]);
    expect(ws.seen[0]?.authorization).toBe("Bearer user-ws");
  });

  it.each([
    [404, "Model `image` does not exist", "model_not_found"],
    [402, "Insufficient balance: this task holds $0.10 and the available balance is $0.00", "insufficient_balance"],
  ])("fails a run the gateway refuses with %i as no upstream available, saying why", async (status, message, failure) => {
    gw.answer(({ method }) => (method === "POST" ? refused(status, message) : undefined));
    const { run } = runner();
    const first = expectState(await plan(run, "image", { prompt: "a fox" }), "send");
    const failed = expectState(await run.send(first.ticket, live()), "failed");
    expect(failed.reason).toBeInstanceOf(NoUpstreamAvailable);
    expect((failed.reason as NoUpstreamAvailable).reasons).toEqual([expect.objectContaining({ upstream: "orime", kind: "failed", failure })]);
    expect(ws.seen).toEqual([]);
  });

  it("fails a run the gateway refuses as bad input, in the gateway's words", async () => {
    gw.answer(({ method }) => (method === "POST" ? refused(400, "`ratio` must be one of 16:9, 1:1") : undefined));
    const { run } = runner();
    const first = expectState(await plan(run, "image", { prompt: "a fox", params: { ratio: "2:1" } }), "send");
    const failed = expectState(await run.send(first.ticket, live()), "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamRequestRejected);
    expect((failed.reason as UpstreamRequestRejected).message).toContain("`ratio` must be one of 16:9, 1:1");
    expect((failed.reason as UpstreamRequestRejected).upstreamError).toBe("`ratio` must be one of 16:9, 1:1");
  });

  it("uploads a reference through the gateway's step model and sends the run its reference", async () => {
    gw.answer(({ method, path, body }) => {
      const model = (body as { model?: string } | undefined)?.model;
      if (method === "POST" && model === "mureka-upload-reference") return queued("task_up");
      if (method === "POST" && model === "song") return queued("task_song");
      if (path === "/v1/tasks/task_up") return task("task_up", { status: "succeeded", outputs: [{ type: "value", value: "orf_00000000000000000000000000000001" }] });
      if (path === "/v1/tasks/task_song") return task("task_song", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/song.mp3", content_type: "audio/mpeg" }] });
      return undefined;
    });
    const { run } = runner();
    const { answer, kinds } = await driven(run, await plan(run, "song", { prompt: "a song", params: { song: "https://x.test/ref.mp3" } }), { bounds: live });
    expectState(answer, "done");
    expect(kinds).toEqual(["upload_reference", "generate"]);
    expect(tasksSent()).toEqual([
      { model: "mureka-upload-reference", input: { audio: "https://x.test/ref.mp3" } },
      { model: "song", input: { prompt: "a song", song: "orf_00000000000000000000000000000001" } },
    ]);
  });

  it("clones a voice on the gateway and speaks with the voice reference it answers", async () => {
    gw.answer(({ method, path, body }) => {
      const model = (body as { model?: string } | undefined)?.model;
      if (method === "POST" && model === "clone") return queued("task_voice");
      if (method === "POST" && model === "minimax-speech-2.8-hd") return queued("task_speak");
      if (path === "/v1/tasks/task_voice") return task("task_voice", { status: "succeeded", outputs: [{ type: "value", value: "orf_000000000000000000000000000000aa" }] });
      if (path === "/v1/tasks/task_speak") return task("task_speak", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/speech.mp3", content_type: "audio/mpeg" }] });
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "clone", { prompt: "hello", params: { audio: "https://x.test/voice.mp3" } }), { bounds: live });
    expect(expectState(answer, "done").outputs).toEqual([{ kind: "url", url: "https://gw.test/speech.mp3" }]);
    const [voice, speak] = tasksSent() as { model: string; input: Record<string, unknown> }[];
    expect(voice?.model).toBe("clone");
    expect(voice?.input).toMatchObject({ audio: "https://x.test/voice.mp3" });
    expect(typeof voice?.input.custom_voice_id).toBe("string");
    expect(speak).toEqual({ model: "minimax-speech-2.8-hd", input: { prompt: "hello", voice_id: "orf_000000000000000000000000000000aa" } });
  });

  it("speaks with the voice reference the clone answers, after any preview the clone returns first", async () => {
    gw.answer(({ method, path, body }) => {
      const model = (body as { model?: string } | undefined)?.model;
      if (method === "POST" && model === "clone") return queued("task_voice");
      if (method === "POST" && model === "minimax-speech-2.8-hd") return queued("task_speak");
      if (path === "/v1/tasks/task_voice") return task("task_voice", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/files/task_voice/0", content_type: "audio/mpeg" }, { type: "value", value: "orf_000000000000000000000000000000aa" }] });
      if (path === "/v1/tasks/task_speak") return task("task_speak", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/speech.mp3", content_type: "audio/mpeg" }] });
      return undefined;
    });
    const { run } = runner();
    await driven(run, await plan(run, "clone", { prompt: "hello", params: { audio: "https://x.test/voice.mp3" } }), { bounds: live });
    expect((tasksSent()[1] as { input: Record<string, unknown> }).input.voice_id).toBe("orf_000000000000000000000000000000aa");
  });

  it("fails a step whose task answers no reference", async () => {
    gw.answer(({ method, path, body }) => {
      const model = (body as { model?: string } | undefined)?.model;
      if (method === "POST" && model === "clone") return queued("task_voice");
      if (path === "/v1/tasks/task_voice") return task("task_voice", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/files/task_voice/0", content_type: "audio/mpeg" }] });
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "clone", { prompt: "hello", params: { audio: "https://x.test/voice.mp3" } }), { bounds: live });
    expect(answer.state).toBe("failed");
    expect(tasksSent()).toHaveLength(1);
  });

  it("retires a cached voice the vendor no longer has, in the vendor's words the gateway passes on", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_speak");
      if (path === "/v1/tasks/task_speak") return task("task_speak", { status: "failed", error: "Voice ID does not exist" });
      return undefined;
    });
    const { run } = runner();
    const clone: MediaClone = { upstream: "orime", kind: "voice", sourceKey: "sha-voice", upstreamId: "orf_000000000000000000000000000000bb" };
    const { answer } = await driven(run, await plan(run, "clone", { prompt: "hello", params: { audio: "https://x.test/voice.mp3" } }, { mode: "default" }, { sourceKeys: { "https://x.test/voice.mp3": "sha-voice" }, clones: [clone] }), { bounds: live });
    expect(expectState(answer, "failed").retiredClones).toEqual([clone]);
  });

  it("rigs a generated model through the gateway's rig model, by the model's link", async () => {
    gw.answer(({ method, path, body }) => {
      const model = (body as { model?: string } | undefined)?.model;
      if (method === "POST" && model === "tripo") return queued("task_3d");
      if (method === "POST" && model === "tripo-rig") return queued("task_rig");
      if (path === "/v1/tasks/task_3d") return task("task_3d", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/model.glb", content_type: "model/gltf-binary" }] });
      if (path === "/v1/tasks/task_rig") return task("task_rig", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/rigged.glb", content_type: "model/gltf-binary" }] });
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "tripo", { prompt: "a fox", params: { rig_skeleton: true } }), { bounds: live });
    expect(expectState(answer, "done").outputs.map((o) => (o.kind === "url" ? o.url : ""))).toEqual(["https://gw.test/rigged.glb"]);
    expect(tasksSent()[1]).toEqual({ model: "tripo-rig", input: { model: "https://gw.test/model.glb" } });
  });

  it("retires a cached voice the gateway answers is gone, so the next run clones it again", async () => {
    gw.answer(({ method }) => (method === "POST" ? { status: 410, body: { error: { code: 410, message: "The resource behind `orf_000000000000000000000000000000bb` is no longer available; create it again", metadata: { code: "ref_gone" } } } } : undefined));
    const { run } = runner();
    const clone: MediaClone = { upstream: "orime", kind: "voice", sourceKey: "sha-voice", upstreamId: "orf_000000000000000000000000000000bb" };
    const first = expectState(await plan(run, "clone", { prompt: "hello", params: { audio: "https://x.test/voice.mp3" } }, { mode: "default" }, { sourceKeys: { "https://x.test/voice.mp3": "sha-voice" }, clones: [clone] }), "send");
    expect(first.step.kind).toBe("speak");
    const failed = expectState(await run.send(first.ticket, live()), "failed");
    expect(failed.retiredClones).toEqual([clone]);
  });
});

describe("a value the gateway answers beside the files (inner#2410)", () => {
  const DRAFT_REF = "orf_0123456789abcdef0123456789abcdef";

  it("hands the files over as outputs and the value as a value, never as a link", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_draft");
      if (path === "/v1/tasks/task_draft") {
        return task("task_draft", { status: "succeeded", outputs: [
          { type: "file", url: "https://gw.test/files/task_draft/0", content_type: "video/mp4" },
          { type: "value", value: DRAFT_REF },
        ], cost_status: "settled", cost: 0.4, cost_source: "actual" });
      }
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox", params: { ratio: "16:9" } }), { bounds: live });
    const done = expectState(answer, "done") as Extract<MediaAnswer, { state: "done" }> & { values?: string[] };
    expect(done.outputs).toEqual([{ kind: "url", url: "https://gw.test/files/task_draft/0" }]);
    expect(done.values).toEqual([DRAFT_REF]);
  });

  it("answers no values for a task whose outputs are all files", async () => {
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_plain");
      if (path === "/v1/tasks/task_plain") return task("task_plain", { status: "succeeded", outputs: [{ type: "file", url: "https://gw.test/files/task_plain/0", content_type: "video/mp4" }] });
      return undefined;
    });
    const { run } = runner();
    const { answer } = await driven(run, await plan(run, "image", { prompt: "a fox" }), { bounds: live });
    const done = expectState(answer, "done") as Extract<MediaAnswer, { state: "done" }> & { values?: string[] };
    expect(done.outputs).toEqual([{ kind: "url", url: "https://gw.test/files/task_plain/0" }]);
    expect(done.values ?? []).toEqual([]);
  });
});
