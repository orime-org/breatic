// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What every media upstream's adapter answers to. The runner, cost lookups and
 * configuration checks reach an upstream only through one of these, picked by
 * the upstream's kind (`mediaAdapter` or `adapterOf` in `media/adapters.ts`).
 */

import type { MediaBinding, ProviderConfig, UpstreamDecl } from "@provider/config/schema.js";
import { termsOf } from "@provider/config/fee.js";
import { charge, rate, type Cost, type Payer, type UpstreamCharge } from "@provider/cost.js";
import { BilledAnswerLost } from "@provider/errors.js";
import { HttpStatus, NoAnswer } from "@provider/http/errors.js";
import { answerText, isSuccess, send, type ReadOptions } from "@provider/http/request.js";
import type { KeySet } from "@provider/keys.js";
import type { MediaWarning, StepKind } from "@provider/media/runner.js";
import type { PricingRule } from "@provider/pricing/estimate.js";

/** One upstream as a call reaches it. */
export interface Reach {
  name: string;
  decl: UpstreamDecl;
  key: string;
  /** Whose key it is: an account's, or the deployment's (inner#1953). */
  owner: Payer;
}

/** The bounds of one request. */
export interface RequestBounds {
  /** Epoch ms after which nothing is sent; absent for a final ask. */
  deadlineAt?: number;
  signal?: AbortSignal;
  /** The largest file the caller takes; an answer that may carry files inline is read up to its base64 length. */
  maxMediaBytes?: number;
}

/** What a submit answered. */
export interface Submitted {
  predictionId: string | undefined;
  /** The outputs, when the submit already finished. */
  outputs: unknown[] | undefined;
  /** Why the step fails although the upstream took it (an answer over the read limit, a run failed at once); it is billed under `predictionId`. */
  error?: string;
  /**
   * What the answer itself says the step cost, when it says (an OpenRouter image's or music's `usage.cost`): the runner
   * rates it at once and never asks billing about the step again.
   */
  charge?: UpstreamCharge;
  /** The upstream's own error fields beside `error` (such as its code and error), kept as it answered for the application to read. */
  detail?: unknown;
  /** Whether `error` says the content was refused (inner#2417). */
  contentBlocked?: boolean;
  /** What each output is, in the outputs' order, when the answer names it (an OpenRouter separated track's type). */
  labels?: string[];
}

/** What one question about a prediction answered. */
export type Asked =
  | { state: "running" }
  /**
   * `labels` names each output, in their order, when the upstream names them (a separated track's type); `values` are
   * the outputs that are values rather than files (our gateway's reference to a draft, inner#2410).
   */
  | { state: "done"; outputs: unknown[]; labels?: string[]; values?: string[] }
  /** `error` is the upstream's own words, absent when it gave none; `refusal` says it failed the task on the account's side (its balance), as a submit refusal would; `detail` is its own error fields (such as its code and error), kept as it answered; `contentBlocked` says it refused the content (inner#2417). */
  | { state: "failed"; error?: string; refusal?: Exclude<Refusal, undefined>; detail?: unknown; contentBlocked?: boolean };

/** What one step answered, for the steps after it and for billing. */
export interface StepOutput {
  /** The source param an upload or vocal id replaces, and that id. */
  param?: string;
  id?: string;
  voiceId?: string;
  urls?: string[];
  /** What each of `urls` is, in their order, when the answer named it. */
  labels?: string[];
  /** The values the answer gave beside its files (our gateway's reference to a draft). */
  values?: string[];
  /** One url, as steps stored it before lists. */
  url?: string;
  /** Whether the id came from the caller's clone cache. */
  cached?: boolean;
  /** The prediction to bill. */
  prediction?: string;
  error?: string;
}

/** What a step of a run needs to write its request and read its answer. */
export interface StepContext {
  /** The source url the step reads from its param. */
  source(): string;
  /** Our params and prompt of the run. */
  params: Readonly<Record<string, unknown>>;
  prompt: string;
  binding: MediaBinding;
  /** The voice id a clone step registers, unique per run. */
  customVoiceId: string;
  /**
   * The cloned voice a speak step speaks with.
   * @throws {Error} When the run has no cloned voice.
   */
  voice(): string;
  /**
   * The model the run's own call made, which a step after it reads by its address.
   * @throws {Error} When no step before made one.
   */
  generated(): string;
  /** The param the step serves. */
  param: string | undefined;
}

/** How an adapter writes and reads one kind of extra step. */
export interface StepCodec {
  body(context: StepContext): Record<string, unknown>;
  /** @throws {Error} When the outputs lack what the step makes. */
  output(outputs: readonly unknown[], context: StepContext): StepOutput;
}

/** How a refused submit reads: a lasting answer of this upstream, a failure of the provider behind it, or neither. */
export type Refusal = "model_not_found" | "insufficient_balance" | "provider_unavailable" | undefined;

/** One media upstream kind. */
export interface MediaAdapter {
  /** Submit one step of a binding; resent only when the HTTP module knows the upstream did not process it. */
  submit(reach: Reach, endpoint: string, body: Record<string, unknown>, bounds: RequestBounds, binding: MediaBinding): Promise<Submitted>;
  /**
   * Whether a step of a kind of a binding is one synchronous call, whose submit does the whole work and answers its
   * outputs: the runner marks its send `sync`, so the caller can make it without holding its own place.
   */
  sync(binding: MediaBinding, kind: StepKind): boolean;
  /** Ask once about a prediction. */
  ask(reach: Reach, predictionId: string, bounds: RequestBounds): Promise<Asked>;
  /**
   * What a prediction was charged, before it is rated (read it through `billedCost`): pending while the upstream answers
   * that it has not billed it yet, missing on the last attempt; a failed query or an answer it cannot read is missing on
   * every attempt, since the transport already sent it three times.
   */
  billed(reach: Reach, predictionId: string, bounds: RequestBounds, lastAttempt: boolean): Promise<{ cost: UpstreamCharge; warnings: MediaWarning[] }>;
  /** What a refused submit says, read this upstream's way. */
  refusal(error: HttpStatus): Refusal;
  /** The upstream's own words in a refused submit's answer, undefined when it holds none. */
  refusalWords(error: HttpStatus): string | undefined;
  /** Whether a refused submit's answer says the content was refused (inner#2417). */
  contentBlocked(error: HttpStatus): boolean;
  /** Whether the upstream's failure words say a cached clone is gone. */
  gone(kind: string, message: string, id: string): boolean;
  /** The extra step kinds this upstream speaks, and how. */
  steps: Partial<Record<Exclude<StepKind, "generate">, StepCodec>>;
  /**
   * The model each kind of extra step runs as, for an upstream whose bindings are generated rather than written (the
   * exclusive gateway's): a generated binding's step is sent there.
   */
  stepModels?: Partial<Record<Exclude<StepKind, "generate" | "voice">, string>>;
  /**
   * The prices the upstream publishes in our pricing rule format, read on the deployment's keys (the exclusive
   * gateway's): its bindings are generated, so it carries no price in the configuration.
   */
  prices?: (config: ProviderConfig, upstream: string, keys: KeySet) => PublishedPrices;
}

/** The pricing rules an upstream publishes, as provider holds them. */
export interface PublishedPrices {
  /** A model's rule, by our model id or a step model's; reading one starts a read of the list when it is due. */
  ruleOf(model: string): PricingRule | undefined;
}

/** The largest JSON answer read from a media upstream. */
const MAX_JSON_BYTES = 10 * 1024 * 1024;
/** How long a JSON answer may stall when no deadline bounds it (a final ask). */
const FINAL_ASK_IDLE_MS = 60_000;

/**
 * The read limits of one JSON request to a media upstream.
 * @param bounds - The request's bounds.
 * @returns Byte and idle limits.
 */
export function limits(bounds: RequestBounds): { maxBodyBytes: number; idleMs: number } {
  const idleMs = bounds.deadlineAt === undefined ? FINAL_ASK_IDLE_MS : Math.max(1, bounds.deadlineAt - Date.now());
  return { maxBodyBytes: MAX_JSON_BYTES, idleMs };
}

/**
 * The options of a replay-safe JSON read (a poll, a result or a billing query) within the JSON read limits.
 * @param bounds - The request's bounds.
 * @returns The options.
 */
export function readOptions(bounds: RequestBounds): ReadOptions {
  return { replaySafe: true, ...bounds, ...limits(bounds) };
}

/**
 * Submit a JSON body once (`replaySafe: false`) and read the answer's text within the JSON read limits.
 * @param reach - The upstream.
 * @param url - The submit address.
 * @param body - The request body.
 * @param headers - The request headers.
 * @param bounds - The deadline and signal.
 * @returns The text of a 2xx answer.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {NoAnswer} With a BilledAnswerLost cause carrying one missing cost, when the answer cannot be read.
 * @throws {HttpStatus} When the upstream answered a non-2xx status.
 */
export async function submitText(reach: Reach, url: string, body: Record<string, unknown>, headers: Record<string, string>, bounds: RequestBounds): Promise<string> {
  const options = { replaySafe: false, ...bounds };
  const response = await send({ url, method: "POST", headers, body: JSON.stringify(body) }, options);
  const { maxBodyBytes, idleMs } = limits(bounds);
  let text: string;
  try {
    text = await answerText(url, response, maxBodyBytes, idleMs, options);
  } catch (error) {
    throw new NoAnswer(url, new BilledAnswerLost(`${reach.name} accepted the submit and its answer could not be read`, error));
  }
  if (!isSuccess(response.status)) throw new HttpStatus(url, response.status, text);
  return text;
}

/** Room for the JSON around an inline file in an answer. */
const INLINE_ANSWER_ROOM_BYTES = 2048;

/**
 * The read limits of a request whose answer may carry a file inline: the caller's media
 * limit as base64 and the JSON around it, or the fixed limit when the caller gave none.
 * @param bounds - The request's bounds.
 * @returns Byte and idle limits.
 */
export function inlineLimits(bounds: RequestBounds): { maxBodyBytes: number; idleMs: number } {
  const read = limits(bounds);
  if (bounds.maxMediaBytes === undefined) return read;
  return { ...read, maxBodyBytes: Math.ceil(bounds.maxMediaBytes / 3) * 4 + INLINE_ANSWER_ROOM_BYTES };
}

/**
 * A step's first structured output field.
 * @param outputs - The prediction's outputs.
 * @param field - The field.
 * @returns Its value.
 * @throws {Error} When the output carries no such string.
 */
export function outputField(outputs: readonly unknown[], field: string): string {
  const first = outputs[0];
  const value = typeof first === "object" && first !== null ? (first as Record<string, unknown>)[field] : undefined;
  if (typeof value !== "string" || value === "") throw new Error(`No ${field} in the upstream answer`);
  return value;
}

/**
 * Every output as a url.
 * @param outputs - The prediction's outputs.
 * @returns The urls.
 * @throws {Error} When there is none, or one is not a url.
 */
export function outputUrls(outputs: readonly unknown[]): string[] {
  if (outputs.length === 0 || !outputs.every((u): u is string => typeof u === "string" && u !== "")) {
    throw new Error("The upstream answered no output url");
  }
  return [...outputs];
}

/**
 * What a billing lookup answers when the upstream answered that it has not billed a prediction yet. A query that
 * failed, or an answer that cannot be read, is not this: it is missing at once.
 * @param reach - The upstream.
 * @param predictionId - The prediction.
 * @param lastAttempt - Whether no later lookup follows.
 * @param reason - Why the upstream did not say.
 * @returns Missing on the last attempt, otherwise a lookup to ask again with.
 */
export function unbilled(reach: Reach, predictionId: string, lastAttempt: boolean, reason: string): UpstreamCharge {
  return lastAttempt ? charge.missing(reason) : charge.pending({ upstream: reach.name, predictionId });
}

/**
 * What a prediction cost: the upstream's billing read, rated on the keys that reached it. The one way a media charge
 * becomes a Cost, for the runner's finish and a later lookup alike.
 * @param adapter - The upstream's adapter.
 * @param reach - The upstream, its declaration and whose key reached it.
 * @param predictionId - The prediction.
 * @param bounds - The read's bounds.
 * @param lastAttempt - Whether no later lookup follows.
 * @returns The cost and anything to log.
 */
export async function billedCost(adapter: MediaAdapter, reach: Reach, predictionId: string, bounds: RequestBounds, lastAttempt: boolean): Promise<{ cost: Cost; warnings: MediaWarning[] }> {
  const read = await adapter.billed(reach, predictionId, bounds, lastAttempt);
  return { cost: rate(read.cost, termsOf(reach.name, reach.decl, reach.owner)), warnings: read.warnings };
}

/**
 * What a billing lookup answers when its query failed or its answer cannot be read: missing at once, whatever attempt
 * it is, since the transport already sent the query three times.
 * @param code - Why, both as the cost's reason and as the warning's code.
 * @param detail - What the warning logs.
 * @returns The missing cost and its warning.
 */
export function billingMissing(code: string, detail: Record<string, unknown>): { cost: UpstreamCharge; warnings: MediaWarning[] } {
  return { cost: charge.missing(code), warnings: [{ code, detail }] };
}

/**
 * The warning code of a billing query that failed.
 * @param error - What the query threw.
 * @returns `billing_query_rejected` when the upstream answered a status, `billing_query_failed` otherwise.
 */
export function billingFailure(error: unknown): "billing_query_rejected" | "billing_query_failed" {
  return error instanceof HttpStatus ? "billing_query_rejected" : "billing_query_failed";
}

/**
 * The headers of an upstream that takes its key as a bearer token.
 * @param reach - The upstream.
 * @returns Bearer auth and a JSON body type.
 */
export function bearerHeaders(reach: Reach): Record<string, string> {
  return { authorization: `Bearer ${reach.key}`, "content-type": "application/json" };
}

/**
 * Whether a model vendor's words say a clone it once made is gone, by the clone's kind: every reseller and our gateway
 * pass the vendor's error through. MiniMax's words for a voice were probed on WaveSpeed 2026-09-28; Mureka answers an
 * unknown vocal with the words it uses for any refused input, so a vocal has no rule.
 * @param kind - The clone's kind.
 * @param message - The upstream's words.
 * @returns True when the clone is gone.
 */
export function vendorCloneGone(kind: string, message: string): boolean {
  return kind === "voice" && /Voice ID does not exist/.test(message);
}
