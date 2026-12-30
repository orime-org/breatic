// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a reseller request-body sample is built from and checked against, shared by
 * scripts/provider-reseller-bodies.ts and reseller-body-fixture.test.ts.
 */

import type { MediaBinding, ProviderConfigInput } from "../../config/schema.js";
import { directKeys, shipped, type CatalogModel } from "../../config/__tests__/shipped.js";
import { rejectedInput, vendorRefusal } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { createMediaRunner } from "../runner.js";
import { driven, fakeUpstream, type Reply } from "./fake-upstream.js";

const config = shipped();
// A sample is one call, so no model carries the call that follows it: that one would have to be bound to the same upstreams.
const singles = Object.fromEntries(Object.entries(config.media.models).map(([name, { followed_by: _followed, ...model }]) => [name, model]));
const provider = createProvider({ config, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });

/**
 * Whether the model has a mode no source group asks material of: a binding that takes no material runs the model there.
 * @param model - The catalog model.
 * @returns True when one of its modes needs no material.
 */
export function hasPlainMode(model: CatalogModel): boolean {
  const grouped = new Set((model.source_groups ?? []).map((g) => g.mode));
  return ([] as string[]).concat(model.mode ?? []).some((mode) => !grouped.has(mode));
}

/** One sample run: our params and prompt, and the body the runner sent for the run's own call. */
export interface SampleRun {
  params: Record<string, unknown>;
  prompt: string;
  body: Record<string, unknown>;
}

/**
 * Whether the binding takes these params with this prompt.
 * @param model - Our model.
 * @param binding - The binding.
 * @param params - Our params.
 * @param prompt - The prompt.
 * @returns True when no limit, voice map or reject of the binding refuses them (on our gateway, no limit of the vendor).
 */
export async function takes(model: string, binding: MediaBinding, params: Record<string, unknown>, prompt: string): Promise<boolean> {
  const run = { params, prompt, durations: {}, placeholders: [], durationsMissing: [] };
  // Our gateway is refused a run by the model vendor's limits alone, as the runner refuses it there.
  if (binding.passthrough === true) return (await vendorRefusal(provider.pricingRules(model).rejects ?? [], run)) === undefined;
  return (await rejectedInput(provider.pricingRules(model), binding.upstream, run)) === undefined;
}

/** One request the runner sent for a sample run: the kind of step it served, the endpoint and the body as sent. */
export interface RunnerCall {
  kind: string;
  endpoint: string;
  body: Record<string, unknown>;
}

/** A file OpenRouter's stand-in makes. */
const OPENROUTER_FILE = "https://out.example/generate";

/**
 * What OpenRouter's stand-in answers: a video job that completes at once, an image or a speech link, music as one
 * streamed chunk of audio, and every generation settled at no cost.
 * @param req - The request.
 * @param req.method - Its method.
 * @param req.path - Its path.
 * @returns The answer, or undefined for a request OpenRouter's APIs do not take.
 */
function openRouterAnswer({ method, path }: { method: string; path: string }): Reply | undefined {
  if (method === "POST" && path === "/videos") return { status: 202, body: { id: "gen-vid-1", status: "pending" } };
  if (method === "GET" && path.startsWith("/videos/")) return { status: 200, body: { id: "gen-vid-1", status: "completed", urls: [OPENROUTER_FILE], usage: { cost: 0 } } };
  if (method === "POST" && path === "/images") return { status: 200, body: { data: [{ url: OPENROUTER_FILE }], usage: { cost: 0 } }, headers: { "x-generation-id": "gen-img-1" } };
  if (method === "POST" && path === "/audio/speech") return { status: 200, body: { url: OPENROUTER_FILE }, headers: { "x-generation-id": "gen-tts-1" } };
  if (method === "POST" && path === "/chat/completions") {
    const chunk = { id: "gen-music-1", choices: [{ delta: { audio: { data: Buffer.from("RIFF").toString("base64") } } }], usage: { cost: 0 } };
    return { status: 200, raw: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, contentType: "text/event-stream" };
  }
  if (method === "GET" && path === "/generation") return { status: 200, body: { data: { id: "g", total_cost: 0, native_tokens_prompt: 0, native_tokens_completion: 0 } } };
  return undefined;
}

/** A file our gateway's stand-in makes. */
const GATEWAY_FILE = "https://out.example/task";

/**
 * Our gateway's answers: every task taken, each finished at no cost; a task of a step that registers a resource (an
 * upload, a cloned vocal or voice) answers the reference the gateway gives it, any other task a file. It publishes no
 * prices.
 * @param model - Our model, whose own call is a voice clone when its binding reuses it.
 * @param binding - The model's binding on the gateway.
 * @returns The answer for each request.
 */
function gatewayAnswers(model: string, binding: MediaBinding): (req: { method: string; path: string; body: unknown }) => Reply | undefined {
  const registers = new Set([...(binding.extra_steps ?? []).filter((s) => s.at === "before").map((s) => s.endpoint), ...(binding.reused_by === undefined ? [] : [model])]);
  const tasks: string[] = [];
  return ({ method, path, body }) => {
    if (method === "GET" && path === "/pricing") return { status: 200, body: { version: "v", data: [] } };
    if (method === "POST" && path === "/tasks") {
      tasks.push(String((body as { model?: unknown }).model));
      return { status: 202, body: { id: `task_${tasks.length}` } };
    }
    const asked = /^\/tasks\/task_(\d+)$/.exec(path);
    if (method !== "GET" || asked === null) return undefined;
    const reference = registers.has(tasks[Number(asked[1]) - 1]!);
    const outputs = reference ? [{ type: "value", value: `orf_${asked[1]!.padStart(32, "0")}` }] : [{ type: "file", url: GATEWAY_FILE }];
    return { status: 200, body: { status: "succeeded", outputs, cost_status: "settled", cost: 0 } };
  };
}

/**
 * Run a sample through the runner against a loopback stand-in for the binding's upstream, the binding as the model's only
 * one, and record every request it sent.
 * @param model - Our model.
 * @param binding - The binding.
 * @param run - The sample run.
 * @returns The calls, in the order the runner sent them.
 * @throws {Error} When the run fails.
 */
export async function runnerCalls(model: string, binding: MediaBinding, run: Pick<SampleRun, "params" | "prompt">): Promise<RunnerCall[]> {
  const fake = await fakeUpstream();
  try {
    const pending: { kind: string }[] = [];
    // The samples cover OpenRouter and our gateway, whose bindings are generated from the resellers' when the
    // configuration is read; the gateway's key here only sends the run to it.
    const gateway = binding.passthrough === true;
    fake.answer(gateway ? gatewayAnswers(model, binding) : openRouterAnswer);
    const upstreams = { ...config.upstreams, [binding.upstream]: { ...config.upstreams[binding.upstream]!, base_url: fake.url } };
    const only: ProviderConfigInput = gateway
      ? { ...config, upstreams }
      : { ...config, upstreams, media: { models: { ...singles, [model]: { ...singles[model]!, upstreams: [{ ...binding, weight: 0 }] } } } };
    const keyOf = gateway ? (name: string): string | undefined => (name === config.upstreams[binding.upstream]!.key_env ? "gateway" : directKeys(name)) : directKeys;
    const runner = createMediaRunner(createProvider({ config: only, keyOf, llmMaxRetries: 0, cleanText: (t) => t }), { mediaLimits: { maxMediaBytes: 1_000_000 }, pollIntervalMs: 0 });
    const planned = await runner.plan(model, run, { mode: "upstream", upstream: binding.upstream }, { idempotencyKey: "Sample", sourceKeys: {}, clones: [], durations: {} });
    const { answer } = await driven(runner, planned, {
      bounds: () => ({ deadlineAt: Date.now() + 10_000 }),
      beforeSend: (step) => {
        pending.push({ kind: step });
      },
    });
    if (answer.state === "failed") throw answer.reason;
    if (answer.state !== "done") throw new Error(`${model} on ${binding.upstream}: the sample run did not finish`);
    const posts = fake.seen.filter((s) => s.method === "POST");
    return posts.map((s, i) => {
      const body = s.body as Record<string, unknown>;
      return { kind: pending[i]!.kind, endpoint: String(body.model), body };
    });
  } finally {
    await fake.close();
  }
}

/** An extra step of a sample, on the first run that makes it (`run`, an index into the runs), as the runner sent it. */
export interface SampleStep {
  kind: string;
  endpoint: string;
  run: number;
  body: Record<string, unknown>;
}

/**
 * The bodies the runner sends for a binding's sample runs: each run's own call (the voice call of a binding with
 * `reused_by`, the generate call otherwise) as the run's body, and each other step once, on the first run that makes it.
 * @param model - Our model.
 * @param binding - The binding.
 * @param runs - The sample runs.
 * @returns The runs with their bodies, and the steps.
 * @throws {Error} When a run fails, or the runner sends no call of its own.
 */
export async function sampledCalls(model: string, binding: MediaBinding, runs: readonly Pick<SampleRun, "params" | "prompt">[]): Promise<{ runs: SampleRun[]; steps: SampleStep[] }> {
  const own = binding.reused_by === undefined ? "generate" : "voice";
  const samples: SampleRun[] = [];
  const steps: SampleStep[] = [];
  for (const [index, run] of runs.entries()) {
    const calls = await runnerCalls(model, binding, run);
    const body = calls.find((c) => c.kind === own)?.body;
    if (body === undefined) throw new Error(`${model} on ${binding.upstream}: the runner sent no ${own} call for ${JSON.stringify(run.params)}`);
    samples.push({ params: run.params, prompt: run.prompt, body });
    for (const call of calls.filter((c) => c.kind !== own)) if (!steps.some((s) => s.kind === call.kind)) steps.push({ ...call, run: index });
  }
  return { runs: samples, steps };
}
