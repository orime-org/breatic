// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";
import { hasUnderstandAdapter } from "@provider/llm/understand/dispatch.js";
import { messagesSpeakerOf } from "@provider/llm/upstreams/messages.js";
import { hasLlmAdapter } from "@provider/llm/vendors.js";
import { mediaAdapter } from "@provider/media/adapters.js";
import { dialogueSchema } from "@provider/pricing/dialogue.js";
import { chosenKey, followedBySchema, pricingRuleSchema, rejectSchema, vendorRejectSchema, type FollowedBy, type Reject } from "@provider/pricing/estimate.js";
import { formulaProblem } from "@provider/pricing/evaluate.js";
import { hasKey, type KeySet } from "@provider/keys.js";
import type { Candidate } from "@provider/routing/route.js";

const choice = z.union([z.string(), z.number(), z.boolean()]);
const weights = z.record(z.string(), z.number().int().min(0));
const weighted = z.strictObject({ upstream: z.string(), weight: z.number().int().min(0) });

/**
 * A pricing rule provider can evaluate, checked against pricing's one schema at load (an
 * unknown key refused by name) and kept as `unknown` in the types so a caller's yaml reads in
 * as it is; its readers take it as a PricingRule.
 */
const pricingRule = z.unknown().pipe(pricingRuleSchema).transform((rule): unknown => rule);

const upstreamSchema = z.strictObject({
  kind: z.string().min(1),
  base_url: z.string().min(1),
  key_env: z.string().min(1),
  concurrency: z.number().int().positive().optional(),
  /** The name a user knows the upstream by, where they add their own key for it (inner#1953). */
  display_name: z.string().min(1).optional(),
  /** Where the upstream hands out keys (inner#1953). */
  key_url: z.url().optional(),
  /** The fee buying this upstream's credits adds to every amount it charges our keys, as a fraction (0.055 for 5.5%). */
  top_up_fee: z.number().min(0).lt(1).optional(),
  /**
   * Our own gateway (inner#2339): once the deployment holds its key, every call on our keys goes to it alone, and its
   * bindings are generated from the model files rather than written. At most one upstream is exclusive.
   */
  exclusive: z.literal(true).optional(),
  /** How often the exclusive upstream's own prices are read again, in ms. */
  price_refresh_ms: z.number().int().positive().optional(),
});

/** How often the exclusive upstream's prices are read again when its declaration says nothing: ten minutes. */
const PRICE_REFRESH_MS = 600_000;

/** How a written value is converted after its spelling: to a string, a number, or a one-item list. */
const conversion = z.enum(["string", "number", "list"]);

/** How one sub-field of an item of a list param is written. */
const itemFieldSchema = z.strictObject({
  field: z.string().min(1),
  values: z.record(z.string(), choice).optional(),
  as: conversion.optional(),
});

const paramSchema = z.strictObject({
  /** The upstream field; dots write it under nested objects. */
  field: z.string().min(1),
  /** Our value to the upstream's spelling. */
  values: z.record(z.string(), choice).optional(),
  /**
   * Our value to the upstream's spelling where another param decides it: for each value of `param`, the spelling of each
   * of ours (a ratio and a resolution sent as one size). The param that decides is sent by this and needs no binding.
   */
  values_by: z.strictObject({ param: z.string().min(1), values: z.record(z.string(), z.record(z.string(), choice)) }).optional(),
  as: conversion.optional(),
  /** The only values of ours this upstream takes; any other keeps it out of the candidates. */
  supported: z.array(choice).optional(),
  /** For a list of items: how each item's sub-fields are written; sub-fields not named are left out. */
  item_fields: z.record(z.string(), itemFieldSchema).optional(),
  /** Each list entry is wrapped under this key; dots write it under nested objects of the entry. */
  item_key: z.string().optional(),
  /** Fields every wrapped list entry carries beside its value (OpenRouter's `{ type: "image_url" }`); `{n}` in them is the entry's position from 1. */
  item_fixed: z.record(z.string(), z.unknown()).optional(),
  /** The entries are added after those another param already wrote to the field, as a first and a last frame share one list. */
  append: z.boolean().optional(),
  /** Holding this value sends nothing. */
  absent_value: choice.optional(),
  /** Written to the field when the run's value is null, absent, "" or [], where the upstream's own default differs from leaving it out elsewhere. */
  unset: choice.optional(),
  /** `pronunciation_pairs` writes `{ text, pronunciation }` items as `text/pronunciation` strings. */
  transform: z.literal("pronunciation_pairs").optional(),
});

const extraStepSchema = z.strictObject({
  kind: z.enum(["upload_reference", "upload_melody", "vocal", "speak", "rig", "suno_task"]),
  endpoint: z.string().min(1),
  at: z.enum(["before", "after"]),
  /** The param it serves; the step is skipped when the param asks for none (`stepRequested`: nothing, or a switch turned off). */
  for_param: z.string().optional(),
  /** A failure of this step keeps the run: the previous step's output is delivered. */
  optional: z.boolean().optional(),
  /** What one call of this step costs. */
  pricing: pricingRule.optional(),
});

// Where each kind of step runs: the model's own call sends the ids the steps before it made,
// and the steps after it read what it made.
const STEP_AT = {
  upload_reference: "before",
  upload_melody: "before",
  vocal: "before",
  speak: "after",
  rig: "after",
  suno_task: "before",
} as const satisfies Record<z.infer<typeof extraStepSchema>["kind"], "before" | "after">;


/**
 * A param of ours that chooses which model a run is sent to (HappyWan's Prime switch, inner#2350): each value listed
 * sends the run to that model instead; a value not listed, or no value, keeps the default. `"*"` alone stands for any
 * value there is (a reference picture sends the run to the vendor's edit model, inner#1696): that param is material of
 * the run, so it is sent to the upstream as well.
 */
const modelSwitchSchema = z.strictObject({
  param: z.string().min(1),
  values: z.record(z.string(), z.string().min(1)),
});

// Every binding carries its price: the cheapest mode and the
// estimate both read it, and the shipped bindings all have one.
const bindingSchema = z.strictObject({
  upstream: z.string().min(1),
  weight: z.number().int().min(0),
  model_id: z.string().min(1),
  /** The upstream's model for each value the model's switch (`model_by`) lists, in place of `model_id`. */
  model_id_by: z.record(z.string(), z.string().min(1)).optional(),
  prompt_field: z.string().optional(),
  params: z.record(z.string(), paramSchema).optional(),
  extra_steps: z.array(extraStepSchema).optional(),
  /** The param a clone made by this binding is reused by; the model's own call is then a clone. */
  reused_by: z.string().optional(),
  mentions: z.record(z.string(), z.string()).optional(),
  /** Per param holding voices: our voice id to this upstream's; a voice not listed keeps the upstream out of the candidates. */
  voice_map: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** A dialogue run's script is sent as turns, the prompt field left out. */
  dialogue: dialogueSchema.optional(),
  /** Upstream fields sent with the same value on every call. */
  fixed: z.record(z.string(), z.unknown()).optional(),
  /**
   * Our params this upstream has no field for, and when it can still serve a run:
   * `"*"` whatever the value, a list of values that send nothing (`[false]`, `[""]`, `[]`: only when the run leaves
   * the param out or sets one of them), `{ values, equivalent }` for those values, with why the upstream's default
   * gives them (the catalog check refuses a bare list of any other value), `{ all_values }` whatever the value, for
   * the reason given.
   */
  drops: z.record(z.string(), z.union([
    z.literal("*"),
    z.array(choice),
    z.strictObject({ values: z.array(choice).min(1), equivalent: z.string().min(1) }),
    z.strictObject({ all_values: z.string().min(1) }),
  ])).optional(),
  /** Where a WaveSpeed result of objects puts its output files, as a dotted path. */
  output_field: z.string().min(1).optional(),
  /**
   * Which of OpenRouter's generation APIs serves the model: `video` is a job asked about until it completes; `image`,
   * `speech` and `music` (chat completions streaming audio) answer in the one request.
   */
  api: z.enum(["video", "image", "speech", "music"]).optional(),
  /**
   * The upstream's own input limits our catalog lets a run exceed: a JSONata condition read as a pricing formula reads
   * the run (top-level fields under the upstream's names, the prompt under `prompt_field`, `get_duration`; values, and the
   * sub-fields of list items, as our catalog spells them), and the limit as the upstream states it.
   */
  rejects: z.array(rejectSchema).optional(),
  pricing: pricingRule,
});

const llmRouteSchema = z.strictObject({ prefix: z.string(), upstreams: z.array(weighted) });

const llmPriceSchema = z.strictObject({
  input_cache_miss_per_mtok: z.number().min(0),
  input_cache_hit_per_mtok: z.number().min(0).optional(),
  input_cache_write_5m_per_mtok: z.number().min(0).optional(),
  input_cache_write_1h_per_mtok: z.number().min(0).optional(),
  output_per_mtok: z.number().min(0),
});

/**
 * A direct price that rises above an input size: a call with more than `above_input_tokens` input tokens, the cached
 * and the cache-written among them, pays `price` for every token.
 */
const tieredPriceSchema = llmPriceSchema.extend({
  long_context: z.strictObject({ above_input_tokens: z.number().int().positive(), price: llmPriceSchema }).optional(),
});

/** The token price a call is charged at, in USD per million tokens. */
export type LlmPrice = z.infer<typeof tieredPriceSchema>;

/** A time of day in UTC, "HH:MM". */
const utcTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/**
 * A vendor's repeating discount on a direct price: every per-million-token price times `factor` outside its peak hours.
 * Peak is a UTC weekday in one window's `days` (0 = Sunday, as `Date.getUTCDay`), at a UTC time in `[from, to)`, on a
 * UTC date not in `holidays`.
 */
const offPeakSchema = z.strictObject({
  factor: z.number().gt(0).max(1),
  peak_utc: z.array(
    z.strictObject({ days: z.array(z.number().int().min(0).max(6)).min(1), from: utcTime, to: utcTime })
      // Only a window whose times are well formed is compared, so a malformed time is one problem.
      .refine((w) => w.from < w.to, { message: "an off-peak window's from is not before its to", when: (payload) => payload.issues.length === 0 }),
  ).min(1),
  holidays: z.array(z.iso.date()).default([]),
});

/** One direct price, as a model's first price states it: in effect from the start, with any price above an input size and any off-peak discount. */
const directPriceSchema = tieredPriceSchema.extend({ off_peak: offPeakSchema.optional() });

/** Gemini's inline request limit by default: the video-understanding page's 20 MB, the stricter of its two docs. */
const GEMINI_INLINE_MAX_BYTES = 20_000_000;

/**
 * OpenRouter's quantization levels, the only values its `provider.quantizations` takes (an unknown level answers 400
 * `expected one of "int4"|...|"unknown"`, measured 2026-11-07).
 */
const openRouterQuantization = z.enum(["int4", "int8", "fp4", "mxfp4", "nvfp4", "fp6", "fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown"]);
/**
 * The levels of 8 bits and more, and `unknown`: 4- and 6-bit endpoints serve a coarser model. OpenRouter defines `unknown`
 * only as "Unknown", so a model takes it only when none of its endpoints states a level (`openRouterLevels`), as a
 * closed-weight model's own and its cloud partners' endpoints state none.
 */
const OPENROUTER_QUANTIZATIONS: readonly z.infer<typeof openRouterQuantization>[] = ["int8", "fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown"];

/** How often an uploaded Gemini file is asked about by default, in ms. */
const GEMINI_FILE_POLL_MS = 5_000;

const llmSchema = z.strictObject({
  routes: z.array(llmRouteSchema),
  understand_routes: z.array(llmRouteSchema).optional(),
  vendor_ids: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** The OpenRouter backends every call of a model is held to, by our model id: its `provider.only` and `allow_fallbacks`. */
  openrouter_backends: z.record(z.string(), z.strictObject({ only: z.array(z.string()), allow_fallbacks: z.boolean() })).optional(),
  /** OpenRouter provider slugs every call of a model skips, by our model id: backends measured to serve it broken. */
  openrouter_ignore: z.record(z.string(), z.array(z.string().min(1))).optional(),
  /**
   * Direct token prices in USD per million tokens, by our model id: a list whose first price has no `from`, so a listed
   * model always has a price in effect, and each later one takes effect at its `from` (an ISO 8601 UTC time, strictly
   * ascending), so a price the vendor has announced is in place before its day.
   */
  prices: z.record(
    z.string(),
    z.tuple([directPriceSchema], directPriceSchema.extend({ from: z.iso.datetime() }))
      .refine(([, ...later]) => later.every((entry, i) => i === 0 || Date.parse(entry.from) > Date.parse(later[i - 1]!.from)), { message: "the from dates of its direct prices do not ascend", when: (payload) => payload.issues.length === 0 }),
  ).optional(),
  /**
   * OpenRouter's token prices in USD per million tokens, by our model id, as `pnpm provider:prices` writes them: its
   * cheapest standard-tier endpoint at the model's levels (`openRouterLevels`), or among its pinned backends
   * (`openrouter_backends`) at any level. A model none of whose endpoints there has a fixed price has none.
   */
  openrouter_prices: z.record(z.string(), llmPriceSchema).optional(),
  /**
   * Our models one of whose OpenRouter endpoints states a quantization level other than `unknown`, as
   * `pnpm provider:prices` writes them, priced or not: a fact about the model's endpoints, kept apart from its price so
   * it holds for a model that cannot be priced. Such a model's cheapest calls take `openrouter_quantizations` without
   * `unknown` (`openRouterLevels`), unless it is pinned.
   */
  openrouter_states_quantization: z.array(z.string()).optional(),
  /**
   * When `openrouter_prices` was read, an ISO 8601 UTC time `pnpm provider:prices` writes: a direct price that took effect
   * after it is not ranked against them.
   */
  openrouter_prices_at: z.iso.datetime().optional(),
  /**
   * The quantizations a cheapest OpenRouter call may take, deployment-wide (its `provider.quantizations`); a model in
   * `openrouter_states_quantization` takes them without `unknown` (`openRouterLevels`).
   */
  openrouter_quantizations: z.array(openRouterQuantization).min(1).default([...OPENROUTER_QUANTIZATIONS]),
  /** The request size past which Gemini takes media through its Files API, in bytes. */
  gemini_inline_max_bytes: z.number().int().positive().default(GEMINI_INLINE_MAX_BYTES),
  /** How often an uploaded Gemini file's state is asked about, in ms. */
  gemini_file_poll_ms: z.number().int().positive().default(GEMINI_FILE_POLL_MS),
});

const routingSchema = z.strictObject({
  models: z.record(z.string(), z.strictObject({ weights })).optional(),
  /** By prefix of `llm.routes`. */
  llm: z.record(z.string(), z.strictObject({ weights })).optional(),
  /** By prefix of `llm.understand_routes`. */
  understand: z.record(z.string(), z.strictObject({ weights })).optional(),
});

const inputSchema = z.strictObject({
  upstreams: z.record(z.string(), upstreamSchema),
  media: z.strictObject({
    models: z.record(z.string(), z.strictObject({
      /**
       * The model's input limits, in our param names: its vendor's own, each with the vendor page that states it, and
       * those of a run with relaxed moderation on, each with the page of whoever serves such runs; no upstream takes a
       * run past them.
       */
      rejects: z.array(vendorRejectSchema).optional(),
      /** The param that chooses the model, and the model id the exclusive gateway knows for each value it lists. */
      model_by: modelSwitchSchema.optional(),
      /** The model id the exclusive gateway knows, for a catalog model of ours that runs one of its models; our own id otherwise. */
      gateway_model: z.string().min(1).optional(),
      /** The second call a run makes on another model once a param is filled. */
      followed_by: followedBySchema.optional(),
      upstreams: z.array(bindingSchema),
      /** The model runs only on the exclusive gateway: it writes no binding, and the gateway's binding is generated (inner#2370). */
      gateway_only: z.literal(true).optional(),
      /** A gateway-only model's own steps, which the gateway runs as its step models; priced by the rules the gateway publishes. */
      extra_steps: z.array(extraStepSchema.omit({ endpoint: true, pricing: true })).optional(),
    })),
  }),
  /** `config/provider/llm.yaml`. */
  llm: llmSchema.optional(),
  /** `config/provider/routing.yaml`; absent when the deployment ships none. */
  routing: routingSchema.optional(),
});

/** One upstream as `config/provider/upstreams.yaml` declares it. */
export type UpstreamDecl = z.infer<typeof upstreamSchema>;
/** A param that chooses the model a run is sent to, and the model for each value it lists. */
export type ModelSwitch = z.infer<typeof modelSwitchSchema>;
/** How one of our params is written for one upstream. */
export type ParamBinding = z.infer<typeof paramSchema>;
/**
 * One model bound to one upstream. `passthrough` marks a binding generated for the exclusive upstream, which takes our
 * params and prompt under our own names; `switch_param` is the param of the model's switch (`model_by`) whose values
 * key its `model_id_by`, set when the configuration is read.
 */
export type MediaBinding = z.infer<typeof bindingSchema> & { passthrough?: true; switch_param?: string };
/** The raw provider configuration, as read from the yaml files by the caller. */
export type ProviderConfigInput = z.input<typeof inputSchema>;
/** One LLM route: the first whose prefix matches a model id wins. */
export type LlmRoute = z.infer<typeof llmRouteSchema>;

/** The validated configuration, with deployment overrides applied. */
export interface ProviderConfig {
  upstreams: Record<string, UpstreamDecl>;
  models: Record<string, MediaBinding[]>;
  /** The model vendor's input limits, by model; a model without any is absent. */
  rejects: Record<string, Reject[]>;
  /** The param that chooses each model's upstream model, by model; a model without one is absent. */
  switches: Record<string, ModelSwitch>;
  /** The second call each model's run makes once a param is filled, by model; a model without one is absent. */
  followedBy: Record<string, FollowedBy>;
  /** The LLM routing file, every field filled but `openrouter_prices_at`, which a file that never synced lacks. */
  llm: Required<Omit<z.infer<typeof llmSchema>, "openrouter_prices_at">> & Pick<z.infer<typeof llmSchema>, "openrouter_prices_at">;
  /**
   * The exclusive upstream, when one is declared: its name, how often its prices are read again, and its binding of each
   * media model, kept apart from `models`, which lists what an account's own keys can be chosen for.
   */
  exclusive?: { upstream: string; priceRefreshMs: number; bindings: Record<string, MediaBinding> };
  /** The models only the exclusive gateway serves (inner#2370), each with its own steps; their entry in `models` is an empty binding list. */
  gatewayOnly: Record<string, GatewayStep[]>;
}

/** A step a gateway-only model declares: the gateway runs it as its step model of that kind. */
export type GatewayStep = Omit<z.infer<typeof extraStepSchema>, "endpoint" | "pricing">;

/** The catalog facts a binding is checked against: each model's params and the values each offers. */
export interface CatalogShape {
  /** Each param's offered values, and the pool param a slot joins, when it joins one. */
  models: {
    name: string;
    params: Record<string, {
      values?: (string | number | boolean)[];
      joins?: string;
      /** `items` for a list of items, whose sub-fields are `fields`. */
      type?: string;
      fields?: Record<string, unknown>;
      /** `voices` for a param whose values are the catalog's voices. */
      remote_source?: string;
    }>;
  }[];
}

/** Every problem found while loading the provider configuration, one line each. */
export class ProviderConfigError extends Error {
  readonly problems: readonly string[];

  /**
   * Record what the error carries.
   * @param problems - One line per problem.
   */
  constructor(problems: readonly string[]) {
    super(`Provider configuration is invalid:\n${problems.join("\n")}`);
    this.name = "ProviderConfigError";
    this.problems = problems;
  }
}

/**
 * Apply one override to a list of weighted upstreams, reporting names it does not bind.
 * @param owner - What the list belongs to, for the problem line.
 * @param list - The upstreams and their default weights.
 * @param override - The deployment's weights, by upstream.
 * @param problems - Where problems go.
 * @returns The list with the overridden weights.
 */
function overridden<T extends { upstream: string; weight: number }>(
  owner: string,
  list: T[],
  override: Record<string, number> | undefined,
  problems: string[],
): T[] {
  if (override === undefined) return list;
  for (const name of Object.keys(override)) {
    if (!list.some((u) => u.upstream === name)) problems.push(`${owner}: the override names upstream "${name}", which it is not bound to`);
  }
  return list.map((u) => (override[u.upstream] === undefined ? u : { ...u, weight: override[u.upstream]! }));
}

/**
 * Report weights used twice, an upstream bound twice and upstreams upstreams.yaml does not declare.
 * @param owner - What the list belongs to.
 * @param list - The upstreams with effective weights.
 * @param declared - The declared upstreams.
 * @param problems - Where problems go.
 */
function checkList(owner: string, list: { upstream: string; weight: number }[], declared: Record<string, UpstreamDecl>, problems: string[]): void {
  const seen = new Set<number>();
  for (const { weight } of list) {
    if (seen.has(weight)) problems.push(`${owner}: weight ${weight} is used by more than one upstream`);
    seen.add(weight);
  }
  const bound = new Set<string>();
  for (const { upstream } of list) {
    if (bound.has(upstream)) problems.push(`${owner}: upstream "${upstream}" is bound more than once`);
    bound.add(upstream);
  }
  for (const { upstream } of list) {
    if (declared[upstream] === undefined) problems.push(`${owner}: upstream "${upstream}" is not declared in upstreams.yaml`);
  }
}

/**
 * One schema problem as a line naming the model and upstream it is about.
 * @param input - The raw files.
 * @param path - Where the problem is.
 * @param message - What is wrong.
 * @returns The line.
 */
function issueLine(input: ProviderConfigInput, path: readonly PropertyKey[], message: string): string {
  const [media, models, model, upstreams, index, ...rest] = path;
  if (media === "media" && models === "models" && upstreams === "upstreams" && typeof index === "number") {
    const upstream = (input.media.models[String(model)]?.upstreams[index] as { upstream?: unknown } | undefined)?.upstream;
    return `${String(model)}: the binding to "${String(upstream)}": ${rest.map(String).join(".")} ${message}`;
  }
  return `${path.map(String).join(".")}: ${message}`;
}

/**
 * Whether one upstream field path writes into another: the same path, or one nested under the other.
 * @param a - A dotted path.
 * @param b - Another.
 * @returns True when they overlap.
 */
function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/**
 * Whether an expression reads a dotted field as a bare path: a run's fields are flat, so JSONata finds one only by its
 * whole name in backquotes (`` `provider.options.alibaba.dynamic_range` ``), and a bare path is silently undefined.
 * @param expression - The formula or condition.
 * @param field - The dotted field.
 * @returns True when the field stands outside backquotes.
 */
function readsBare(expression: string, field: string): boolean {
  return expression.replace(/`[^`]*`/g, "").includes(field);
}

/**
 * The problems with what one binding writes: a fixed field another entry also writes, a pricing formula or a
 * `rejects` condition reading a dotted field outside backquotes, and a condition that is not JSONata.
 * @param model - The model.
 * @param binding - Its binding.
 * @returns The problem lines.
 */
function bindingFieldProblems(model: string, binding: MediaBinding): string[] {
  const problems: string[] = [];
  const written = [...Object.values(binding.params ?? {}).map((p) => p.field), ...(binding.prompt_field === undefined ? [] : [binding.prompt_field])];
  for (const fixed of Object.keys(binding.fixed ?? {})) {
    for (const field of written) {
      if (overlaps(fixed, field)) problems.push(`${model}: the binding to "${binding.upstream}" fixes "${fixed}", which "${field}" also writes`);
    }
  }
  const formulas = [binding.pricing, ...(binding.extra_steps ?? []).map((s) => s.pricing)].flatMap((rule) => {
    const read = pricingRuleSchema.safeParse(rule);
    return read.success ? [read.data.formula] : [];
  });
  for (const field of written.filter((f) => f.includes("."))) {
    if (formulas.some((f) => readsBare(f, field))) problems.push(`${model}: the binding to "${binding.upstream}" prices on "${field}", a dotted field pricing reads only in backquotes`);
  }
  for (const { when } of binding.rejects ?? []) {
    const problem = formulaProblem(when);
    if (problem !== undefined) problems.push(`${model}: the binding to "${binding.upstream}" rejects when "${when}", which is not JSONata: ${problem}`);
    const dotted = written.find((f) => f.includes(".") && readsBare(when, f));
    if (dotted !== undefined) problems.push(`${model}: the binding to "${binding.upstream}" rejects when "${when}", which reads "${dotted}", a dotted field conditions read only in backquotes`);
  }
  return problems;
}

/**
 * Validate the configuration and apply the deployment's weight overrides.
 * @param input - The raw files.
 * @returns The validated configuration.
 * @throws {ProviderConfigError} Listing every problem found.
 */
export function parseProviderConfig(input: ProviderConfigInput): ProviderConfig {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ProviderConfigError(parsed.error.issues.map((issue) => issueLine(input, issue.path, issue.message)));
  const raw = parsed.data;
  const problems: string[] = [];
  const models: Record<string, MediaBinding[]> = {};
  const rejects: Record<string, Reject[]> = {};
  const switches: Record<string, ModelSwitch> = {};
  const followedBy: Record<string, FollowedBy> = {};
  const gatewayNames: Record<string, string> = {};
  const gatewayOnly: Record<string, GatewayStep[]> = {};
  const hasExclusive = Object.values(raw.upstreams).some((u) => u.exclusive === true);
  for (const [model, { rejects: vendor, model_by: modelBy, upstreams, gateway_only: onlyGateway, gateway_model: gatewayModel, followed_by: followed, extra_steps: ownSteps }] of Object.entries(raw.media.models)) {
    if (modelBy !== undefined) switches[model] = modelBy;
    if (modelBy !== undefined && byPresence(modelBy) && Object.keys(modelBy.values).length > 1) problems.push(`${model}: the switch on "${modelBy.param}" lists "*" (any value) beside other values`);
    if (gatewayModel !== undefined) gatewayNames[model] = gatewayModel;
    if (followed !== undefined) followedBy[model] = followed;
    if (onlyGateway === true) {
      if (upstreams.length > 0) problems.push(`${model}: a gateway_only model is bound on the gateway alone; it writes no binding`);
      if (!hasExclusive) problems.push(`${model}: a gateway_only model needs an exclusive upstream, and none is declared`);
      gatewayOnly[model] = ownSteps ?? [];
    } else if (ownSteps !== undefined) problems.push(`${model}: extra_steps on the model are for a gateway_only model; a reseller's steps go on its binding`);
    for (const step of ownSteps ?? []) {
      if (step.at !== STEP_AT[step.kind]) problems.push(`${model}: its ${step.kind} step at: ${step.at} runs ${STEP_AT[step.kind]} the model's own call (it needs at: ${STEP_AT[step.kind]})`);
    }
    for (const { when } of vendor ?? []) {
      const problem = formulaProblem(when);
      if (problem !== undefined) problems.push(`${model}: the vendor's limit "${when}" is not JSONata: ${problem}`);
    }
    if (vendor !== undefined && vendor.length > 0) rejects[model] = vendor.map(({ source: _source, ...limit }) => limit);
    for (const binding of upstreams) problems.push(...switchProblems(model, binding, modelBy));
    // A binding names the model for each value; the param they are values of is the model's own.
    const bindings = overridden(model, upstreams, raw.routing?.models?.[model]?.weights, problems)
      .map((binding): MediaBinding => (binding.model_id_by === undefined || modelBy === undefined ? binding : { ...binding, switch_param: modelBy.param }));
    checkList(model, bindings, raw.upstreams, problems);
    const sentByWaveSpeed = new Set(bindings.filter((b) => raw.upstreams[b.upstream]?.kind === "wavespeed")
      .flatMap((b) => [...Object.keys(b.params ?? {}), ...(b.extra_steps ?? []).flatMap((s) => (s.for_param === undefined ? [] : [s.for_param]))]));
    for (const binding of bindings) {
      const { upstream } = binding;
      // An undeclared upstream is already reported by checkList.
      const kind = raw.upstreams[upstream]?.kind;
      const adapter = kind === undefined ? undefined : mediaAdapter(kind);
      if (kind !== undefined && adapter === undefined) problems.push(`${model}: upstream "${upstream}" is of kind "${kind}", which no media adapter speaks to`);
      if (adapter !== undefined) {
        for (const step of binding.extra_steps ?? []) {
          if (adapter.steps[step.kind] === undefined) problems.push(`${model}: the binding to "${upstream}" has an extra step of kind "${step.kind}", which the ${kind} adapter does not speak`);
          if (step.at !== STEP_AT[step.kind]) problems.push(`${model}: the binding to "${upstream}" has a ${step.kind} step at: ${step.at}, which runs ${STEP_AT[step.kind]} the model's own call (it needs at: ${STEP_AT[step.kind]})`);
          else if (step.kind === "speak" && binding.reused_by === undefined) problems.push(`${model}: the binding to "${upstream}" has a speak step with no voice call of its own to follow (it needs reused_by)`);
        }
      }
      if (kind !== undefined && kind !== "wavespeed" && binding.output_field !== undefined) problems.push(`${model}: the binding to "${upstream}" has an output_field, which only a WaveSpeed binding reads`);
      if (kind === "openrouter" && binding.api === undefined) problems.push(`${model}: the binding to "${upstream}" has no api, which an OpenRouter binding needs`);
      if (kind !== undefined && kind !== "openrouter" && binding.api !== undefined) problems.push(`${model}: the binding to "${upstream}" has an api, which only an OpenRouter binding reads`);
      if (kind === "openrouter" && binding.api === "music" && binding.prompt_field === undefined) problems.push(`${model}: the binding to "${upstream}" has no prompt_field, which an OpenRouter music binding sends as its message`);
      problems.push(...bindingFieldProblems(model, binding));
      if (kind !== "wavespeed") {
        for (const [param, drop] of Object.entries(binding.drops ?? {})) {
          if (drop === "*" && sentByWaveSpeed.has(param)) problems.push(`${model}: the binding to "${upstream}" drops "${param}" whatever its value, which the WaveSpeed binding sends`);
        }
      }
    }
    models[model] = [...bindings].sort((a, b) => a.weight - b.weight);
  }
  for (const [model, { model: next }] of Object.entries(followedBy)) {
    if (models[next] === undefined) problems.push(`${model}: followed_by names "${next}", which has no bindings`);
    if (followedBy[next] !== undefined) problems.push(`${model}: followed_by names "${next}", which another call follows`);
    for (const { upstream } of models[next] === undefined ? [] : models[model]!) {
      if (!models[next]!.some((b) => b.upstream === upstream)) problems.push(`${model}: it is bound to "${upstream}", which "${next}" (followed_by) is not`);
    }
  }
  for (const name of Object.keys(raw.routing?.models ?? {})) {
    if (models[name] === undefined) problems.push(`${name}: the override names a model that has no bindings`);
  }
  /**
   * One LLM route with the deployment's weights, its problems reported.
   * @param route - The route.
   * @param label - What problems call it.
   * @param override - The deployment's weights for this route list, by prefix.
   * @returns The route with effective weights, lowest first.
   */
  const llmRoute = (route: LlmRoute, label: string, override: Record<string, { weights: Record<string, number> }> | undefined): LlmRoute => {
    const upstreams = overridden(label, route.upstreams, override?.[route.prefix]?.weights, problems);
    checkList(label, upstreams, raw.upstreams, problems);
    return { prefix: route.prefix, upstreams: [...upstreams].sort((a, b) => a.weight - b.weight) };
  };
  const llm: ProviderConfig["llm"] = {
    routes: (raw.llm?.routes ?? []).map((r) => llmRoute(r, `LLM route "${r.prefix}"`, raw.routing?.llm)),
    understand_routes: (raw.llm?.understand_routes ?? []).map((r) => llmRoute(r, `LLM understand route "${r.prefix}"`, raw.routing?.understand)),
    vendor_ids: raw.llm?.vendor_ids ?? {},
    openrouter_backends: raw.llm?.openrouter_backends ?? {},
    openrouter_ignore: raw.llm?.openrouter_ignore ?? {},
    prices: raw.llm?.prices ?? {},
    openrouter_prices: raw.llm?.openrouter_prices ?? {},
    openrouter_states_quantization: raw.llm?.openrouter_states_quantization ?? [],
    openrouter_prices_at: raw.llm?.openrouter_prices_at,
    openrouter_quantizations: raw.llm?.openrouter_quantizations ?? [...OPENROUTER_QUANTIZATIONS],
    gemini_inline_max_bytes: raw.llm?.gemini_inline_max_bytes ?? GEMINI_INLINE_MAX_BYTES,
    gemini_file_poll_ms: raw.llm?.gemini_file_poll_ms ?? GEMINI_FILE_POLL_MS,
  };
  /**
   * Report, for one list of LLM routes, an override naming a prefix no route has and an
   * upstream of a kind no adapter of that list speaks to.
   * @param routes - The routes, overrides applied.
   * @param override - The deployment's weights for the list, by prefix.
   * @param speaks - Whether an adapter of this list speaks to a kind.
   * @param list - What the list's routes are called: "route" or "understand route".
   * @param adapter - What its adapters are called: "LLM" or "understand".
   */
  const checkRoutes = (routes: LlmRoute[], override: Record<string, unknown> | undefined, speaks: (kind: string) => boolean, list: string, adapter: string): void => {
    for (const prefix of Object.keys(override ?? {})) {
      if (!routes.some((r) => r.prefix === prefix)) problems.push(`LLM ${list} "${prefix}": the override names a prefix no ${list} has`);
    }
    for (const route of routes) {
      for (const { upstream } of route.upstreams) {
        const kind = raw.upstreams[upstream]?.kind;
        if (kind !== undefined && !speaks(kind)) {
          problems.push(`LLM ${list} "${route.prefix}": upstream "${upstream}" is of kind "${kind}", which no ${adapter} adapter speaks to`);
        }
      }
    }
  };
  checkRoutes(llm.routes, raw.routing?.llm, hasLlmAdapter, "route", "LLM");
  checkRoutes(llm.understand_routes, raw.routing?.understand, hasUnderstandAdapter, "understand route", "understand");
  const exclusive = exclusiveOf(raw.upstreams, models, { switches, gatewayNames, gatewayOnly }, llm, problems);
  if (problems.length > 0) throw new ProviderConfigError(problems);
  return { upstreams: raw.upstreams, models, rejects, switches, followedBy, llm, gatewayOnly, ...(exclusive === undefined ? {} : { exclusive }) };
}

/**
 * The problems with how one binding follows its model's switch: a binding of a switched model names its upstream's model
 * for exactly the values the switch lists, and never binds or drops the switch param, which only chooses the model and
 * is sent to no upstream; a param switched on by any value (`"*"`) is material of the run, so every binding sends it.
 * @param model - The model.
 * @param binding - One of its bindings, as written.
 * @param modelBy - The model's switch, when it has one.
 * @returns The problem lines.
 */
function switchProblems(model: string, binding: z.infer<typeof bindingSchema>, modelBy: ModelSwitch | undefined): string[] {
  const at = `${model}: the binding to "${binding.upstream}"`;
  const ids = binding.model_id_by;
  if (modelBy === undefined) return ids === undefined ? [] : [`${at} has model_id_by, but the model declares no model_by`];
  const named = ids ?? {};
  const problems = [
    ...Object.keys(modelBy.values).filter((value) => !Object.hasOwn(named, value))
      .map((value) => `${at} names no model for value "${value}" of "${modelBy.param}", which the model switches on`),
    ...Object.keys(named).filter((value) => !Object.hasOwn(modelBy.values, value))
      .map((value) => `${at} names a model for value "${value}" of "${modelBy.param}", which the model does not switch on`),
  ];
  if (byPresence(modelBy)) {
    if (binding.params?.[modelBy.param] === undefined) problems.push(`${at} does not bind "${modelBy.param}", which it is sent as well as switched by`);
    return problems;
  }
  if (binding.params?.[modelBy.param] !== undefined) problems.push(`${at} binds "${modelBy.param}", which only chooses the model`);
  if (binding.drops?.[modelBy.param] !== undefined) problems.push(`${at} drops "${modelBy.param}", which only chooses the model`);
  return problems;
}

/**
 * Whether a switch goes by the param being filled at all (`"*"`) rather than by its value.
 * @param modelBy - The switch.
 * @returns True for a switch on any value.
 */
function byPresence(modelBy: ModelSwitch): boolean {
  return Object.hasOwn(modelBy.values, "*");
}

/**
 * The upstream model a binding sends a run to: the one its switch lists for the run's value of the switch param, else
 * its `model_id`.
 * @param binding - The binding.
 * @param params - The run's params.
 * @returns The upstream's model id.
 */
export function modelIdOf(binding: MediaBinding, params: Readonly<Record<string, unknown>>): string {
  const ids = binding.model_id_by;
  const key = ids === undefined || binding.switch_param === undefined ? undefined : chosenKey(ids, params[binding.switch_param]);
  return ids === undefined || key === undefined ? binding.model_id : ids[key]!;
}

/**
 * Words joined as a list is said: "a", "a or b", "a, b or c".
 * @param words - The words.
 * @returns The list.
 */
function orList(words: readonly string[]): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)!}`;
}

/**
 * The exclusive upstream and its generated bindings, its problems reported: at most one upstream is exclusive, its kind
 * speaks every kind of call, and no file binds a model or lists a route on it by hand.
 * @param upstreams - The declared upstreams.
 * @param models - Each media model's bindings, weights applied.
 * @param declared - What the files say of the gateway's side of a model, by model.
 * @param declared.switches - Its switch (`model_by`): the param and the gateway's model id for each value.
 * @param declared.gatewayNames - The gateway's id for it (`gateway_model`), where it differs from ours.
 * @param declared.gatewayOnly - Its own steps, for a model only the gateway serves.
 * @param llm - The LLM routes, weights applied.
 * @param problems - Where problems go.
 * @returns The exclusive upstream, or undefined when none is declared or it cannot carry every call.
 */
function exclusiveOf(upstreams: Record<string, UpstreamDecl>, models: Record<string, MediaBinding[]>, { switches, gatewayNames, gatewayOnly }: { switches: Record<string, ModelSwitch>; gatewayNames: Record<string, string>; gatewayOnly: Record<string, GatewayStep[]> }, llm: ProviderConfig["llm"], problems: string[]): ProviderConfig["exclusive"] {
  for (const [name, decl] of Object.entries(upstreams)) {
    if (decl.price_refresh_ms !== undefined && decl.exclusive !== true) problems.push(`upstream "${name}" sets price_refresh_ms, which only the exclusive upstream reads`);
  }
  const names = Object.keys(upstreams).filter((name) => upstreams[name]!.exclusive === true);
  if (names.length > 1) problems.push(`upstreams ${names.map((n) => `"${n}"`).join(" and ")} are both exclusive; at most one upstream is`);
  const [upstream] = names;
  if (upstream === undefined) return undefined;
  for (const [model, bindings] of Object.entries(models)) {
    if (bindings.some((b) => b.upstream === upstream)) problems.push(`${model}: upstream "${upstream}" is exclusive; its bindings are generated, never written`);
  }
  for (const [list, routes] of [["route", llm.routes], ["understand route", llm.understand_routes]] as const) {
    for (const route of routes) {
      if (route.upstreams.some((u) => u.upstream === upstream)) problems.push(`LLM ${list} "${route.prefix}": upstream "${upstream}" is exclusive; its calls are routed to it, never listed`);
    }
  }
  const decl = upstreams[upstream]!;
  const media = mediaAdapter(decl.kind);
  const missing = [
    ...(media === undefined ? ["media"] : []),
    ...(hasLlmAdapter(decl.kind) ? [] : ["LLM"]),
    ...(hasUnderstandAdapter(decl.kind) ? [] : ["understand"]),
    ...(messagesSpeakerOf(decl.kind) === undefined ? ["Messages"] : []),
  ];
  if (missing.length > 0 || media === undefined) {
    problems.push(`upstream "${upstream}" is exclusive, so its kind must speak media, LLM, understand and Messages calls; kind "${decl.kind}" speaks no ${orList(missing)} call`);
    return undefined;
  }
  const bindings = Object.fromEntries(Object.entries(models).map(([model, list]) => {
    // The extra steps are the reseller's that has them, or a gateway-only model's own: the gateway runs them as models of its own.
    const declared = gatewayOnly[model] ?? list.find((b) => (b.extra_steps ?? []).length > 0)?.extra_steps ?? [];
    const steps = declared.flatMap((step) => {
      const endpoint = media.stepModels?.[step.kind];
      if (endpoint === undefined) {
        problems.push(`${model}: the exclusive upstream "${upstream}" runs no ${step.kind} step`);
        return [];
      }
      return [{ kind: step.kind, endpoint, at: step.at, ...(step.for_param === undefined ? {} : { for_param: step.for_param }), ...(step.optional === undefined ? {} : { optional: step.optional }) }];
    });
    const reusedBy = list.find((b) => b.reused_by !== undefined)?.reused_by;
    const binding: MediaBinding = {
      upstream,
      weight: 0,
      model_id: Object.hasOwn(gatewayNames, model) ? gatewayNames[model]! : model,
      ...(Object.hasOwn(switches, model) ? { model_id_by: switches[model]!.values, switch_param: switches[model]!.param } : {}),
      prompt_field: "prompt",
      passthrough: true,
      ...(steps.length === 0 ? {} : { extra_steps: steps }),
      ...(reusedBy === undefined ? {} : { reused_by: reusedBy }),
      pricing: undefined,
    };
    return [model, binding];
  }));
  return { upstream, priceRefreshMs: decl.price_refresh_ms ?? PRICE_REFRESH_MS, bindings };
}

/**
 * The exclusive upstream a key set's calls go to alone: the deployment's keys, once they hold its key (inner#2339). An
 * account's own keys never reach it.
 * @param config - The validated configuration.
 * @param keys - The key set a call runs on.
 * @returns The upstream, or undefined when the calls route as before.
 */
export function exclusiveOn(config: ProviderConfig, keys: KeySet): string | undefined {
  const upstream = config.exclusive?.upstream;
  return upstream !== undefined && keys.owner === "deployment" && hasKey(keys, upstream) ? upstream : undefined;
}

/**
 * A model's binding on one upstream: the exclusive upstream's generated one, or one the files write.
 * @param config - The validated configuration.
 * @param model - Our model id.
 * @param upstream - The upstream.
 * @returns The binding, or undefined when the model is not bound there.
 */
export function bindingOn(config: ProviderConfig, model: string, upstream: string): MediaBinding | undefined {
  if (upstream === config.exclusive?.upstream) return Object.hasOwn(config.exclusive.bindings, model) ? config.exclusive.bindings[model] : undefined;
  return config.models[model]?.find((b) => b.upstream === upstream);
}

/**
 * The routing candidates of one model: the exclusive upstream alone on the deployment's keys that hold its key.
 * @param config - The validated configuration.
 * @param model - Our model id.
 * @param keys - The key set the call runs on.
 * @returns One candidate per binding, with effective weights.
 * @throws {Error} When the model has no bindings.
 * @throws {MalformedKey} When an account's key is not printable ASCII.
 */
export function candidatesOf(config: ProviderConfig, model: string, keys: KeySet): Candidate[] {
  const bindings = config.models[model];
  if (bindings === undefined) throw new Error(`Model ${model} has no upstream bindings`);
  const exclusive = exclusiveOn(config, keys);
  if (exclusive !== undefined) return [candidateOf(config, exclusive, 0, keys)];
  // A gateway-only model's one upstream is the gateway, unconfigured on keys that cannot reach it (inner#2370).
  if (Object.hasOwn(config.gatewayOnly, model) && config.exclusive !== undefined) return [candidateOf(config, config.exclusive.upstream, 0, keys)];
  return bindings.map((b) => candidateOf(config, b.upstream, b.weight, keys));
}

/**
 * One upstream as a routing candidate.
 * @param config - The validated configuration.
 * @param upstream - The upstream.
 * @param weight - Its effective weight.
 * @param keys - The key set the call runs on.
 * @returns The candidate.
 * @throws {MalformedKey} When an account's key is not printable ASCII.
 */
export function candidateOf(config: ProviderConfig, upstream: string, weight: number, keys: KeySet): Candidate {
  return { upstream, weight, configured: hasKey(keys, upstream), envVar: config.upstreams[upstream]!.key_env };
}

/**
 * The values a drop serves a run at.
 * @param drop - One entry of a binding's `drops`, or none.
 * @returns Its listed values; undefined for a drop of every value (`"*"`, `{ all_values }`) and for no drop.
 */
export function droppedValues(drop: NonNullable<MediaBinding["drops"]>[string] | undefined): readonly (string | number | boolean)[] | undefined {
  if (Array.isArray(drop)) return drop;
  return typeof drop === "object" && "values" in drop ? drop.values : undefined;
}

/**
 * The problems with a param whose spelling another param decides (`values_by`): the deciding param exists, and the table
 * holds every pair of offered values, none missing and none of a value neither param offers.
 * @param at - The model and upstream, to name the binding by.
 * @param param - The param.
 * @param bound - Its binding.
 * @param params - The model's catalog params.
 * @returns The problem lines.
 */
function valuesByProblems(at: string, param: string, bound: ParamBinding, params: CatalogShape["models"][number]["params"]): string[] {
  if (bound.values_by === undefined) return [];
  const { param: decider, values: table } = bound.values_by;
  if (params[decider] === undefined) return [`${at} spells "${param}" by param "${decider}", which the model does not have`];
  const deciding = (params[decider].values ?? []).map(String);
  const spelled = (params[param]?.values ?? []).map(String).filter((value) => value !== String(bound.absent_value));
  const problems = Object.keys(table).filter((by) => !deciding.includes(by)).map((by) => `${at} spells "${param}" for value "${by}" of "${decider}", which the param does not offer`);
  for (const by of deciding) {
    const row = table[by] ?? {};
    problems.push(
      ...spelled.filter((value) => row[value] === undefined).map((value) => `${at} has no spelling of value "${value}" of "${param}" for value "${by}" of "${decider}"`),
      ...Object.keys(row).filter((value) => !spelled.includes(value)).map((value) => `${at} spells value "${value}" of "${param}", which the param does not offer`),
    );
  }
  return problems;
}

/**
 * The problems with how one binding covers a model's params: each param bound or dropped exactly once, offered values only,
 * item sub-fields the catalog item has, and a voice map wherever a reseller takes our voices.
 * @param model - The model.
 * @param binding - One of its bindings.
 * @param params - The model's catalog params.
 * @param kind - The kind of the binding's upstream.
 * @returns The problem lines.
 */
function coverageProblems(model: string, binding: MediaBinding, params: CatalogShape["models"][number]["params"], kind: string | undefined): string[] {
  const problems: string[] = [];
  // A switch param chooses the model and is sent to no upstream, but for one switched on by any value (`switchProblems`).
  const chooser = binding.switch_param;
  const at = `${model}: "${binding.upstream}"`;
  for (const param of Object.keys(binding.drops ?? {})) {
    if (params[param] === undefined) problems.push(`${at} drops param "${param}", which the model does not have`);
  }
  for (const step of binding.extra_steps ?? []) {
    if (step.for_param !== undefined && params[step.for_param] === undefined) problems.push(`${at} has a ${step.kind} step for param "${step.for_param}", which the model does not have`);
  }
  // A param that decides another's spelling is sent by it.
  const deciders = new Set(Object.values(binding.params ?? {}).flatMap((p) => (p.values_by === undefined ? [] : [p.values_by.param])));
  for (const [param, bound] of Object.entries(binding.params ?? {})) problems.push(...valuesByProblems(at, param, bound, params));
  for (const [param, declared] of Object.entries(params)) {
    const bound = binding.params?.[param];
    const dropped = binding.drops?.[param];
    if (bound === undefined && dropped === undefined && param !== chooser && !deciders.has(param)) problems.push(`${at} neither binds nor drops param "${param}"`);
    if (bound !== undefined && dropped !== undefined) problems.push(`${at} both binds and drops param "${param}"`);
    const offered = declared.values === undefined ? undefined : new Set(declared.values.map(String));
    for (const value of [...(bound?.supported ?? []), ...(droppedValues(dropped) ?? [])]) {
      // "" is a value that sends nothing, not one the param offers.
      if (offered !== undefined && value !== "" && !offered.has(String(value))) problems.push(`${at} lists value "${String(value)}" of "${param}", which the param does not offer`);
    }
    if (Array.isArray(dropped) && dropped.some((v) => v !== false && v !== "")) {
      problems.push(`${at} drops "${param}" for ${JSON.stringify(dropped)} without saying why its default gives those values; write { values, equivalent }`);
    }
    if (bound?.item_fields !== undefined) {
      if (declared.type !== "items") problems.push(`${at} gives item_fields to "${param}", which is not a list of items`);
      else {
        for (const sub of Object.keys(bound.item_fields)) {
          if (declared.fields?.[sub] === undefined) problems.push(`${at} maps sub-field "${sub}" of "${param}", which the catalog item does not have`);
        }
      }
    }
    if (declared.remote_source === "voices" && bound !== undefined && kind !== "wavespeed" && binding.voice_map?.[param] === undefined) {
      problems.push(`${at} takes voices in "${param}" without a voice_map`);
    }
  }
  return problems;
}

/**
 * The problems with a model's switch against its catalog params: the param exists, and each value it lists is one the
 * param offers.
 * @param model - The model.
 * @param modelBy - Its switch, when it has one.
 * @param params - Its catalog params.
 * @returns The problem lines.
 */
function switchValueProblems(model: string, modelBy: ModelSwitch | undefined, params: CatalogShape["models"][number]["params"]): string[] {
  if (modelBy === undefined) return [];
  const declared = params[modelBy.param];
  if (declared === undefined) return [`${model}: the model switches by param "${modelBy.param}", which the model does not have`];
  const offered = declared.values === undefined ? undefined : new Set(declared.values.map(String));
  return Object.entries(modelBy.values).flatMap(([value, id]) => (value === "*" || offered === undefined || offered.has(value)
    ? []
    : [`${model}: the model switches to "${id}" for value "${value}" of "${modelBy.param}", which the param does not offer`]));
}

/**
 * The problems with a model's second call against the catalog: the param that asks for it exists, every value it gives
 * the second model is one that model offers, and a param it carries over has a value for each of its own.
 * @param model - The model.
 * @param followed - Its `followed_by`, when it has one.
 * @param catalog - Our models and their params.
 * @returns The problem lines.
 */
function followedProblems(model: CatalogShape["models"][number], followed: FollowedBy | undefined, catalog: CatalogShape): string[] {
  if (followed === undefined) return [];
  const next = catalog.models.find((m) => m.name === followed.model)?.params ?? {};
  const given = [...Object.entries(followed.params), ...Object.entries(followed.values).flatMap(([param, table]) => Object.values(table).map((value) => [param, value] as const))];
  return [
    ...(model.params[followed.param] === undefined ? [`${model.name}: followed_by waits for param "${followed.param}", which the model does not have`] : []),
    ...given.filter(([param, value]) => !(next[param]?.values ?? []).some((v) => v === value))
      .map(([param, value]) => `${model.name}: followed_by gives "${followed.model}" "${String(value)}" for "${param}", which it does not offer`),
    ...Object.entries(followed.values).flatMap(([param, table]) => (model.params[param]?.values ?? []).filter((v) => !Object.hasOwn(table, String(v)))
      .map((v) => `${model.name}: followed_by has no value of "${param}" for "${String(v)}"`)),
  ];
}

/**
 * Check every binding against our catalog.
 * @param config - The validated configuration.
 * @param catalog - Our models and their params.
 * @throws {ProviderConfigError} Listing every mismatch.
 */
export function assertBindsCatalog(config: ProviderConfig, catalog: CatalogShape): void {
  const problems: string[] = [];
  for (const model of catalog.models) {
    const { name, params } = model;
    const bindings = config.models[name];
    if (Object.hasOwn(config.gatewayOnly, name)) continue;
    if (bindings === undefined || bindings.length === 0) {
      problems.push(`${name}: the catalog model has no upstream binding`);
      continue;
    }
    const pools = new Set(Object.values(params).flatMap((p) => (p.joins === undefined ? [] : [p.joins])));
    problems.push(...followedProblems(model, Object.hasOwn(config.followedBy, name) ? config.followedBy[name] : undefined, catalog));
    problems.push(...switchValueProblems(name, Object.hasOwn(config.switches, name) ? config.switches[name] : undefined, params));
    for (const binding of bindings) {
      problems.push(...coverageProblems(name, binding, params, config.upstreams[binding.upstream]?.kind));
      // A joined slot is named in the prompt by its pool's mention, so every binding writes one.
      for (const pool of pools) {
        if (binding.mentions?.[pool] === undefined) problems.push(`${name}: "${binding.upstream}" has no mentions template for "${pool}", which other params join`);
      }
      for (const [param, bound] of Object.entries(binding.params ?? {})) {
        const declared = params[param];
        if (declared === undefined) {
          problems.push(`${name}: "${binding.upstream}" binds param "${param}", which the model does not have`);
          continue;
        }
        if (declared.values === undefined) continue;
        const offered = new Set(declared.values.map(String));
        for (const value of Object.keys(bound.values ?? {})) {
          if (!offered.has(value)) problems.push(`${name}: "${binding.upstream}" maps value "${value}" of "${param}", which the param does not offer`);
        }
        if (bound.absent_value !== undefined && !offered.has(String(bound.absent_value))) {
          problems.push(`${name}: "${binding.upstream}" sends nothing for value "${String(bound.absent_value)}" of "${param}", which the param does not offer`);
        }
      }
    }
  }
  if (problems.length > 0) throw new ProviderConfigError(problems);
}
