// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * fal's queue: a submit is `POST {base_url}/{model_id}` and answers a request
 * id with the addresses of its status and result, which fal says to use as
 * given; the result is the model's own answer, its files under the binding's
 * `output_field`; what a request cost is its billing events on the platform
 * API (`billing_url`), which the key reads only with billing permission. fal
 * has no client key, so a send whose answer was lost cannot be looked up:
 * the runner's `recover` hands it back to be sent again and warns
 * `potential_duplicate_cost`.
 */

import { z } from "zod";
import { charge, type UpstreamCharge } from "@provider/cost.js";
import { BilledAnswerLost } from "@provider/errors.js";
import { HttpStatus, NoAnswer } from "@provider/http/errors.js";
import { fetchJson, parsed } from "@provider/http/request.js";
import {
  billingFailure,
  readOptions,
  minimaxVoiceGone,
  outputField,
  resellerVoiceClone,
  submitText,
  billingMissing,
  unbilled,
  type AskContext,
  type Asked,
  type MediaAdapter,
  type Reach,
  type Refusal,
  type RequestBounds,
  type StepCodec,
  type Submitted,
} from "@provider/media/adapter.js";
import type { MediaWarning } from "@provider/media/runner.js";

/** How far back a billing lookup reaches; a task's lookups all fall within two hours and the cost wait after it. */
const BILLING_WINDOW_MS = 30 * 24 * 3600 * 1000;

/** What a billing permission refusal costs a lookup, by whose key was refused: it cannot change by asking again. */
const NO_BILLING_PERMISSION: Record<Reach["owner"], string> = {
  deployment: "FAL_API_KEY cannot read billing events; it needs the FULL preset or a policy with billing:usage:read, auth:keys:read and account:users:read",
  account: "This key has no billing permission; a key made with the FULL preset, or a policy with billing:usage:read, auth:keys:read and account:users:read, can read it",
};

/**
 * The headers of every request.
 * @param reach - The upstream.
 * @returns Key auth and a JSON body type.
 */
function headers(reach: Reach): Record<string, string> {
  return { authorization: `Key ${reach.key}`, "content-type": "application/json" };
}

/** A submit answer, as far as it is read. */
const queuedSchema = z.looseObject({ request_id: z.string().min(1), status_url: z.string().min(1), response_url: z.string().min(1) });

/** A status answer, as far as it is read: an error is present only when the request failed. */
const statusSchema = z.looseObject({ status: z.string(), error: z.unknown().optional() });

/** A billing events answer, as far as it is read. */
const eventsSchema = z.looseObject({ billing_events: z.array(z.looseObject({ cost_total: z.number() })) });

/** fal's error body, as far as it is read: its detail is a string or a validation list. */
const errorSchema = z.looseObject({ detail: z.unknown() });

/**
 * The detail of a fal error body.
 * @param body - The body as fal sent it.
 * @returns The detail, or undefined when the body carries none.
 */
function detailOf(body: string): unknown {
  const read = errorSchema.safeParse(parsed(body));
  return read.success ? read.data.detail : undefined;
}

/**
 * Submit one step; resent only on a 408 or 429, which fal did not process.
 * A 2xx whose answer cannot be read is NoAnswer: sent, outcome unknown.
 * @param reach - The upstream.
 * @param endpoint - The model id.
 * @param body - The request body.
 * @param bounds - The deadline and signal.
 * @returns The request id, and the status and result addresses as the handle.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {NoAnswer} With a BilledAnswerLost cause carrying one missing cost, when a 2xx answer cannot be read.
 */
async function submit(reach: Reach, endpoint: string, body: Record<string, unknown>, bounds: RequestBounds): Promise<Submitted> {
  const url = `${reach.decl.base_url}/${endpoint}`;
  const text = await submitText(reach, url, body, headers(reach), bounds);
  const read = queuedSchema.safeParse(parsed(text));
  if (!read.success) throw new NoAnswer(url, new BilledAnswerLost(`${reach.name} answered no request id and addresses it could read`));
  return { predictionId: read.data.request_id, outputs: undefined, handle: { status_url: read.data.status_url, response_url: read.data.response_url } };
}

/**
 * The value at a dotted path of an answer.
 * @param value - The answer.
 * @param path - The path.
 * @returns The value there, or undefined.
 */
function at(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, key) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[key] : undefined), value);
}

/**
 * The file addresses under a result's output field: one file or a list of them.
 * @param result - The model's answer.
 * @param field - The binding's output field.
 * @returns The addresses, in order.
 */
function filesAt(result: unknown, field: string): unknown[] {
  const found = at(result, field);
  return (Array.isArray(found) ? found : [found]).map((file) => (typeof file === "object" && file !== null ? (file as { url?: unknown }).url : undefined));
}

/**
 * fal's words for a failure, as text.
 * @param detail - The error or detail fal gave.
 * @returns The text.
 */
function wordsOf(detail: unknown): string {
  return typeof detail === "string" ? detail : JSON.stringify(detail);
}

/**
 * Ask once about a request: its status, and its result once it completed.
 * A completed request that carries an error failed; a result fal refuses with
 * any other 4xx is the model's own refusal and fails the run; a 408, 429 or
 * 5xx result is thrown for the runner to ask again.
 * @param reach - The upstream.
 * @param _predictionId - The request id; the handle's addresses name it.
 * @param bounds - The deadline and signal.
 * @param context - The binding, the handle and the step's kind.
 * @returns Whether it is running, done with its outputs, or failed with fal's words.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {SyntaxError} When a 2xx status or result answer is not JSON.
 * @throws {Error} When the ticket carries no handle, which every fal submit hands back.
 */
async function ask(reach: Reach, _predictionId: string, bounds: RequestBounds, context: AskContext): Promise<Asked> {
  const handle = context.handle;
  if (handle?.status_url === undefined || handle.response_url === undefined) throw new Error(`${reach.name} has no status and result addresses for this request`);
  const read = readOptions(bounds);
  const status = statusSchema.safeParse(await fetchJson({ url: handle.status_url, method: "GET", headers: headers(reach) }, read));
  if (!status.success || status.data.status !== "COMPLETED") return { state: "running" };
  if (status.data.error !== undefined && status.data.error !== null) return { state: "failed", error: wordsOf(status.data.error) };
  let result: unknown;
  try {
    result = await fetchJson({ url: handle.response_url, method: "GET", headers: headers(reach) }, read);
  } catch (error) {
    if (error instanceof HttpStatus && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      return { state: "failed", error: wordsOf(detailOf(error.body) ?? error.bodySnippet) };
    }
    throw error;
  }
  if (context.kind !== "generate") return { state: "done", outputs: [result] };
  // The configuration load refuses a fal binding without output_field.
  return { state: "done", outputs: filesAt(result, context.binding.output_field!) };
}

/**
 * What a request cost, from its billing events over the last 30 days. Only an
 * answer with no event yet is asked again later; a failed query or an answer
 * it cannot read is missing at once, since the transport already sent it three
 * times, and so is a key without billing permission.
 * @param reach - The upstream.
 * @param predictionId - The request id.
 * @param bounds - The deadline and signal.
 * @param lastAttempt - Whether no later lookup follows: no event is then missing, not pending.
 * @returns The cost and anything to log.
 */
async function billed(reach: Reach, predictionId: string, bounds: RequestBounds, lastAttempt: boolean): Promise<{ cost: UpstreamCharge; warnings: MediaWarning[] }> {
  const start = new Date(Date.now() - BILLING_WINDOW_MS).toISOString();
  const query = new URLSearchParams({ request_id: predictionId, start });
  let body: unknown;
  try {
    body = await fetchJson(
      // The configuration load refuses a fal upstream without billing_url.
      { url: `${reach.decl.billing_url!}/models/billing-events?${query.toString()}`, method: "GET", headers: headers(reach) },
      readOptions(bounds),
    );
  } catch (error) {
    const detail = { upstream: reach.name, predictionId, error: String(error) };
    if (error instanceof HttpStatus && (error.status === 401 || error.status === 403)) {
      return { cost: charge.missing(NO_BILLING_PERMISSION[reach.owner]), warnings: [{ code: "billing_query_rejected", detail }] };
    }
    return billingMissing(billingFailure(error), detail);
  }
  const read = eventsSchema.safeParse(body);
  if (!read.success) {
    return billingMissing("billing_query_unreadable", { upstream: reach.name, predictionId });
  }
  if (read.data.billing_events.length === 0) {
    return { cost: unbilled(reach, predictionId, lastAttempt, "billing_query_empty"), warnings: [{ code: "billing_query_empty", detail: { upstream: reach.name, predictionId } }] };
  }
  return { cost: charge.known(read.data.billing_events.reduce((sum, e) => sum + e.cost_total, 0), "billing"), warnings: [] };
}

/** fal's account lock for an exhausted balance (probed 2026-11-01, a 403). */
const LOCKED = /^User is locked/;
/** fal's answer for an application it does not host (its docs and an unauthenticated probe, a 404). */
const NO_APPLICATION = /^Application ".*" not found$/;

/**
 * What a refused submit says, read fal's way.
 * @param error - The refusal.
 * @returns `insufficient_balance` for the account lock, `model_not_found` for an unknown application, otherwise nothing.
 */
function refusal(error: HttpStatus): Refusal {
  const detail = detailOf(error.body);
  if (typeof detail !== "string") return undefined;
  if (error.status === 403 && LOCKED.test(detail)) return "insufficient_balance";
  if (error.status === 404 && NO_APPLICATION.test(detail)) return "model_not_found";
  return undefined;
}

/**
 * Mureka's upload on fal: the source sent with its purpose, the upload's id read back.
 * @param purpose - `reference` or `melody`.
 * @returns The step's codec.
 */
function upload(purpose: string): StepCodec {
  return {
    body: (context) => ({ file_url: context.source(), purpose }),
    output: (outputs, context) => ({ param: context.param, id: outputField(outputs, "id") }),
  };
}

/** fal, as the runner and cost lookups reach it. */
export const falAdapter: MediaAdapter = {
  submit,
  sync: () => false,
  ask,
  billed,
  refusal,
  gone: (kind, message) => kind === "voice" && minimaxVoiceGone(message),
  steps: {
    upload_reference: upload("reference"),
    upload_melody: upload("melody"),
    vocal: {
      body: (context) => ({ audio_url: context.source() }),
      output: (outputs, context) => ({ param: context.param, id: outputField(outputs, "vocal_id") }),
    },
    voice: resellerVoiceClone,
    speak: {
      body: (context) => {
        // fal leaves emotion to MiniMax; WaveSpeed's and SandBase's speech default it to happy. fal normalizes loudness
        // unless told not to, and WaveSpeed's speech is not normalized.
        return { prompt: context.prompt, voice_setting: { voice_id: context.voice(), emotion: "happy" }, normalization_setting: { enabled: false } };
      },
      output: (outputs) => ({ urls: [outputField(outputs.map((o) => at(o, "audio")), "url")] }),
    },
  },
};
