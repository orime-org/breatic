// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderConfigInput } from "../../../config/schema.js";
import { UpstreamTaskFailed, type UpstreamRequestRejected } from "../../../errors.js";
import { NoAnswer } from "../../../http/errors.js";
import { createProvider } from "../../../provider.js";
import { createMediaRunner, type MediaAnswer, type MediaRunner } from "../../runner.js";
import { driven, fakeUpstream, type FakeUpstream, type Reply } from "../../__tests__/fake-upstream.js";

const pricing = { kind: "formula", base_price: 100_000, formula: "", discount_rate: 100 };

let gw: FakeUpstream;

beforeEach(async () => {
  gw = await fakeUpstream();
});

afterEach(async () => {
  await gw.close();
});

/**
 * The configuration: the gateway, exclusive, over a reseller's image binding and a song with an upload step.
 * @returns The raw configuration.
 */
function config(): ProviderConfigInput {
  return {
    upstreams: {
      orime: { kind: "orime", base_url: `${gw.url}/v1`, key_env: "ORIME_API_KEY", exclusive: true },
      wavespeed: { kind: "wavespeed", base_url: "https://ws.example", key_env: "WS_KEY" },
    },
    media: {
      models: {
        image: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/image", prompt_field: "prompt", pricing }] },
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
      },
    },
  };
}

/**
 * A runner over the fake gateway.
 * @returns The runner.
 */
function runner(): MediaRunner {
  const provider = createProvider({ config: config(), keyOf: (name) => ({ ORIME_API_KEY: "og-key" } as Record<string, string>)[name], llmMaxRetries: 0, cleanText: (t) => t });
  return createMediaRunner(provider, { mediaLimits: { maxMediaBytes: 2_000 }, pollIntervalMs: 0 });
}

const live = (): { deadlineAt: number } => ({ deadlineAt: Date.now() + 60_000 });
const options = { idempotencyKey: "task-1", sourceKeys: {}, clones: [], durations: {} };
const queued = (id: string): Reply => ({ status: 202, body: { id, status: "queued" } });

/**
 * Plan a run.
 * @param r - The runner.
 * @param model - The model.
 * @param params - Our params.
 * @returns The plan's answer.
 */
const plan = (r: MediaRunner, model: string, params: Record<string, unknown> = {}): Promise<MediaAnswer> => r.plan(model, { prompt: "a fox", params }, { mode: "default" }, options);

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

describe("the gateway's answers a run cannot use (inner#2339)", () => {
  it("treats a taken task whose answer names no task as an answer lost after it was billed", async () => {
    gw.answer(() => ({ status: 202, body: { status: "queued" } }));
    const r = runner();
    const first = expectState(await plan(r, "image"), "send");
    const failed = expectState(await r.send(first.ticket, live()), "failed");
    expect(failed.reason).toBeInstanceOf(NoAnswer);
    expect(failed.costs).toEqual([expect.objectContaining({ state: "missing" })]);
  });

  it("asks again about a task whose view it cannot read", async () => {
    gw.answer(({ method }) => (method === "POST" ? queued("task_1") : { status: 200, body: [1] }));
    const r = runner();
    const first = expectState(await plan(r, "image"), "send");
    const sent = expectState(await r.send(first.ticket, live()), "running");
    expectState(await r.poll(sent.ticket, live()), "running");
  });

  it("fails a task the gateway failed without words, saying none", async () => {
    gw.answer(({ method }) => (method === "POST" ? queued("task_2") : { status: 200, body: { id: "task_2", status: "failed", cost_status: "pending" } }));
    const r = runner();
    const { answer } = await driven(r, await plan(r, "image"), { bounds: live });
    const failed = expectState(answer, "failed");
    expect(failed.reason).toBeInstanceOf(UpstreamTaskFailed);
    expect((failed.reason as UpstreamTaskFailed).upstreamError).toBeUndefined();
  });

  it("tells a content refusal from any other failure, after acceptance and at submit (inner#2417)", async () => {
    const r = runner();
    const reasonOf = async (reply: Reply, submit = false): Promise<unknown> => {
      gw.answer(({ method }) => (method === "POST" && !submit ? queued("task_c") : reply));
      const { answer } = await driven(r, await plan(r, "image"), { bounds: live });
      return (expectState(answer, "failed").reason as UpstreamTaskFailed | UpstreamRequestRejected).reason;
    };
    const view = (extra: object): Reply => ({ status: 200, body: { id: "task_c", status: "failed", error: "InputTextSensitiveContentDetected", cost_status: "settled", cost: 0, ...extra } });
    expect(await reasonOf(view({ error_type: "content_policy_violation" }))).toBe("content_blocked");
    expect(await reasonOf(view({}))).toBeUndefined();
    const refused = (error_type?: string): Reply => ({ status: 403, body: { error: { code: 403, message: "no", ...(error_type === undefined ? {} : { metadata: { error_type } }) } } });
    expect(await reasonOf(refused("content_policy_violation"), true)).toBe("content_blocked");
    expect(await reasonOf(refused("refusal"), true)).toBe("content_blocked");
    expect(await reasonOf(refused(), true)).toBeUndefined();
  });

  it("hands over a refused task's answer as it stands when it holds no message", async () => {
    gw.answer(() => ({ status: 400, body: { error: { code: "bad_input" } } }));
    const r = runner();
    const first = expectState(await plan(r, "image"), "send");
    const failed = expectState(await r.send(first.ticket, live()), "failed");
    expect((failed.reason as UpstreamRequestRejected).upstreamError).toBe('{"error":{"code":"bad_input"}}');
  });

  it("fails a task that succeeded with no output", async () => {
    gw.answer(({ method }) => (method === "POST" ? queued("task_3") : { status: 200, body: { id: "task_3", status: "succeeded", cost_status: "pending" } }));
    const r = runner();
    const { answer } = await driven(r, await plan(r, "image"), { bounds: live });
    expect(expectState(answer, "failed").reason.message).toBe("The upstream answered no output url");
  });

  it("fails an upload the gateway answered no reference for", async () => {
    gw.answer(({ method }) => (method === "POST" ? queued("task_4") : { status: 200, body: { id: "task_4", status: "succeeded", outputs: [], cost_status: "pending" } }));
    const r = runner();
    const { answer } = await driven(r, await plan(r, "song", { song: "https://x.example/ref.mp3" }), { bounds: live });
    expect(expectState(answer, "failed").reason.message).toBe("The gateway answered no reference");
  });

  it.each([
    ["refused", { status: 500, body: { error: { code: 500, message: "boom" } } }, "billing_query_rejected"],
    ["unreadable", { status: 200, body: [1] }, "billing_query_unreadable"],
  ])("leaves a cost missing when reading it is %s", async (_case, billing, reason) => {
    let reads = 0;
    gw.answer(({ method, path }) => {
      if (method === "POST") return queued("task_5");
      if (path !== "/v1/tasks/task_5") return undefined;
      reads += 1;
      return reads === 1 ? { status: 200, body: { id: "task_5", status: "succeeded", outputs: [{ type: "file", url: "https://gw.example/f", content_type: "image/png" }], cost_status: "pending" } } : billing;
    });
    const r = runner();
    const { answer } = await driven(r, await plan(r, "image"), { bounds: live });
    expect(expectState(answer, "done").costs).toEqual([expect.objectContaining({ state: "missing", reason })]);
  });
});
