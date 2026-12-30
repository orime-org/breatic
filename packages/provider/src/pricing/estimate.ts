// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

import { dialogueSchema, dialogueTurns } from "@provider/pricing/dialogue.js";
import { evaluationMessage, holds, pixelFields, type PriceContract, priceUsd } from "@provider/pricing/evaluate.js";

/**
 * How the caller wants its upstream chosen: `default` is by weight for a language model and by price for a media run
 * (inner#2160), `cheapest` by price, `upstream` only the one named.
 */
export type Route =
  | { mode: "default" }
  | { mode: "upstream"; upstream: string }
  | { mode: "cheapest" };

/** One run as the application layer prepared it for an estimate. */
export interface EstimateInput {
  /** Our params after placeholders and joins. */
  params: Record<string, unknown>;
  prompt: string;
  /** Clip lengths of the sources whose every clip length is known, by our param name. */
  durations: Record<string, number[]>;
  /** The pixels (width times height) of each frame of the sources whose every frame size is known, by our param name. */
  pixels?: Readonly<Record<string, readonly number[]>>;
  /** The required sources not yet picked, each standing in as one placeholder. */
  placeholders: string[];
  /** The sources sent without every clip length known. */
  durationsMissing: string[];
  /**
   * The caller's clones, the whole truth when present: a clone call an upstream holds is left out, one it does not
   * hold is priced. Absent when the caller does not know them (the browser): a clone call is then priced and the
   * estimate is an upper bound.
   */
  known?: {
    /** Source url to the sha256 key of the asset behind it. */
    sourceKeys: Readonly<Record<string, string>>;
    /** The caller's live clones on every upstream. */
    clones: readonly HeldClone[];
  };
}

/** What a clone is of. */
export type CloneKind = "voice" | "vocal";

/** One live clone the caller holds; other fields, such as the upstream's id for it, may come along. */
export interface HeldClone {
  upstream: string;
  kind: CloneKind;
  /** The source asset's sha256. */
  sourceKey: string;
}

/**
 * The cache key of the clone one call makes, from the url that call reads (`stepSource`): a voice or vocal clone is
 * keyed by that url's sha256.
 * @param kind - The call's kind (`voice` for a binding's own call when it has `reused_by`).
 * @param param - The param the call reads its source from (`reused_by` for a voice, the step's `for_param` otherwise).
 * @param params - Our params.
 * @param sourceKeys - Source url to the sha256 key of the asset behind it.
 * @returns The kind and key, or undefined for a call that makes no clone or a source without a key.
 */
export function cloneKeyOf(
  kind: string,
  param: string | undefined,
  params: Readonly<Record<string, unknown>>,
  sourceKeys: Readonly<Record<string, string>>,
): { kind: CloneKind; sourceKey: string } | undefined {
  if (param === undefined || !makesClone(kind)) return undefined;
  const url = stepSource(params, param);
  const sha = url === undefined ? undefined : sourceKeys[url];
  if (sha === undefined) return undefined;
  return { kind, sourceKey: sha };
}

/**
 * Whether a call of this kind makes a clone, so a clone the upstream holds lets a run skip it; a binding's own call
 * is one when it has `reused_by` (kind `voice`).
 * @param kind - The call's kind.
 * @returns True for a voice or vocal clone.
 */
function makesClone(kind: string): kind is CloneKind {
  return kind === "voice" || kind === "vocal";
}

/**
 * The clone an upstream holds for a key, among the caller's live clones.
 * @param clones - The caller's live clones.
 * @param upstream - The upstream.
 * @param key - The clone's kind and key (`cloneKeyOf`); undefined for a call that makes none.
 * @returns The clone, or undefined when the upstream holds none for the key.
 */
export function heldClone<T extends HeldClone>(clones: readonly T[], upstream: string, key: { kind: CloneKind; sourceKey: string } | undefined): T | undefined {
  return key === undefined ? undefined : clones.find((c) => c.upstream === upstream && c.kind === key.kind && c.sourceKey === key.sourceKey);
}

/**
 * Whether a param asks for the extra step that names it: supplied, and not a
 * switch turned off. A switch's `false` is still a value the user set.
 * @param value - The value of the step's `for_param`.
 * @returns True when the run takes the step.
 */
export function stepRequested(value: unknown): boolean {
  return isPresent(value) && value !== false;
}

/**
 * Whether an extra step makes its one call on a run.
 * @param step - The step.
 * @param step.for_param - The param it serves.
 * @param params - Our params.
 * @returns True for a step that serves no param, or whose param asks for it (`stepRequested`).
 */
export function stepRuns(step: { for_param?: string }, params: Readonly<Record<string, unknown>>): boolean {
  return step.for_param === undefined || stepRequested(params[step.for_param]);
}

/**
 * The url a step reads: its param's value.
 * @param params - Our params.
 * @param param - The param the step serves.
 * @returns The url, or undefined when the param carries none.
 */
export function stepSource(params: Readonly<Record<string, unknown>>, param: string | undefined): string | undefined {
  const url = params[param ?? ""];
  return typeof url === "string" && url !== "" ? url : undefined;
}

/** How sure an estimate is. */
export type EstimateBound = "exact" | "at_least" | "at_most" | "per_thousand_chars";

/** What one upstream would charge for a run. */
export interface Estimate {
  usd: number;
  bound: EstimateBound;
  upstream: string;
}

/**
 * Which of a model's upstreams this deployment can reach, in effective weight order. `fee` is the top-up fee buying an
 * upstream's credits adds to what the keys counted here pay it, as a fraction; absent when they pay none (an account's
 * own keys, or an upstream that declares none).
 */
export interface Availability {
  upstreams: { upstream: string; weight: number; configured: boolean; envVar: string; fee?: number }[];
  /**
   * The exclusive upstream every call on these keys goes to alone (inner#2339): a route that names another upstream is
   * served there as the default route is.
   */
  exclusive?: string;
}

/**
 * What a run on one upstream costs the keys that pay it: the upstream's estimate times one plus its top-up fee, the
 * way the actual cost is rated. Every estimate and every price choice reads an upstream's price through this.
 * @param estimate - The upstream's own estimate.
 * @param fee - Its top-up fee on these keys; none when absent.
 * @returns The estimate with the fee in it.
 */
export function withFee(estimate: Estimate, fee: number | undefined): Estimate {
  return fee === undefined || fee <= 0 ? estimate : { ...estimate, usd: estimate.usd * (1 + fee) };
}

/**
 * A second call a model's run makes on another model of ours once `param` is filled (inner#1696): the first call's
 * picture goes on as that model's `images`, beside `params` as they are and, for each of the run's own params in
 * `values`, the value listed for the run's. One run is both calls: it goes only where both can be made, and costs both.
 */
export const followedBySchema = z.strictObject({
  param: z.string().min(1),
  model: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  values: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))),
});

/** A second call a model's run makes on another model of ours. */
export type FollowedBy = z.infer<typeof followedBySchema>;

/**
 * The key a table of values answers a run's value with: the value itself, or `"*"`, which stands for any value there is.
 * @param table - The table: the models a switch lists, or their pricing rules.
 * @param value - The run's value; it comes from a request, so only the table's own keys are read.
 * @returns The key, or undefined when the table lists nothing for the value.
 */
export function chosenKey(table: Readonly<Record<string, unknown>>, value: unknown): string | undefined {
  if (!isPresent(value)) return undefined;
  if (Object.hasOwn(table, "*")) return "*";
  return Object.hasOwn(table, String(value)) ? String(value) : undefined;
}

/**
 * The call that follows a run's own.
 * @param followed - The model's `followed_by`, when it has one.
 * @param params - The run's params.
 * @returns The model and params of the second call, its `images` standing at the run's own until the first call's
 *   picture is there; undefined when nothing follows.
 */
export function followedRun(followed: FollowedBy | undefined, params: Readonly<Record<string, unknown>>): { model: string; params: Record<string, unknown> } | undefined {
  if (followed === undefined || !isPresent(params[followed.param])) return undefined;
  const carried = Object.entries(followed.values).flatMap(([param, table]) => {
    const key = chosenKey(table, params[param]);
    return key === undefined ? [] : [[param, table[key]]];
  });
  return { model: followed.model, params: { ...followed.params, ...Object.fromEntries(carried), images: params[followed.param] } };
}

/** A model's pricing on each of its upstreams; opaque to the caller, sent to the browser with the model list. */
export interface PricingRules {
  readonly model: string;
  /** The model vendor's own input limits, read in our param names, which no upstream takes a run past. */
  readonly rejects?: readonly Reject[];
  readonly upstreams: readonly unknown[];
  /** The second call a run makes once a param is filled, with that model's own rules. */
  readonly followed_by?: FollowedBy & { readonly rules: PricingRules };
}

/**
 * How one call on one upstream is priced: the upstream's published contract, WaveSpeed's
 * shape, `base_price` in millionths of a USD. The one definition the configuration load and
 * the browser both check against; an unknown key is refused.
 */
export const pricingRuleSchema = z.strictObject({
  kind: z.literal("formula"),
  base_price: z.number(),
  formula: z.string(),
  discount_rate: z.number(),
  /**
   * `at_most` when the formula prices the dearest case of something the run cannot know before it is sent (the shape
   * an input image gives the output), so its price is an upper bound.
   */
  bound: z.literal("at_most").optional(),
});

/** How one call on one upstream is priced. */
export type PricingRule = z.infer<typeof pricingRuleSchema>;

/**
 * One input limit of an upstream's own: a JSONata condition over the run, read as a pricing formula reads it except
 * that it is given no frame sizes (`get_pixels`): top-level fields under the upstream's names; values, and the
 * sub-fields of list items, as our catalog spells them. With it go the upstream's own words for the limit. A run it
 * holds for cannot go there. A limit announced for a date carries `from` (an ISO 8601 UTC time) and holds only from
 * then on.
 */
export const rejectSchema = z.strictObject({
  when: z.string().min(1),
  reason: z.string().min(1),
  from: z.iso.datetime().optional(),
  /** What the condition limits, for the application to tell the user; absent when no count says it. */
  limit: z
    .strictObject({
      /** Our param the limit is on; the prompt is `prompt`. */
      field: z.string().min(1),
      /**
       * Characters, lines, only the Chinese characters (CJK ideographs) of the value, its UTF-8 bytes, or the seconds a
       * media param runs.
       */
      measure: z.enum(["characters", "lines", "chinese_characters", "bytes", "seconds"]),
      max: z.number().nonnegative().optional(),
      min: z.number().nonnegative().optional(),
      /** Counted for each line or each list item rather than for the whole value. */
      per: z.enum(["line", "item"]).optional(),
    })
    .refine((l) => (l.max === undefined) !== (l.min === undefined), "a limit has exactly one of max and min")
    .optional(),
  /**
   * On a limit relaxed moderation alone sets, our param it is on, or `references` for all its references together, for
   * the application to tell the user which setting to change or that relaxed moderation is what to turn off.
   */
  relaxed: z.string().min(1).optional(),
});

/** One input limit: the condition a run breaks it on, and the words for it. */
export type Reject = z.infer<typeof rejectSchema>;

/**
 * One input limit of a model, as configured: a condition over our param names (the prompt as `prompt`), the words for it
 * (its vendor's, or ours for a run with relaxed moderation on) and the page that states it.
 */
export const vendorRejectSchema = rejectSchema.extend({ source: z.url() });

/**
 * Why an upstream cannot take a run: one of our param values it does not take, one of the model vendor's limits
 * or its own that the run breaks, or a check that could not be made on this run (one of those limits, or its
 * price, failed to evaluate), with the evaluator's message.
 */
export type RejectedInput =
  | { param: string; value: unknown }
  | {
    reason: string;
    /** The evaluator's message, when the check could not be made. */
    evaluationError?: string;
    /** What the broken condition limits, when its reject says. */
    limit?: InputLimit;
    /** The param relaxed moderation does not take as it is set, when its reject says. */
    relaxed?: string;
    /** How long the prompt the limit read is, in its measure, for a limit counting the whole prompt (not its lines). */
    size?: number;
  };

/** What one input limit counts and where it stops. */
export type InputLimit = NonNullable<Reject["limit"]>;

/**
 * What the browser needs to price a run on one upstream: the one description of the entry the
 * model list carries, checked whole wherever it is read back.
 */
const upstreamPricingSchema = z.looseObject({
  upstream: z.string(),
  /** The field the prompt is priced under; absent for a model that takes no prompt. */
  prompt_field: z.string().optional(),
  /** Our param name to the upstream's field, for the params whose names differ. */
  fields: z.record(z.string(), z.string()),
  pricing: pricingRuleSchema,
  /**
   * The rule for each value of a param that chooses the model a run is sent to, in place of `pricing`; null for a value
   * whose model has no price, which leaves its runs unpriced here.
   */
  pricing_by: z.strictObject({ param: z.string(), rules: z.record(z.string(), pricingRuleSchema.nullable()) }).optional(),
  /** Calls the run makes besides the model's own. */
  steps: z.array(z.looseObject({
    /** What the step does; a clone's kind keys the clone it makes. */
    kind: z.string(),
    /** The param the step serves; the step is skipped when it carries nothing. */
    for_param: z.string().optional(),
    pricing: pricingRuleSchema.optional(),
  })),
  /** The param whose source, once cloned, lets a later run skip the model's own call. */
  reused_by: z.string().optional(),
  /** Per param, the only values of ours this upstream takes; a run setting any other cannot go here. */
  limits: z.record(z.string(), z.array(z.union([z.string(), z.number(), z.boolean()]))).optional(),
  /** Per param holding voices, the voices this upstream has. */
  voices: z.record(z.string(), z.array(z.string())).optional(),
  /** The upstream's own input limits, in order. */
  rejects: z.array(rejectSchema).optional(),
  /** How a dialogue run's script is sent as turns, which the upstream's own limits read too. */
  dialogue: dialogueSchema.optional(),
  /** Per param, how the upstream names its references in the prompt (`{n}` from 1, `{i}` from 0). */
  mentions: z.record(z.string(), z.string()).optional(),
});

/** What the browser needs to price a run on one upstream. */
export type UpstreamPricing = z.infer<typeof upstreamPricingSchema>;

/** A model's pricing rules as the browser reads them back. */
const ownRulesSchema = z.looseObject({ model: z.string(), rejects: z.array(rejectSchema).optional(), upstreams: z.array(upstreamPricingSchema) });
const pricingRulesSchema = ownRulesSchema.extend({ followed_by: followedBySchema.extend({ rules: ownRulesSchema }).optional() });

const SAMPLE_TEXT = "x".repeat(1000);

/** A neutral reference the application writes into a prompt: `{{ref:{param}:{n}}}`. */
const REFERENCE = /\{\{ref:([\w-]+):(\d+)\}\}/g;

/**
 * The prompt with each neutral reference written the way an upstream names it; a reference to a param it has no template for stays as it is.
 * @param mentions - The upstream's template per param.
 * @param prompt - Our prompt.
 * @returns The prompt the upstream is sent.
 */
export function mentionsWritten(mentions: Readonly<Record<string, string>> | undefined, prompt: string): string {
  return prompt.replace(REFERENCE, (token, param: string, n: string) => {
    const template = mentions?.[param];
    return template === undefined ? token : template.replaceAll("{n}", n).replaceAll("{i}", String(Number(n) - 1));
  });
}

/**
 * The evaluator's shape of a rule.
 * @param rule - The rule.
 * @returns The contract.
 */
function contractOf(rule: PricingRule): PriceContract {
  return { basePrice: rule.base_price, formula: rule.formula, discountRate: rule.discount_rate };
}

/**
 * Whether a value carries anything to send.
 * @param value - The value.
 * @returns False for null, undefined, an empty string or an empty list.
 */
export function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string" || Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * Whether any formula calls `fn` on this field.
 * @param formulas - The formulas.
 * @param fn - `get_duration` or `$length`.
 * @param field - The upstream field.
 * @returns True when some formula does.
 */
function billsBy(formulas: readonly string[], fn: string, field: string): boolean {
  const call = new RegExp(`${fn.replace("$", "\\$")}\\(\\s*${field}\\b`);
  return formulas.some((f) => call.test(f));
}

/**
 * Whether any formula names this field.
 * @param formulas - The formulas.
 * @param field - The upstream field.
 * @returns True when some formula does.
 */
function reads(formulas: readonly string[], field: string): boolean {
  const name = new RegExp(`\\b${field}\\b`);
  return formulas.some((f) => name.test(f));
}

/**
 * How an upstream names our params.
 * @param rule - The upstream's pricing entry.
 * @returns The upstream field of one of our params.
 */
function fieldNamer(rule: UpstreamPricing): (param: string) => string {
  return (param) => rule.fields[param] ?? param;
}

/**
 * The fields a binding writes our params to, by the binding, whatever a run sends.
 * @param rule - The upstream's pricing.
 * @returns The field names.
 */
function boundFields(rule: UpstreamPricing): ReadonlySet<string> {
  return new Set(Object.values(rule.fields));
}

/**
 * What was measured of a run's media, under the fields its params go to: the values of params one field takes together
 * are one list, and a param written under another field name is also read by our own name, unless the binding gives that
 * name to a field. A formula can then bill one kind of clip in a shared list (OpenRouter bills the reference videos of
 * `input_references`, not its pictures or voices).
 * @param measured - The measures of each param, by our name.
 * @param fieldOf - The field each of our params goes under.
 * @param taken - The fields the binding writes, whose names our own params never take over.
 * @returns The measures by field.
 */
function byField(measured: Readonly<Record<string, readonly number[]>>, fieldOf: (param: string) => string, taken: ReadonlySet<string>): Record<string, readonly number[]> {
  const read: Record<string, readonly number[]> = {};
  for (const [param, values] of Object.entries(measured)) {
    const field = fieldOf(param);
    read[field] = [...(read[field] ?? []), ...values];
  }
  for (const [param, values] of Object.entries(measured)) {
    if (fieldOf(param) !== param && !taken.has(param)) read[param] = values;
  }
  return read;
}

/**
 * A run in some field names, as formulas and conditions read it: the params it is sent (a param left out or empty
 * is not) under their fields, clip lengths and frame sizes under the same fields (`byField`); the prompt is the caller's
 * to place. Params one field takes together (OpenRouter's `input_references`) are read as one list of all their entries,
 * as they are sent.
 * @param input - The prepared run.
 * @param fieldOf - The field each of our params goes under (an upstream's `fieldNamer`); our own names when left out.
 * @param taken - The fields the binding writes, whose names our own params never take over.
 * @returns The fields, the clip lengths and the frame sizes.
 */
function runIn(input: EstimateInput, fieldOf: (param: string) => string = (param) => param, taken: ReadonlySet<string> = new Set()): Record<"durations" | "pixels", Record<string, readonly number[]>> & { fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  for (const [param, value] of Object.entries(input.params)) {
    if (!isPresent(value)) continue;
    const field = fieldOf(param);
    fields[field] = field in fields ? [fields[field], value].flat() : value;
  }
  return { fields, durations: byField(input.durations, fieldOf, taken), pixels: byField(input.pixels ?? {}, fieldOf, taken) };
}

/**
 * What one upstream would charge for a run, and how sure that is; the prompt is priced as it is sent.
 * @param rule - The upstream's pricing.
 * @param input - The prepared run.
 * @param run - The run in the upstream's field names (`runIn`); its prompt field is set here.
 * @param run.fields - The fields.
 * @param run.durations - The clip lengths.
 * @param run.pixels - The frame sizes.
 * @returns The estimate.
 * @throws {jsonata.JsonataError} When a formula is not valid JSONata or fails to evaluate (a plain object, not an Error instance).
 * @throws {Error} When a formula gives no finite total_price for this run.
 */
async function estimateOn(rule: UpstreamPricing, input: EstimateInput, { fields, durations, pixels }: ReturnType<typeof runIn>): Promise<Estimate> {
  const fieldOf = fieldNamer(rule);
  const formulas = [rule.pricing.formula, ...rule.steps.map((s) => s.pricing?.formula ?? "")];
  let unknown = input.placeholders.some((p) => reads(formulas, fieldOf(p)))
    || input.durationsMissing.some((p) => billsBy(formulas, "get_duration", fieldOf(p)) || (!boundFields(rule).has(p) && billsBy(formulas, "get_duration", p)));
  const promptField = rule.prompt_field;
  const textPriced = promptField !== undefined && input.prompt === "" && billsBy(formulas, "$length", promptField);
  const ownClones = rule.reused_by !== undefined && isPresent(input.params[rule.reused_by]);
  const stepClones = rule.steps.some((s) => makesClone(s.kind) && stepRuns(s, input.params));
  const { known } = input;

  /**
   * The run's price with the prompt field set to one value. A clone call this upstream holds is left out; one the
   * caller does not know about is counted for the upper bound and left out of the price every run pays.
   * @param prompt - What the prompt field carries.
   * @param everyRun - Whether to leave out every clone call the caller does not know is made.
   * @returns USD.
   */
  const priceAt = async (prompt: string, everyRun: boolean): Promise<number> => {
    if (promptField !== undefined) fields[promptField] = mentionsWritten(rule.mentions, prompt);
    /**
     * Whether one call is left out.
     * @param clone - Whether the call makes a clone, which a held one lets the run skip.
     * @param kind - The call's kind.
     * @param param - The param it reads its source from.
     * @returns True when it is.
     */
    const skipped = (clone: boolean, kind: string, param: string | undefined): boolean =>
      clone && (known === undefined
        ? everyRun
        : heldClone(known.clones, rule.upstream, cloneKeyOf(kind, param, input.params, known.sourceKeys)) !== undefined);
    let usd = skipped(ownClones, "voice", rule.reused_by) ? 0 : await priceUsd(contractOf(rule.pricing), fields, durations, pixels);
    for (const step of rule.steps) {
      if (step.pricing === undefined) continue;
      if (stepRuns(step, input.params) && !skipped(makesClone(step.kind), step.kind, step.for_param)) usd += await priceUsd(contractOf(step.pricing), fields, durations, pixels);
    }
    return usd;
  };

  const usd = await priceAt(input.prompt, false);
  const everyRun = await priceAt(input.prompt, true);
  if (textPriced) {
    if (everyRun === 0) return { usd: await priceAt(SAMPLE_TEXT, true), bound: "per_thousand_chars", upstream: rule.upstream };
    unknown = true;
  }
  if (unknown) return { usd: everyRun, bound: "at_least", upstream: rule.upstream };
  // A price declared an upper bound, the model's own or a step's the run calls, bounds the whole; only a caller that
  // does not know its clones leaves a clone call in doubt.
  const declaredAtMost = rule.pricing.bound === "at_most"
    || rule.steps.some((s) => s.pricing?.bound === "at_most" && stepRuns(s, input.params));
  // A formula states the largest frame there is for one whose size is not known.
  const unsized = formulas.flatMap(pixelFields).some((field) => !pixels[field]?.length);
  return { usd, bound: declaredAtMost || unsized || (known === undefined && (ownClones || stepClones)) ? "at_most" : "exact", upstream: rule.upstream };
}

/**
 * Whether a limit holds at a time: always, or from the date it was announced for.
 * @param reject - The limit.
 * @param now - The time, in epoch milliseconds.
 * @returns True once it holds.
 */
export function inForce(reject: Reject, now = Date.now()): boolean {
  return reject.from === undefined || Date.parse(reject.from) <= now;
}

/**
 * Every one of some conditions in effect now that holds on a run, in order: one whose `from` is still to come is not
 * read.
 * @param rejects - The conditions, in order.
 * @param read - The run in the names they read.
 * @returns What each one tells, or its reason and the evaluator's message when it cannot be evaluated.
 */
async function allHeld(rejects: readonly Reject[], read: ReturnType<typeof runIn>): Promise<RejectedInput[]> {
  const now = Date.now();
  const held: RejectedInput[] = [];
  for (const reject of rejects) {
    if (!inForce(reject, now)) continue;
    const { when, from: _from, ...told } = reject;
    const { reason } = told;
    try {
      if (await holds(when, read.fields, read.durations)) held.push(told);
    } catch (error) {
      held.push({ reason, evaluationError: evaluationMessage(error) });
    }
  }
  return held;
}

/**
 * A refusal with how long the prompt is, when it broke a limit on the whole prompt's characters, Chinese characters or
 * bytes: the prompt
 * as the limit read it, each reference written the upstream's way and the slots' notes joined in.
 * @param refusal - What the run broke.
 * @param prompt - The prompt the limit read.
 * @returns The refusal, with `size` when its limit counts the whole prompt.
 */
function sized(refusal: RejectedInput, prompt: string): RejectedInput {
  const limit = "limit" in refusal ? refusal.limit : undefined;
  if (limit === undefined || limit.field !== "prompt" || limit.per !== undefined) return refusal;
  if (limit.measure === "bytes") return { ...refusal, size: new TextEncoder().encode(prompt).length };
  // The Han ideographs the shipped Chinese-character limits count (CJK Extension A and the unified block), read as they read.
  if (limit.measure === "chinese_characters") return { ...refusal, size: prompt.replace(/[^\u3400-\u4DBF\u4E00-\u9FFF]/gu, "").length };
  return limit.measure === "characters" ? { ...refusal, size: [...prompt].length } : refusal;
}

/**
 * One upstream's rule among a model's.
 * @param rules - A model's pricing rules.
 * @param upstream - The upstream.
 * @returns Its rule, if the model is priced there.
 */
function ruleOf(rules: PricingRules, upstream: string): UpstreamPricing | undefined {
  return (rules.upstreams as readonly UpstreamPricing[]).find((u) => u.upstream === upstream);
}

/**
 * Check pricing rules that came over the wire.
 * @param raw - What the model list carried.
 * @returns The rules.
 * @throws {Error} When they are not pricing rules.
 */
export function parsePricingRules(raw: unknown): PricingRules {
  const parsed = pricingRulesSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Not a model's pricing rules: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/**
 * Whether one upstream takes a run, and its estimate when it does. An upstream whose price for the run cannot be
 * computed (a formula that fails to evaluate or gives no finite price) cannot take it, so routing and every
 * estimate leave it out alike.
 * @param rule - The upstream's pricing entry.
 * @param input - The prepared run.
 * @param vendor - The model vendor's limits, read in our param names.
 * @returns Why it cannot take the run, or what it would charge.
 */
async function assessed(rule: UpstreamPricing, input: EstimateInput, vendor: readonly Reject[]): Promise<Assessment> {
  const allowed = [...Object.entries(rule.limits ?? {}), ...Object.entries(rule.voices ?? {})];
  const outside: RejectedInput[] = allowed.flatMap(([param, values]) => {
    const value = input.params[param];
    return isPresent(value) && !values.some((v) => String(v) === String(value)) ? [{ param, value }] : [];
  });
  const written = input.prompt === "" ? "" : mentionsWritten(rule.mentions, input.prompt);
  // The vendor's limits read our names, the upstream's own its fields; the vendor's are checked first.
  const run = runIn(input, fieldNamer(rule), boundFields(rule));
  if (rule.prompt_field !== undefined && written !== "") run.fields[rule.prompt_field] = written;
  // A dialogue goes as turns, and the upstream's limits on a turn read the turn it is sent.
  const turns = rule.dialogue === undefined ? undefined : dialogueTurns(rule.dialogue, input.params, written);
  if (rule.dialogue !== undefined && turns !== undefined) run.fields[rule.dialogue.field] = turns;
  const own = (await allHeld(rule.rejects ?? [], run)).map((hit) => sized(hit, written));
  const held = [...(await vendorRefusals(vendor, { ...input, prompt: written })), ...own];
  const [first, ...more] = [...outside, ...held];
  if (first !== undefined) return { refusals: [first, ...more] };
  try {
    return { estimate: await estimateOn(rule, input, run) };
  } catch (error) {
    const priceless = { reason: `${rule.upstream}'s price for this run could not be computed`, evaluationError: evaluationMessage(error) };
    return { refusals: [priceless] };
  }
}

/** One upstream's answer on a run: every reason it cannot take it, the first one first, or what it would charge. */
type Assessment = { refusals: readonly [RejectedInput, ...RejectedInput[]] } | { estimate: Estimate };

/**
 * The rejection half of `assess`, for tests and the body script.
 * @param rules - The model's pricing rules.
 * @param upstream - The upstream.
 * @param input - The prepared run.
 * @returns What `assess` rejects the run for; undefined when it takes the run or has no entry.
 */
export async function rejectedInput(rules: PricingRules, upstream: string, input: EstimateInput): Promise<RejectedInput | undefined> {
  const read = await assess(rules, upstream, input);
  return read !== undefined && "refusals" in read ? read.refusals[0] : undefined;
}

/**
 * An upstream's pricing for one run: its own call priced at the rule `pricing_by` lists for the run's value of the
 * param that chooses the model, in place of `pricing`.
 * @param rule - The upstream's pricing.
 * @param params - The run's params.
 * @returns The pricing, or undefined when `pricing_by` lists the value with no rule: the model it chooses has no price.
 */
function forRun(rule: UpstreamPricing, params: Readonly<Record<string, unknown>>): UpstreamPricing | undefined {
  const by = rule.pricing_by;
  const key = by === undefined ? undefined : chosenKey(by.rules, params[by.param]);
  if (by === undefined || key === undefined) return rule;
  const chosen = by.rules[key];
  return chosen === null ? undefined : { ...rule, pricing: chosen! };
}

/**
 * One upstream's whole answer on a run, worked out once: why it cannot take the run, or what it would charge (as each
 * estimate reads it). It cannot take the run for a value outside its limits, a voice it does not have, one of
 * the model vendor's conditions (read in our param names) or of its own (`rejects`) that holds, or a check that cannot be made on this run (one of those conditions fails
 * to evaluate, or its price cannot be computed), which keeps this upstream out with the evaluator's message and leaves
 * every other upstream to its own rules. A param the run leaves out or empty is always taken, and is not there for a
 * condition to read; neither is an empty prompt. The prompt is read as the upstream is sent it, each reference written its way.
 * A run another call follows (`followed_by`) is both: the upstream takes it only when it takes both, for both prices.
 * @param rules - The model's pricing rules, whose entries carry each upstream's input limits.
 * @param upstream - The upstream.
 * @param input - The prepared run, with the caller's live clones when it knows them.
 * @returns Every reason it cannot take the run (a param and value, the reason of a condition, or the reason and the
 *   evaluation error), the first one first; or the estimate; undefined when the rules list no such upstream.
 */
export async function assess(rules: PricingRules, upstream: string, input: EstimateInput): Promise<Assessment | undefined> {
  const own = await assessOwn(rules, upstream, input);
  const next = followedRun(rules.followed_by, input.params);
  if (own === undefined || next === undefined) return own;
  const then = await assessOwn(rules.followed_by!.rules, upstream, { ...input, params: next.params, prompt: "" });
  if (then === undefined) return undefined;
  if ("refusals" in then) {
    // A setting `values` maps is named as the run has it: the second call's own value is one nobody sent.
    const [first, ...more] = then.refusals.map((one) => ("param" in one && Object.hasOwn(rules.followed_by!.values, one.param) ? { param: one.param, value: input.params[one.param] } : one));
    return "refusals" in own ? { refusals: [...own.refusals, first!, ...more] } : { refusals: [first!, ...more] };
  }
  if ("refusals" in own) return own;
  const bound = own.estimate.bound === "exact" ? then.estimate.bound : own.estimate.bound;
  return { estimate: { ...own.estimate, usd: own.estimate.usd + then.estimate.usd, bound } };
}

/**
 * {@link assess} for the model's own call alone.
 * @param rules - The model's pricing rules.
 * @param upstream - The upstream.
 * @param input - The prepared run.
 * @returns The refusals or the estimate; undefined when the rules list no price for it.
 */
async function assessOwn(rules: PricingRules, upstream: string, input: EstimateInput): Promise<Assessment | undefined> {
  const listed = ruleOf(rules, upstream);
  const rule = listed === undefined ? undefined : forRun(listed, input.params);
  return rule === undefined ? undefined : assessed(rule, input, rules.rejects ?? []);
}

/**
 * The order of two priced upstreams: an estimate with a known price before one that is only a lower bound (a source
 * whose length is not known is priced at none), then the cheaper, then the lower weight.
 * @param a - One upstream's price.
 * @param a.usd - Its estimate.
 * @param a.atLeast - Whether the estimate is only a lower bound.
 * @param a.weight - Its weight.
 * @param b - The other.
 * @param b.usd - Its estimate.
 * @param b.atLeast - Whether the estimate is only a lower bound.
 * @param b.weight - Its weight.
 * @returns Negative when `a` goes first.
 */
export function byPrice(a: { usd: number; atLeast: boolean; weight: number }, b: { usd: number; atLeast: boolean; weight: number }): number {
  return Number(a.atLeast) - Number(b.atLeast) || a.usd - b.usd || a.weight - b.weight;
}

/**
 * Every configured upstream's estimate for a run, its top-up fee in it, cheapest first and equal prices by weight; an
 * estimate that is only a lower bound (`at_least`) after every one with a known price.
 * @param rules - The model's pricing rules.
 * @param availability - Which upstreams are configured.
 * @param input - The prepared run.
 * @returns One estimate per configured upstream that can take the run and price it.
 */
export async function orderByPrice(rules: PricingRules, availability: Availability, input: EstimateInput): Promise<(Estimate & { weight: number })[]> {
  const out: (Estimate & { weight: number })[] = [];
  for (const { upstream, weight, configured, fee } of availability.upstreams) {
    if (!configured) continue;
    const read = await assess(rules, upstream, input);
    if (read !== undefined && "estimate" in read) out.push({ ...withFee(read.estimate, fee), weight });
  }
  return out.sort((a, b) => byPrice({ ...a, atLeast: a.bound === "at_least" }, { ...b, atLeast: b.bound === "at_least" }));
}

/**
 * The upstreams a route tries, in the order refusals are read: the configured ones by weight, or only the one it names.
 * @param availability - Which upstreams are configured.
 * @param route - The caller's mode.
 * @returns The upstreams in order.
 */
function routePool(availability: Availability, route: Route): Availability["upstreams"] {
  const configured = [...availability.upstreams].sort((a, b) => a.weight - b.weight).filter((u) => u.configured);
  return route.mode === "upstream" ? configured.filter((u) => u.upstream === route.upstream) : configured;
}

/**
 * An upstream priced by the prompt whose lower bound, with the prompt not written yet, is below the known price at
 * the head of the order: the run, once its prompt is written, may go there. A lower bound for any other reason (a
 * source whose length is not known) stays behind the known price, as the run's routing keeps it.
 * @param rules - The model's pricing rules.
 * @param input - The prepared run.
 * @param order - The configured upstreams' estimates, by price.
 * @returns That upstream's lower bound, or undefined.
 */
async function unwrittenBelow(rules: PricingRules, input: EstimateInput, order: Estimate[]): Promise<Estimate | undefined> {
  const [head] = order;
  if (input.prompt !== "" || head === undefined || head.bound === "at_least") return undefined;
  for (const e of order) {
    if (e.bound !== "at_least" || e.usd >= head.usd) continue;
    const written = await assess(rules, e.upstream, { ...input, prompt: "a" });
    if (written !== undefined && "estimate" in written && written.estimate.bound !== "at_least") return e;
  }
  return undefined;
}

/**
 * The estimate of the upstream the route would choose, its top-up fee in it: a media run's default route goes where
 * the cheapest one does (inner#2160), the cheapest after each upstream's fee and equal prices by weight. With the
 * prompt not written yet, an upstream priced by it below that known price makes the estimate its lower bound.
 * @param rules - The model's pricing rules.
 * @param availability - Which upstreams are configured, the fee each carries, and the exclusive one when there is one.
 * @param input - The prepared run.
 * @param given - The caller's mode; a pin is served as the default route on the exclusive gateway.
 * @returns The estimate, or null when the route reaches no configured upstream that can take the run and price it.
 */
export async function estimateCost(rules: PricingRules, availability: Availability, input: EstimateInput, given: Route): Promise<Estimate | null> {
  const route = routeOn(availability.exclusive, given);
  if (route.mode !== "upstream") {
    const order = await orderByPrice(rules, availability, input);
    const [head] = order;
    if (head === undefined) return null;
    const quoted = (await unwrittenBelow(rules, input, order)) ?? head;
    return { usd: quoted.usd, bound: quoted.bound, upstream: quoted.upstream };
  }
  for (const { upstream, fee } of routePool(availability, route)) {
    const read = await assess(rules, upstream, input);
    if (read !== undefined && "estimate" in read) return withFee(read.estimate, fee);
  }
  return null;
}

/**
 * Why no configured upstream the route may use takes a run: the refusal of the first of them in weight order (every
 * configured upstream on the default and cheapest routes, which try the same ones by price; only the named one on an
 * upstream route), the one whose limit the user meets first. A refusal reads no price, so no fee enters it. On the
 * exclusive gateway, the vendor's limits alone (`vendorRefusal`).
 * @param rules - The model's pricing rules.
 * @param availability - Which upstreams are configured, and the exclusive one when there is one.
 * @param input - The prepared run.
 * @param route - The caller's mode.
 * @returns The refusal, or null when one of them takes the run, none is configured (which servability answers), or
 *   none of the configured ones has pricing for the model.
 */
export async function inputRefusal(rules: PricingRules, availability: Availability, input: EstimateInput, route: Route): Promise<RejectedInput | null> {
  return (await inputRefusals(rules, availability, input, route))?.[0]?.refusals[0] ?? null;
}

/** Every reason one upstream cannot take a run, in the order {@link assess} reads them. */
export interface UpstreamRefusals {
  upstream: string;
  refusals: readonly RejectedInput[];
}

/**
 * Why no configured upstream the route may use takes a run, each of them with every limit the run breaks there, in
 * the order {@link inputRefusal} tries them: what a caller compares with another run to tell which limits are new. On
 * the exclusive gateway, the vendor's limits alone, under the exclusive upstream's name.
 * @param rules - The model's pricing rules.
 * @param availability - Which upstreams are configured, and the exclusive one when there is one.
 * @param input - The prepared run.
 * @param route - The caller's mode.
 * @returns The upstreams and their refusals, or null when one of them takes the run, none is configured, or none of
 *   the configured ones has pricing for the model.
 */
export async function inputRefusals(rules: PricingRules, availability: Availability, input: EstimateInput, route: Route): Promise<UpstreamRefusals[] | null> {
  if (availability.exclusive !== undefined) {
    const [first, ...more] = await vendorRefusals(rules.rejects ?? [], input);
    return first === undefined ? null : [{ upstream: availability.exclusive, refusals: [first, ...more] }];
  }
  const refused: UpstreamRefusals[] = [];
  for (const { upstream } of routePool(availability, route)) {
    const read = await assess(rules, upstream, input);
    if (read === undefined) continue;
    if ("estimate" in read) return null;
    refused.push({ upstream, refusals: read.refusals });
  }
  return refused.length === 0 ? null : refused;
}

/**
 * Why the model's vendor refuses a run, by its own limits alone, read in our param names with the prompt as given: every
 * upstream's first check, and on the exclusive gateway, which applies each reseller's limits itself and whose price for
 * a run, if our evaluator cannot compute it, only leaves the run unpriced (inner#2339), the only one.
 * @param rejects - The vendor's limits (the model's `rejects`).
 * @param input - The prepared run, its prompt as the upstream is sent it.
 * @returns The first limit the run breaks, or undefined.
 */
export async function vendorRefusal(rejects: readonly Reject[], input: EstimateInput): Promise<RejectedInput | undefined> {
  return (await vendorRefusals(rejects, input))[0];
}

/**
 * Every limit of the model's vendor a run breaks, read as {@link vendorRefusal} reads them.
 * @param rejects - The vendor's limits (the model's `rejects`).
 * @param input - The prepared run, its prompt as the upstream is sent it.
 * @returns The limits it breaks, in order; empty when it breaks none.
 */
async function vendorRefusals(rejects: readonly Reject[], input: EstimateInput): Promise<RejectedInput[]> {
  const ours = runIn(input);
  if (input.prompt !== "") ours.fields.prompt = input.prompt;
  return (await allHeld(rejects, ours)).map((hit) => sized(hit, input.prompt));
}

/**
 * The route a call is served, priced and checked on: on the exclusive gateway, the one upstream our keys reach, every
 * route is served as the default one (inner#2339); otherwise the caller's.
 * @param exclusive - The exclusive upstream the call's keys reach, if any.
 * @param route - The caller's mode.
 * @returns The route.
 */
export function routeOn(exclusive: string | undefined, route: Route): Route {
  return exclusive === undefined ? route : { mode: "default" };
}
