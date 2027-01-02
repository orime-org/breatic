// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Syncs the provider configuration with what each upstream publishes
 * (inner#1775). Run from the repository root with `pnpm provider:prices`,
 * the keys of the upstreams the configuration binds in the environment
 * (each upstream's `key_env` in `config/provider/upstreams.yaml`), read from
 * the repository root's `.env` the way the services read it; a key already in
 * the environment wins.
 *
 * For every bound model and extra-step endpoint of every media upstream it
 * writes the input schema snapshot to
 * `packages/provider/test/fixtures/upstream-schemas/<upstream>/<endpoint>.json`,
 * which `bindings-match-upstream-schema.test.ts` checks the bindings against.
 * Each OpenRouter binding's formula is written by hand from the price
 * OpenRouter states. That price is stored under
 * `packages/provider/test/fixtures/upstream-prices/openrouter/<endpoint>.json`
 * the first time it is seen; a fact that changed later is a problem and is not
 * overwritten (`priceFactDrift`), so it is reported until the formula is
 * rewritten by hand and the stored fact updated with it.
 * WaveSpeed: lists where the binding's price for a run differs from what
 * WaveSpeed's `/model/price` charges for it (`discounted_price`), without
 * rewriting it. The runs (`sampleRuns`) carry real clips, since many of its
 * prices follow the clips' seconds, and cover every setting the catalog offers.
 * OpenRouter media (inner#2160), read from its public endpoints without a key: each binding's snapshot is the
 * request schema of the binding's API in OpenRouter's OpenAPI document (`openapi.json`), narrowed to what the model
 * states it takes (an image model's `supported_parameters` at its cheapest endpoint in
 * `GET /images/models/{id}/endpoints`, a video model's `supported_*` fields in `GET /videos/models`, a speech model's
 * at its cheapest endpoint in `GET /audio/speech/models/{id}`, a music model's chat request), each of the endpoint's
 * `allowed_passthrough_parameters` added under `provider.options.<slug>`, and without the fields the adapter writes
 * itself (`model`, and a music call's `messages`, which carry the binding's prompt field, `stream` and `modalities`). The price fact is the
 * cheapest standard endpoint's price and its `provider_slug` (a video binding's `provider.only`): an image's
 * `pricing`, a video's `pricing_skus` with the endpoint's `discount` from `GET /models/{id}/endpoints`, a speech or
 * music model's token prices there; a model whose prices there are all 0 states its price only in its description,
 * whose sentences naming a dollar amount are the fact. Endpoints that state different prices are printed.
 * OpenRouter: after the media upstreams, writes `openrouter_prices` in
 * `config/provider/llm.yaml`, OpenRouter's token prices for every model with a
 * direct price there: the cheapest standard-tier endpoint OpenRouter lists for
 * the model (its public endpoints list, no key) at the model's levels
 * (`openRouterLevels`), or among its pinned providers at any level when pinned
 * (the endpoints its every call is held to), the one a cheapest LLM call tries first, so such a
 * call ranks OpenRouter beside the direct upstream. Beside them it writes `openrouter_states_quantization`, the
 * models one of whose endpoints states a level, priced or not, and stamps
 * `openrouter_prices_at` with the moment they were read; it names each
 * direct price whose off-peak holidays list no date in the current year (from 1 December, the next).
 *
 * Every problem (a model the upstream no longer has, a changed price fact) is listed at the
 * end and makes the run exit non-zero; whatever could be synced is written
 * first. The WaveSpeed price differences are only printed.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "yaml";
import { eachModelOf } from "../packages/provider/src/config/__tests__/each-model.js";
import { modelIdOf, parseProviderConfig, type ProviderConfigInput } from "../packages/provider/src/config/schema.js";
import { openRouterLevels } from "../packages/provider/src/llm/upstreams/openrouter.js";
import { snapshotOf, type SchemaSnapshot } from "../packages/provider/src/config/upstream-schema.js";
import { buildBody } from "../packages/provider/src/media/body.js";
import { assess } from "../packages/provider/src/pricing/estimate.js";
import { createProvider } from "../packages/provider/src/provider.js";
import type { CatalogGate, CatalogModel } from "../packages/provider/src/config/__tests__/shipped.js";
import type { MediaBinding } from "../packages/provider/src/config/schema.js";
import { syncedLlmYaml } from "./provider-llm-prices.mjs";
import { priceFactDrift, statedPrice } from "./provider-price-drift.mjs";

// The test helpers read `__dirname`, which only a CommonJS load of them has.
const { catalog, coveredValues, gateHolds, resolvedParams } = createRequire(import.meta.url)("../packages/provider/src/config/__tests__/shipped.ts") as typeof import("../packages/provider/src/config/__tests__/shipped.js");

interface Pricing { kind: "formula"; base_price: number; formula: string; discount_rate: number }
interface Binding {
  upstream: string;
  model_id: string;
  /** The upstream's model for each value of the model's switch param. */
  model_id_by?: Record<string, string>;
  /** Which of OpenRouter's generation APIs serves an OpenRouter binding. */
  api?: OpenRouterApi;
  prompt_field?: string;
  params?: Record<string, { field: string; item_fields?: Record<string, { field: string }> }>;
  extra_steps?: { endpoint: string; pricing?: Pricing }[];
  pricing: Pricing;
}
interface Upstream { kind: string; key_env: string }

const ROOT = resolve(import.meta.dirname, "..");
const ENV = resolve(ROOT, ".env");
if (existsSync(ENV)) process.loadEnvFile(ENV);
const SNAPSHOTS = resolve(ROOT, "packages/provider/test/fixtures/upstream-schemas");
const PRICES = resolve(ROOT, "packages/provider/test/fixtures/upstream-prices");
const MODALITIES = ["image", "video", "audio", "tts", "three_d"] as const;
/** Our catalog's models by name, read once. */
const catalogModels = new Map(catalog().models.map((m) => [m.name, m]));

const WAVESPEED = "https://api.wavespeed.ai/api/v3";
const OPENROUTER_API = "https://openrouter.ai/api/v1";
const OPENROUTER_MODELS = `${OPENROUTER_API}/models`;
const OPENROUTER_OPENAPI = "https://openrouter.ai/openapi.json";
const LLM = resolve(ROOT, "config/provider/llm.yaml");

/** The prompt of a default run. */
const SAMPLE_PROMPT = "a red fox running through fresh snow at dawn";

/** A public sample of each kind of source and, for a clip, its seconds. */
const SAMPLES: Readonly<Record<string, { url: string; seconds?: number }>> = {
  image: { url: "https://download.samplelib.com/jpeg/sample-city-park-400x300.jpg" },
  // Short, so that a price with a floor on the clip's seconds against the output's shows it.
  video: { url: "https://download.samplelib.com/mp4/sample-5s.mp4", seconds: 5.758549 },
  audio: { url: "https://download.samplelib.com/mp3/sample-12s.mp3", seconds: 12.782585 },
};
/** How many prices are asked for at once. */
const PRICE_REQUESTS = 8;

const problems: string[] = [];

/**
 * Read a yaml file under the repository root.
 * @param path - The path.
 * @returns Its content.
 */
function yaml<T>(path: string): T {
  return parse(readFileSync(resolve(ROOT, path), "utf8")) as T;
}

/**
 * Write a JSON file, creating its directory.
 * @param path - The absolute path.
 * @param content - The content.
 */
function writeJson(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`);
}

/** How often a rate-limited request is asked again before the run gives up. */
const RATE_LIMIT_RETRIES = 6;

/**
 * One upstream answer as JSON; a 429 is asked again after the upstream's Retry-After, or a doubling wait.
 * @param url - The address.
 * @param init - The request.
 * @param options - How to read the answer.
 * @param options.absentOn404 - Whether a 404 means "not listed" and gives undefined rather than an error.
 * @returns The answer; undefined on a 404 when `absentOn404` is set.
 * @throws {Error} When the upstream does not answer 2xx (or 404 with `absentOn404`).
 */
async function json(url: string, init: RequestInit = {}, { absentOn404 = false }: { absentOn404?: boolean } = {}): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
      await sleep((Number(res.headers.get("retry-after")) || 2 ** attempt * 2) * 1000);
      continue;
    }
    if (res.status === 404 && absentOn404) return undefined;
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url} answered ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as unknown;
  }
}

/**
 * Walk a path into a JSON value.
 * @param value - The value.
 * @param keys - The keys.
 * @returns What is there, or undefined.
 */
function at(value: unknown, ...keys: string[]): unknown {
  return keys.reduce<unknown>((v, key) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[key] : undefined), value);
}

/**
 * Write one endpoint's snapshot.
 * @param upstream - The upstream's name.
 * @param endpoint - The model id or step endpoint.
 * @param snapshot - The snapshot.
 */
function writeSnapshot(upstream: string, endpoint: string, snapshot: SchemaSnapshot): void {
  writeJson(resolve(SNAPSHOTS, upstream, `${endpoint}.json`), snapshot);
}

const upstreams = yaml<{ upstreams: Record<string, Upstream> }>("config/provider/upstreams.yaml").upstreams;
const mediaModels = MODALITIES.map((m) => yaml<{ models: Record<string, { upstreams: Binding[] }> }>(`config/provider/media/${m}.yaml`).models);

/**
 * Every binding of a catalog model, and a copy of it for each model its switch sends runs to (`copy`), whose schema
 * and price fact are synced like any model's; a retired model's bindings only finish runs opened on it.
 */
const bindings = mediaModels.flatMap((models) =>
  Object.entries(models).filter(([model]) => catalogModels.has(model)).flatMap(([model, { upstreams: list }]) =>
    list.flatMap((written) => eachModelOf(written).map((binding, i) => ({ model, binding, copy: i > 0 })))));

/**
 * The key of an upstream, or undefined after recording that it is missing.
 * @param upstream - The upstream's name.
 * @returns The key.
 */
function keyOf(upstream: string): string | undefined {
  const name = upstreams[upstream]?.key_env;
  const key = name === undefined ? undefined : process.env[name];
  if (key === undefined || key === "") problems.push(`${upstream}: ${name ?? "no key_env"} is not set; its models were not synced`);
  return key === "" ? undefined : key;
}

/**
 * Sync the WaveSpeed bindings: snapshots and the live price differences.
 * @param upstream - The upstream's name.
 * @param list - Its bindings.
 */
async function syncWaveSpeed(upstream: string, list: typeof bindings): Promise<void> {
  const key = keyOf(upstream);
  if (key === undefined) return;
  const headers = { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  const models = at(await json(`${WAVESPEED}/models`, { headers }), "data") as { model_id: string; base_price: number; api_schema?: { api_schemas?: { type: string; request_schema?: unknown }[] } }[];
  const byId = new Map(models.map((m) => [m.model_id, m]));
  let written = 0;
  for (const { model, binding } of list) {
    for (const endpoint of [binding.model_id, ...(binding.extra_steps ?? []).map((s) => s.endpoint)]) {
      const schema = byId.get(endpoint)?.api_schema?.api_schemas?.find((s) => s.type === "model_run")?.request_schema;
      if (schema === undefined) {
        problems.push(`${model}: WaveSpeed lists no model ${endpoint}`);
        continue;
      }
      writeSnapshot(upstream, endpoint, snapshotOf(schema, { root: schema, source: `${WAVESPEED}/models` }));
      written += 1;
    }
  }
  process.stdout.write(`${upstream}: ${written} schema snapshots written\n`);

  // The binding's price for each sample run against what WaveSpeed charges for it; listed, never rewritten. A step after
  // the model is a call of its own with a price of its own, and so is a call that follows on another model (inner#1696),
  // so the bindings are priced without either.
  const media = Object.fromEntries(mediaModels.flatMap((m) => Object.entries(m)).map(([model, entry]) =>
    [model, { ...entry, followed_by: undefined, upstreams: entry.upstreams.map((b) => ({ ...b, extra_steps: undefined })) }])) as unknown as ProviderConfigInput["media"]["models"];
  const provider = createProvider({ config: { upstreams: upstreams as ProviderConfigInput["upstreams"], media: { models: media } }, keyOf: () => "k", llmMaxRetries: 0, cleanText: (t) => t });
  // A copy's price is a branch of the binding's formula, which the runs of its switch's values price.
  const runs = [...new Set(list.map(({ model }) => model))].flatMap((model) => {
    const binding = provider.config.models[model]?.find((b) => b.upstream === upstream);
    return binding === undefined ? [] : sampleRuns(catalogModels.get(model)!, binding).map((params) => ({ model, binding, params }));
  });
  const differences: string[] = [];
  let priced = 0;
  const queue = runs.values();
  await Promise.all(Array.from({ length: PRICE_REQUESTS }, async () => {
    for (const { model, binding, params } of queue) {
      const promptWhen = catalogModels.get(model)!.prompt_when as CatalogGate | undefined;
      const sample = binding.prompt_field === undefined || (promptWhen !== undefined && !gateHolds(promptWhen, params)) ? "" : SAMPLE_PROMPT;
      const priceOf = (text: string): ReturnType<typeof assess> =>
        assess(provider.pricingRules(model), upstream, { params, prompt: text, durations: clipSeconds(params), placeholders: [], durationsMissing: [] });
      // A run WaveSpeed takes only without a prompt is priced without one.
      const asked = await priceOf(sample);
      const prompt = asked !== undefined && "refusals" in asked ? "" : sample;
      const read = prompt === sample ? asked : await priceOf(prompt);
      if (read === undefined || "refusals" in read) continue;
      priced += 1;
      const inputs = buildBody(binding, { params, prompt });
      const modelId = modelIdOf(binding, params);
      let live: number | string;
      try {
        live = statedPrice(await json(`${WAVESPEED}/model/price`, { method: "POST", headers, body: JSON.stringify({ model_id: modelId, inputs }) }));
      } catch (error) {
        live = `not priced (${(error as Error).message.slice(0, 120)})`;
      }
      if (typeof live !== "number" || Math.abs(read.estimate.usd - live) > 1e-6) differences.push(`${model} ${modelId} ${JSON.stringify(inputs)}: WaveSpeed ${live}, binding ${read.estimate.usd}`);
    }
  }));
  process.stdout.write(`${upstream}: ${differences.length} of ${priced} runs priced differently from what WaveSpeed charges\n${differences.sort().map((d) => `  ${d}\n`).join("")}`);
}

/** The param of the catalog, as far as a sample run reads it. */
interface SampledParam { accepts?: string; values?: unknown[]; type?: string; min_items?: number; optional?: boolean; remote_source?: string; fill?: string; default?: unknown; when?: CatalogGate }

/**
 * The runs whose price is compared: with each set of sources (the ones the model requires, then each other source beside
 * them), each length at each resolution; and with the required sources, each value of every other param.
 * @param model - The catalog model.
 * @param binding - Its binding.
 * @returns The runs' params, each run once.
 */
function sampleRuns(model: CatalogModel, binding: MediaBinding): Record<string, unknown>[] {
  const params = Object.entries(model.params as Record<string, SampledParam>);
  const isSource = (p: SampledParam | undefined): p is SampledParam & { accepts: string } => p?.accepts !== undefined && SAMPLES[p.accepts] !== undefined;
  const sample = (p: SampledParam & { accepts: string }): unknown => (p.type === "list" ? Array<string>(Math.max(1, p.min_items ?? 1)).fill(SAMPLES[p.accepts]!.url) : SAMPLES[p.accepts]!.url);
  const base: Record<string, unknown> = {};
  for (const [name, p] of params) {
    if (isSource(p)) {
      if (p.optional !== true) base[name] = sample(p);
    } else if (p.default === undefined || p.default === null) {
      if (p.fill === "editor") base[name] = SAMPLE_PROMPT;
      else if (p.remote_source !== undefined) base[name] = coveredValues(name, p, binding)[0];
    }
  }
  const byName = Object.fromEntries(params);
  const group = model.source_groups?.[0]?.any_of ?? [];
  const seeded = group.some((name) => base[name] !== undefined) ? undefined : byName[group[0] ?? ""];
  if (isSource(seeded)) base[group[0]!] = sample(seeded);

  const values = (name: string): unknown[] => (byName[name] === undefined ? [] : coveredValues(name, byName[name], binding));
  const size = byName.target_resolution === undefined ? "resolution" : "target_resolution";
  const runs: Record<string, unknown>[] = [];
  const settings = [{}, ...(binding.switch_param === undefined ? [] : values(binding.switch_param).map((value) => ({ [binding.switch_param!]: value })))];
  const sources = [{}, ...params.flatMap(([name, p]) => (isSource(p) && base[name] === undefined ? [{ [name]: sample(p) }] : []))];
  for (const setting of settings) {
    for (const source of sources) {
      for (const duration of [undefined, ...values("duration")]) {
        for (const resolution of [undefined, ...values(size)]) runs.push({ ...base, ...source, ...setting, duration, [size]: resolution });
      }
    }
  }
  for (const [name, p] of params) {
    if (isSource(p) || p.remote_source !== undefined || ["duration", size, binding.switch_param].includes(name)) continue;
    for (const value of values(name)) runs.push({ ...base, ...(p.when?.flag_on === undefined ? {} : { [p.when.flag_on]: true }), ...p.when?.equals, [name]: value });
  }
  const resolved = runs.map((given) => resolvedParams(model, given));
  return [...new Map(resolved.map((run) => [JSON.stringify(run), run])).values()];
}

/**
 * The clip lengths of a sample run's sources.
 * @param params - The run's params.
 * @returns The seconds of each clip, by param.
 */
function clipSeconds(params: Readonly<Record<string, unknown>>): Record<string, number[]> {
  const secondsOf = new Map(Object.values(SAMPLES).map((s) => [s.url, s.seconds]));
  return Object.fromEntries(Object.entries(params).map(([name, value]): [string, number[]] =>
    [name, (Array.isArray(value) ? value : [value]).flatMap((url) => secondsOf.get(url as string) ?? [])]).filter(([, seconds]) => seconds.length > 0));
}

/**
 * Compare an endpoint's stored price fact with the one its upstream states now: store it the first
 * time, record a problem when it changed.
 * @param upstream - The upstream's name.
 * @param endpoint - The model id or step endpoint.
 * @param label - The model, endpoint and upstream, for the problem.
 * @param stored - The file's content when the price is first stored: its source and the price.
 */
function priceFactKept(upstream: string, endpoint: string, label: string, stored: { source: string; price: unknown }): void {
  const file = resolve(PRICES, upstream, `${endpoint}.json`);
  const before = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { price?: unknown }).price : undefined;
  const drift = priceFactDrift(before, stored.price, label);
  if (drift.store) writeJson(file, stored);
  if (drift.problem !== undefined) problems.push(drift.problem);
}

/** One of OpenRouter's generation APIs, as a binding names it. */
type OpenRouterApi = "video" | "image" | "speech" | "music";

/** The request schema of each API in OpenRouter's OpenAPI document. */
const OPENROUTER_REQUESTS: Readonly<Record<OpenRouterApi, string>> = { image: "ImageGenerationRequest", video: "VideoGenerationRequest", speech: "SpeechRequest", music: "ChatRequest" };

/** How a model states one generation param it takes: its values, its range, or only that it takes it. */
interface StatedParam { type: string; values?: unknown[]; min?: number; max?: number }

/** One endpoint of an image or speech model, as far as the sync reads it. */
interface MediaEndpoint { provider_slug: string; pricing?: unknown; supported_parameters?: Record<string, StatedParam>; output_modalities?: { supported_parameters?: Record<string, StatedParam> }[]; allowed_passthrough_parameters?: string[] }

/** One endpoint of `GET /models/{id}/endpoints`, as far as the sync reads it. */
interface ModelEndpoint { tag: string; service_tier?: unknown; pricing: Record<string, unknown> }

/**
 * A snapshot narrowed to the generation params a model states: a param OpenRouter's API has that the model does not
 * state is removed with its sub-fields, a stated one takes the model's values or range, the provider options of every
 * other endpoint are removed, and each passthrough param of the endpoint is added under `provider.options.<slug>`,
 * whose shape OpenRouter does not state.
 * @param snapshot - The API's request schema, reduced.
 * @param generation - Every generation param of the API, as any of its models may state it.
 * @param stated - What this model states.
 * @param passthrough - The endpoint's slug and its passthrough params.
 * @param passthrough.slug - The endpoint's provider slug.
 * @param passthrough.params - Its passthrough params.
 * @returns The narrowed snapshot.
 */
function narrowed(snapshot: SchemaSnapshot, generation: ReadonlySet<string>, stated: Readonly<Record<string, StatedParam>>, passthrough: { slug: string; params: readonly string[] }): SchemaSnapshot {
  const fields = { ...snapshot.fields };
  for (const name of generation) {
    const param = stated[name];
    if (param === undefined) {
      for (const path of Object.keys(fields)) if (path === name || path.startsWith(`${name}.`)) delete fields[path];
      continue;
    }
    fields[name] = (fields[name] ?? []).map((leaf) => {
      if (param.values !== undefined) return { ...leaf, enum: param.values };
      if (param.min === undefined && param.max === undefined) return leaf;
      return leaf.type === "array" ? { ...leaf, minItems: param.min, maxItems: param.max } : { ...leaf, minimum: param.min, maximum: param.max };
    });
  }
  // OpenRouter forwards only the options of the endpoint a call is routed to.
  for (const path of Object.keys(fields)) if (path.startsWith("provider.options.") && !`${path}.`.startsWith(`provider.options.${passthrough.slug}.`)) delete fields[path];
  if (passthrough.params.length > 0) {
    fields[`provider.options.${passthrough.slug}`] = [{ type: "object" }];
    for (const param of passthrough.params) fields[`provider.options.${passthrough.slug}.${param}`] = [{ type: "any" }];
  }
  const sorted = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { ...snapshot, fields: sorted, required: snapshot.required.filter((field) => field !== "model") };
}

/**
 * The frame types a video model states set on its frame images, and the generation params it states as a model of
 * the image or speech APIs would: its values, or only that it takes them.
 * @param model - The model in `GET /videos/models`.
 * @returns The params, by request field.
 */
function videoParams(model: Record<string, unknown>): Record<string, StatedParam> {
  const out: Record<string, StatedParam> = {};
  const lists: Readonly<Record<string, string>> = { resolution: "supported_resolutions", aspect_ratio: "supported_aspect_ratios", duration: "supported_durations", size: "supported_sizes" };
  for (const [field, key] of Object.entries(lists)) {
    const values = model[key];
    if (Array.isArray(values) && values.length > 0) out[field] = { type: "enum", values };
  }
  const frames = model.supported_frame_images;
  if (Array.isArray(frames) && frames.length > 0) {
    out.frame_images = { type: "list" };
    out["frame_images.frame_type"] = { type: "enum", values: frames };
  }
  for (const flag of ["generate_audio", "seed", "creativity", "upscale_factor"]) if (model[flag] !== null && model[flag] !== false) out[flag] = { type: "boolean" };
  return out;
}

/**
 * A video snapshot narrowed to what the model states, the frame types it takes set on each frame image.
 * @param snapshot - The Video API's request schema, reduced.
 * @param model - The model in `GET /videos/models`.
 * @param slug - The endpoint it is held to.
 * @returns The narrowed snapshot.
 */
function videoSnapshot(snapshot: SchemaSnapshot, model: Record<string, unknown>, slug: string): SchemaSnapshot {
  const stated = videoParams(model);
  const generation = new Set(["resolution", "aspect_ratio", "duration", "size", "frame_images", "generate_audio", "seed", "creativity", "upscale_factor"]);
  const passthrough = Array.isArray(model.allowed_passthrough_parameters) ? model.allowed_passthrough_parameters.map(String) : [];
  const out = narrowed(snapshot, generation, stated, { slug, params: passthrough });
  const frames = out.fields.frame_images;
  const types = stated["frame_images.frame_type"]?.values;
  if (frames === undefined || types === undefined) return out;
  const fields = { ...out.fields, frame_images: frames.map((leaf) => (leaf.items === undefined ? leaf : { ...leaf, items: { ...leaf.items, fields: { ...leaf.items.fields, frame_type: (leaf.items.fields.frame_type ?? []).map((t) => ({ ...t, enum: types })) } } })) };
  return { ...out, fields };
}

/**
 * The endpoint of a list that states the lowest price, ties broken by slug so a sync does not flip between them, and
 * printed when the endpoints state different prices: image and speech calls sort by price and a video is pinned to
 * the cheapest slug, whose change the price fact catches.
 * @param label - The model and endpoint, for the problem.
 * @param endpoints - The endpoints, each with its slug and price.
 * @param cost - What one endpoint's price comes to, for ordering.
 * @returns The cheapest endpoint, or undefined for an empty list.
 */
function cheapestOf<T extends { slug: string; price: unknown }>(label: string, endpoints: readonly T[], cost: (endpoint: T) => number): T | undefined {
  const ordered = [...endpoints].sort((a, b) => cost(a) - cost(b) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  if (new Set(ordered.map((e) => JSON.stringify(e.price))).size > 1) {
    process.stdout.write(`${label}: OpenRouter's endpoints state different prices (${ordered.map((e) => `${e.slug} ${JSON.stringify(e.price)}`).join("; ")}); the formula is written from the cheapest, ${ordered[0]!.slug}\n`);
  }
  return ordered[0];
}

/**
 * What an image endpoint charges per output image without a variant, for ordering endpoints.
 * @param pricing - The endpoint's pricing list.
 * @returns The price, Infinity when it states none.
 */
function imageCost(pricing: unknown): number {
  const lines = Array.isArray(pricing) ? (pricing as { billable?: string; variant?: string; cost_usd?: number }[]) : [];
  return lines.find((l) => l.billable === "output_image" && l.variant === undefined)?.cost_usd ?? Infinity;
}

/**
 * What a token-priced endpoint charges per input and output token together, for ordering endpoints.
 * @param pricing - The endpoint's pricing.
 * @returns The sum.
 */
function tokenCost(pricing: Record<string, unknown>): number {
  return Number(pricing.prompt ?? 0) + Number(pricing.completion ?? 0);
}

/**
 * The sentences of a model's description that name a dollar amount: the price of a model whose endpoints state none.
 * @param description - The description.
 * @returns The sentences, joined.
 */
function statedPriceText(description: string): string {
  return description.split(/(?<=\.)\s+/).filter((sentence) => /\$\d/.test(sentence)).join(" ");
}

/**
 * Sync the OpenRouter media bindings: each model's request schema narrowed to what it states, and the price fact of
 * its cheapest standard endpoint, all from OpenRouter's public endpoints.
 * @param upstream - The upstream's name.
 * @param list - Its bindings.
 */
async function syncOpenRouterMedia(upstream: string, list: typeof bindings): Promise<void> {
  const openapi = await json(OPENROUTER_OPENAPI);
  const request = (api: OpenRouterApi): SchemaSnapshot => snapshotOf(at(openapi, "components", "schemas", OPENROUTER_REQUESTS[api]), { root: openapi, source: OPENROUTER_OPENAPI });
  const imageModels = at(await json(`${OPENROUTER_API}/images/models`), "data") as { supported_parameters?: Record<string, unknown> }[];
  const speechModels = at(await json(`${OPENROUTER_API}/audio/speech/models`), "data") as { output_modalities?: { supported_parameters?: Record<string, unknown> }[] }[];
  const videoModels = new Map((at(await json(`${OPENROUTER_API}/videos/models`), "data") as Record<string, unknown>[]).map((m) => [String(m.id), m]));
  const imageParams = new Set(imageModels.flatMap((m) => Object.keys(m.supported_parameters ?? {})));
  const speechParams = new Set(speechModels.flatMap((m) => (m.output_modalities ?? []).flatMap((o) => Object.keys(o.supported_parameters ?? {}))));
  let written = 0;
  for (const { model, binding } of list) {
    const id = binding.model_id;
    const api = binding.api!;
    const label = `${model} ${id} on ${upstream}`;
    const listed = at(await json(`${OPENROUTER_MODELS}/${id}/endpoints`, {}, { absentOn404: true }), "data") as { description?: string; endpoints?: ModelEndpoint[] } | undefined;
    const standard = (listed?.endpoints ?? []).filter((e) => e.service_tier == null);
    let snapshot: SchemaSnapshot;
    let fact: Record<string, unknown>;
    let source: string;
    if (api === "image") {
      source = `${OPENROUTER_API}/images/models/${id}/endpoints`;
      const endpoints = (at(await json(source, {}, { absentOn404: true }), "endpoints") as MediaEndpoint[] | undefined) ?? [];
      const cheapest = cheapestOf(label, endpoints.map((e) => ({ ...e, slug: e.provider_slug, price: e.pricing })), (e) => imageCost(e.price));
      if (cheapest === undefined) {
        problems.push(`${label}: OpenRouter lists no image endpoint`);
        continue;
      }
      snapshot = narrowed(request("image"), imageParams, cheapest.supported_parameters ?? {}, { slug: cheapest.slug, params: cheapest.allowed_passthrough_parameters ?? [] });
      fact = { provider_slug: cheapest.slug, pricing: cheapest.price };
    } else if (api === "speech") {
      source = `${OPENROUTER_MODELS}/${id}/endpoints`;
      const voiced = (at(await json(`${OPENROUTER_API}/audio/speech/models/${id}`, {}, { absentOn404: true }), "endpoints") as MediaEndpoint[] | undefined) ?? [];
      const cheapest = cheapestOf(label, standard.map((e) => ({ ...e, slug: e.tag, price: e.pricing })), (e) => tokenCost(e.pricing));
      const stated = voiced.find((e) => e.provider_slug === cheapest?.slug);
      if (cheapest === undefined || stated === undefined) {
        problems.push(`${label}: OpenRouter lists no speech endpoint`);
        continue;
      }
      snapshot = narrowed(request("speech"), speechParams, stated.output_modalities?.[0]?.supported_parameters ?? {}, { slug: cheapest.slug, params: stated.allowed_passthrough_parameters ?? [] });
      fact = { provider_slug: cheapest.slug, pricing: cheapest.price };
    } else if (api === "video") {
      source = `${OPENROUTER_API}/videos/models`;
      const listedModel = videoModels.get(id);
      const cheapest = cheapestOf(label, standard.map((e) => ({ ...e, slug: e.tag, price: e.pricing.discount ?? 0 })), (e) => -Number(e.price));
      if (listedModel === undefined || cheapest === undefined) {
        problems.push(`${label}: OpenRouter lists no video model or endpoint`);
        continue;
      }
      snapshot = videoSnapshot(request("video"), listedModel, cheapest.slug);
      fact = { provider_slug: cheapest.slug, discount: cheapest.price, pricing_skus: listedModel.pricing_skus };
    } else {
      source = `${OPENROUTER_MODELS}/${id}/endpoints`;
      const cheapest = cheapestOf(label, standard.map((e) => ({ ...e, slug: e.tag, price: e.pricing })), (e) => tokenCost(e.pricing));
      if (cheapest === undefined) {
        problems.push(`${label}: OpenRouter lists no endpoint`);
        continue;
      }
      const chat = request("music");
      // The adapter writes the call's messages (the binding's prompt field as the user message), its stream and its modalities.
      const own = new Set(["messages", "stream", "modalities"]);
      const fields = Object.fromEntries(Object.entries(chat.fields).filter(([path]) => !own.has(path.split(".")[0]!)));
      snapshot = { ...chat, fields: { ...fields, [binding.prompt_field!]: [{ type: "string" }] }, required: [] };
      const free = Object.values(cheapest.pricing).every((v) => typeof v !== "string" || Number(v) === 0);
      fact = { provider_slug: cheapest.slug, ...(free ? { price_text: statedPriceText(listed?.description ?? "") } : { pricing: cheapest.price }) };
    }
    writeSnapshot(upstream, id, { ...snapshot, source });
    written += 1;
    priceFactKept(upstream, id, `${label}: price`, { source, price: fact });
  }
  process.stdout.write(`${upstream}: ${written} schema snapshots written\n`);
}

/**
 * Write OpenRouter's token prices into `openrouter_prices` of `config/provider/llm.yaml`, for every model
 * of its `prices` and in their order, keeping the file's comments; a model given no price is a problem.
 * OpenRouter's id for a model is `vendor_ids[model].openrouter` when set, else ours; its price is its cheapest
 * standard-tier endpoint's at the model's levels (`openRouterLevels`), or among its `openrouter_backends` pin's providers
 * at any level when it is pinned. It lists in `openrouter_states_quantization` every model one of whose endpoints states a level,
 * priced or not, stamps `openrouter_prices_at` with the moment the prices were read, and prints a notice for each
 * model whose direct price changes later.
 * @throws {ProviderConfigError} When `llm.yaml` is not a valid LLM configuration.
 * @throws {Error} When OpenRouter's endpoints list answers other than 2xx or 404.
 */
async function syncOpenRouterPrices(): Promise<void> {
  const before = readFileSync(LLM, "utf8");
  // Values are read through the schema, as createProvider reads them; the file is written back with its comments.
  const synced = await syncedLlmYaml(
    before,
    (raw) => parseProviderConfig({ upstreams: upstreams as ProviderConfigInput["upstreams"], media: { models: {} }, llm: raw as ProviderConfigInput["llm"] }).llm,
    openRouterLevels,
    // A model OpenRouter does not list answers 404; openRouterPrices names it.
    async (id) => at(await json(`${OPENROUTER_MODELS}/${id}/endpoints`, {}, { absentOn404: true }), "data", "endpoints") as object[] | undefined,
  );
  problems.push(...synced.problems);
  writeFileSync(LLM, synced.text);
  process.stdout.write(`openrouter: ${synced.priced} of ${synced.asked} token prices written\n${synced.notices.map((n) => `  ${n}\n`).join("")}`);
}

const SYNC: Readonly<Record<string, (upstream: string, list: typeof bindings) => Promise<void>>> = { wavespeed: syncWaveSpeed, openrouter: syncOpenRouterMedia };

for (const upstream of [...new Set(bindings.map((b) => b.binding.upstream))]) {
  const kind = upstreams[upstream]?.kind ?? "";
  const sync = SYNC[kind];
  if (sync === undefined) {
    problems.push(`${upstream}: no schema or price source for upstreams of kind "${kind}"`);
    continue;
  }
  await sync(upstream, bindings.filter((b) => b.binding.upstream === upstream));
}

await syncOpenRouterPrices();

const committed = readdirSync(SNAPSHOTS, { recursive: true }).filter((f) => String(f).endsWith(".json")).length;
process.stdout.write(`${committed} schema snapshots in ${SNAPSHOTS}\n`);
if (problems.length > 0) {
  process.stderr.write(`${problems.length} problems:\n${problems.map((p) => `  ${p}\n`).join("")}`);
  process.exitCode = 1;
}
