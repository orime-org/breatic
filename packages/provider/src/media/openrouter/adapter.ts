// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * OpenRouter's generation APIs, one per binding's `api` (inner#2160). A video is a job: `POST {base_url}/videos`
 * answers 202 with its id, `GET /videos/{id}` is asked until it completes with signed `urls`, and the completed job's
 * `usage.cost` is what it cost. An image (`POST /images`), speech (`POST /audio/speech`) and music (chat completions
 * streaming its audio) are made in the one request, so their submits are synchronous (`sync`) and answer the outputs
 * at once: an image's and music's answer states its cost (`Submitted.charge`), speech's is looked up by its
 * `X-Generation-Id` at `GET /generation`, as an LLM call's is. Signed links go to the caller as they are; music's
 * audio, and an image OpenRouter could not link, come back inline as a data URI.
 */

import { z } from "zod";
import type { MediaBinding } from "@provider/config/schema.js";
import { charge, type UpstreamCharge } from "@provider/cost.js";
import { BilledAnswerLost } from "@provider/errors.js";
import { BodyTooLarge, HttpStatus, NoAnswer } from "@provider/http/errors.js";
import { answerText, fetchJson, isSuccess, parsed, readBody, send } from "@provider/http/request.js";
import { costedOf } from "@provider/llm/understand/openrouter.js";
import { contentBlockedIn, messageOf } from "@provider/llm/upstreams/common.js";
import { openRouterCosts } from "@provider/llm/upstreams/openrouter.js";
import { metadataOf, openRouterRefusal } from "@provider/llm/upstreams/openrouter.messages.js";
import {
  bearerHeaders as headers,
  billingFailure,
  inlineLimits,
  readOptions,
  submitText,
  type Asked,
  type MediaAdapter,
  type Reach,
  type Refusal,
  type RequestBounds,
  type Submitted,
} from "@provider/media/adapter.js";
import type { MediaWarning } from "@provider/media/runner.js";

/** One of OpenRouter's generation APIs. */
type Api = NonNullable<MediaBinding["api"]>;

/** Where each API takes its request, beside `base_url`. */
const PATHS: Readonly<Record<Api, string>> = { video: "videos", image: "images", speech: "audio/speech", music: "chat/completions" };

/** An image or speech call goes to the model's cheapest endpoint, as an LLM call's cheapest mode does. */
const BY_PRICE = { sort: "price" };

/** The states a video job ends in without its video. */
const ENDED: ReadonlySet<string> = new Set(["failed", "cancelled", "expired"]);

/** How a video job's id begins (the Video API's example), whose job states what it cost once it completed. */
const VIDEO_JOB = "gen-vid-";

/** What a synchronous answer over the read limit fails with. */
const OVER_LIMIT = "the answer is larger than the media limit allows";
/** What a synchronous answer that cannot be read fails with. */
const UNREAD = "OpenRouter made the call and its answer could not be read";

/** A submitted video job, as far as it is read. */
const queuedSchema = z.looseObject({ id: z.string().min(1) });

/** A video job, as far as it is read. */
const jobSchema = z.looseObject({ status: z.string(), urls: z.array(z.string().min(1)).nullish(), error: z.unknown().optional() });

/** An image answer, as far as it is read: each image as a link, or inline. */
const imagesSchema = z.looseObject({
  data: z.array(z.looseObject({ url: z.string().min(1).optional(), b64_json: z.string().min(1).optional(), media_type: z.string().min(1).optional() })),
});

/** A speech answer asked for as a link. */
const speechSchema = z.looseObject({ url: z.string().min(1) });

/**
 * A speech answer asked for separate tracks: each track as a link, or as base64 audio when no link could be issued
 * (openrouter.ai/openapi.json, SpeechSeparatedTracksResponse).
 */
const tracksSchema = z.looseObject({
  tracks: z.array(z.looseObject({ type: z.string().min(1), url: z.string().min(1).optional(), audio: z.string().min(1).optional(), media_type: z.string().min(1) })),
});

/** A streamed chat chunk carrying audio. */
const audioChunkSchema = z.looseObject({
  choices: z.tuple([z.looseObject({ delta: z.looseObject({ audio: z.looseObject({ data: z.string() }) }) })], z.unknown()),
});

/**
 * The charge an answer's `usage.cost` states, as a Submitted field.
 * @param cost - The cost, when the answer states one.
 * @returns The field, or none.
 */
function chargeOf(cost: number | undefined): { charge?: UpstreamCharge } {
  return cost === undefined ? {} : { charge: charge.known(cost, "reported") };
}

/**
 * The request one API takes: our body, the model, and what the API is asked for.
 * @param api - The API.
 * @param endpoint - The model's OpenRouter slug.
 * @param body - The body the binding wrote.
 * @param binding - The binding.
 * @returns The request.
 */
function requestOf(api: Api, endpoint: string, body: Record<string, unknown>, binding: MediaBinding): Record<string, unknown> {
  // What the binding fixes wins over the API's defaults; the model is always the binding's.
  // A provider option the binding passes through (`provider.options.<slug>`) keeps the cheapest endpoint beside it.
  const provider = { ...BY_PRICE, ...(body.provider as Record<string, unknown> | undefined) };
  if (api === "image") return { response_format: "url", ...body, provider, model: endpoint };
  if (api === "speech") return { output_delivery: "url", ...body, provider, model: endpoint };
  if (api === "video") return { ...body, model: endpoint };
  // The configuration load refuses a music binding without prompt_field; audio out of chat completions needs a stream.
  const { [binding.prompt_field!]: prompt, ...rest } = body;
  return { modalities: ["text", "audio"], ...rest, model: endpoint, messages: [{ role: "user", content: prompt }], stream: true };
}

/**
 * An image answer: its images, its generation and the cost it states.
 * @param text - The answer.
 * @param named - The generation its header names.
 * @returns What the call made, or undefined when the answer cannot be read.
 */
function imagesOf(text: string, named: string | undefined): Submitted | undefined {
  const body = parsed(text);
  const images = imagesSchema.safeParse(body);
  if (!images.success) return undefined;
  const { id, usage } = costedOf(body);
  const outputs = images.data.data.map((image) => image.url ?? (image.b64_json && `data:${image.media_type ?? "image/png"};base64,${image.b64_json}`));
  return { predictionId: named ?? id, outputs, ...chargeOf(usage?.cost) };
}

/**
 * A speech answer: its link, or its separated tracks labelled by type, billed by the generation its header names.
 * @param text - The answer.
 * @param named - The generation its header names.
 * @returns What the call made, or undefined when the answer cannot be read.
 */
function speechOf(text: string, named: string | undefined): Submitted | undefined {
  const body = parsed(text);
  const read = speechSchema.safeParse(body);
  if (read.success) return { predictionId: named, outputs: [read.data.url] };
  const tracks = tracksSchema.safeParse(body);
  if (!tracks.success) return undefined;
  // A track with neither a link nor audio is no output, and the runner fails the step on it.
  const outputs = tracks.data.tracks.map((t) => t.url ?? (t.audio && `data:${t.media_type};base64,${t.audio}`));
  return { predictionId: named, outputs, labels: tracks.data.tracks.map((t) => t.type) };
}

/**
 * The type of audio a stream carried: an MP3 (what Lyria streams, read on a real call) by its ID3 tag or its first
 * frame header, a WAV file, or raw PCM.
 * @param bytes - The audio.
 * @returns Its content type.
 */
function audioTypeOf(bytes: Buffer): string {
  const head = bytes.subarray(0, 4).toString("latin1");
  if (head.startsWith("ID3") || (head.charCodeAt(0) === 0xff && (head.charCodeAt(1) & 0xe0) === 0xe0)) return "audio/mpeg";
  return head === "RIFF" ? "audio/wav" : "audio/pcm";
}

/**
 * The audio a stream's base64 pieces carry: each piece decoded on its own when every one is whole groups of four
 * characters (each may end in its own padding), the pieces joined first when the stream split one inside a group.
 * @param pieces - The base64 of each chunk.
 * @returns The audio.
 */
function audioOf(pieces: string[]): Buffer {
  if (pieces.every((piece) => piece.length % 4 === 0)) return Buffer.concat(pieces.map((piece) => Buffer.from(piece, "base64")));
  return Buffer.from(pieces.join(""), "base64");
}

/**
 * A streamed music answer: its audio chunks joined, its generation, the cost it states, and the error it ended in.
 * @param text - The server-sent events.
 * @param named - The generation its header names.
 * @returns What the call made, or undefined when the stream carries no event.
 */
function musicOf(text: string, named: string | undefined): Submitted | undefined {
  const chunks = text.split("\n").flatMap((line) => {
    const data = line.startsWith("data:") ? line.slice("data:".length).trim() : "[DONE]";
    return data === "[DONE]" ? [] : [parsed(data)];
  });
  if (chunks.length === 0) return undefined;
  let id = named;
  let cost: number | undefined;
  let error: string | undefined;
  let contentBlocked = false;
  const audio: string[] = [];
  for (const chunk of chunks) {
    const costed = costedOf(chunk);
    id ??= costed.id;
    cost = costed.usage?.cost ?? cost;
    const failure = messageOf(chunk);
    if (failure !== "") {
      error = failure;
      contentBlocked = contentBlockedIn(chunk);
    }
    const part = audioChunkSchema.safeParse(chunk);
    if (part.success) audio.push(part.data.choices[0].delta.audio.data);
  }
  const bytes = audioOf(audio);
  if (error !== undefined) return { predictionId: id, outputs: undefined, error, contentBlocked, ...chargeOf(cost) };
  return { predictionId: id, outputs: bytes.length === 0 ? [] : [`data:${audioTypeOf(bytes)};base64,${bytes.toString("base64")}`], ...chargeOf(cost) };
}

/** How each synchronous API's answer is read. */
const READERS: Readonly<Record<Exclude<Api, "video">, (text: string, named: string | undefined) => Submitted | undefined>> = { image: imagesOf, speech: speechOf, music: musicOf };

/**
 * Make one synchronous call, sent once: the answer holds everything it made, read up to the caller's media limit as
 * base64. An answer over the limit, or one that cannot be read but names its generation, fails the step, billed by it;
 * one that cannot be read and names none is NoAnswer: made, outcome unknown.
 * @param reach - The upstream.
 * @param url - The API's address.
 * @param request - The request.
 * @param bounds - The deadline, signal and media limit.
 * @param read - How the API's answer is read.
 * @returns What the call made.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {NoAnswer} With a BilledAnswerLost cause carrying one missing cost, when a 2xx answer cannot be read and names no generation.
 */
async function atOnce(reach: Reach, url: string, request: Record<string, unknown>, bounds: RequestBounds, read: (text: string, named: string | undefined) => Submitted | undefined): Promise<Submitted> {
  const options = { replaySafe: false, ...bounds };
  const response = await send({ url, method: "POST", headers: headers(reach), body: JSON.stringify(request) }, options);
  const named = response.headers.get("x-generation-id") || undefined;
  const { maxBodyBytes, idleMs } = inlineLimits(bounds);
  let made: Submitted | undefined;
  let lost: unknown;
  try {
    if (!isSuccess(response.status)) throw new HttpStatus(url, response.status, await answerText(url, response, maxBodyBytes, idleMs, options));
    const body = Buffer.from(await readBody(url, response, maxBodyBytes, idleMs, options));
    const type = String(response.headers.get("content-type"));
    // Speech asked for a link answers the audio itself when the account keeps no data or has no workspace.
    // An audio answer with no bytes made nothing, as an empty music stream does.
    if (type.startsWith("audio/")) {
      made = { predictionId: named, outputs: body.length === 0 ? [] : [`data:${type.split(";")[0]!.trim()};base64,${body.toString("base64")}`] };
    } else {
      made = read(body.toString("utf8"), named);
    }
  } catch (error) {
    if (error instanceof HttpStatus) throw error;
    if (error instanceof BodyTooLarge) return { predictionId: named, outputs: undefined, error: OVER_LIMIT };
    lost = error;
  }
  if (made !== undefined) return made;
  if (named !== undefined) return { predictionId: named, outputs: undefined, error: UNREAD };
  throw new NoAnswer(url, new BilledAnswerLost(`${reach.name} made the call and its answer could not be read`, lost));
}

/**
 * Submit one step: a video job, or a whole synchronous call.
 * @param reach - The upstream.
 * @param endpoint - The model's OpenRouter slug.
 * @param body - The body the binding wrote.
 * @param bounds - The deadline, signal and media limit.
 * @param binding - The binding, whose `api` picks the API.
 * @returns The job id, or what the call made.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {NoAnswer} With a BilledAnswerLost cause carrying one missing cost, when a 2xx answer cannot be read and names nothing to bill by.
 */
async function submit(reach: Reach, endpoint: string, body: Record<string, unknown>, bounds: RequestBounds, binding: MediaBinding): Promise<Submitted> {
  // The configuration load refuses an OpenRouter binding without api.
  const api = binding.api!;
  const url = `${reach.decl.base_url}/${PATHS[api]}`;
  const request = requestOf(api, endpoint, body, binding);
  if (api !== "video") return atOnce(reach, url, request, bounds, READERS[api]);
  const queued = queuedSchema.safeParse(parsed(await submitText(reach, url, request, headers(reach), bounds)));
  if (!queued.success) throw new NoAnswer(url, new BilledAnswerLost(`${reach.name} answered no video job id it could read`));
  return { predictionId: queued.data.id, outputs: undefined };
}

/**
 * Ask once about a video job. A job completed without its links yet is still running; one failed, cancelled or
 * expired fails with OpenRouter's words.
 * @param reach - The upstream.
 * @param predictionId - The job id.
 * @param bounds - The deadline and signal.
 * @returns Whether it is running, done with its signed links, or failed.
 * @throws {NotSent | NoAnswer | HttpStatus | Aborted} As the HTTP module classifies the failure.
 * @throws {SyntaxError} When a 2xx answer is not JSON.
 */
async function ask(reach: Reach, predictionId: string, bounds: RequestBounds): Promise<Asked> {
  const job = jobSchema.safeParse(await fetchJson({ url: `${reach.decl.base_url}/videos/${encodeURIComponent(predictionId)}`, method: "GET", headers: headers(reach) }, readOptions(bounds)));
  if (!job.success) return { state: "running" };
  const { status, urls, error } = job.data;
  if (status === "completed") return (urls ?? []).length > 0 ? { state: "done", outputs: urls! } : { state: "running" };
  if (!ENDED.has(status)) return { state: "running" };
  return { state: "failed", error: typeof error === "string" && error !== "" ? error : `the job ended ${status}` };
}

/**
 * What a prediction cost: a completed video job's stated cost, else the generation's, read as an LLM call's lookup
 * reads it (pending until OpenRouter settles it, missing on the last attempt).
 * @param reach - The upstream.
 * @param predictionId - The job or generation id.
 * @param bounds - The deadline and signal.
 * @param lastAttempt - Whether no later lookup follows.
 * @returns The cost and anything to log.
 */
async function billed(reach: Reach, predictionId: string, bounds: RequestBounds, lastAttempt: boolean): Promise<{ cost: UpstreamCharge; warnings: MediaWarning[] }> {
  const warnings: MediaWarning[] = [];
  if (predictionId.startsWith(VIDEO_JOB)) {
    try {
      const body = await fetchJson({ url: `${reach.decl.base_url}/videos/${encodeURIComponent(predictionId)}`, method: "GET", headers: headers(reach) }, readOptions(bounds));
      const cost = costedOf(body).usage?.cost;
      if (cost !== undefined) return { cost: charge.known(cost, "reported"), warnings };
    } catch (error) {
      warnings.push({ code: billingFailure(error), detail: { upstream: reach.name, predictionId, error: String(error) } });
    }
  }
  const cost = await openRouterCosts.lookup(reach.decl, reach.key, predictionId, { upstream: reach.name, generationId: predictionId }, lastAttempt);
  return { cost, warnings };
}

/**
 * What a refused submit says, read OpenRouter's way: its LLM refusals (a 402, the 403 of a spent budget, a 400 naming
 * no valid model) and a 404, which a media API answers for a model it has no endpoint for.
 * @param error - The refusal.
 * @returns The refusal, or nothing: a moderation 403 is the request's own.
 */
function refusal(error: HttpStatus): Refusal {
  return error.status === 404 ? "model_not_found" : openRouterRefusal(error.status, parsed(error.body));
}

/**
 * The words of a refused submit: the error of the provider behind OpenRouter, relayed in `error.metadata.raw`, or
 * OpenRouter's own when it relays none.
 * @param error - The refusal.
 * @returns The words, undefined when the answer holds none.
 */
function refusalWords(error: HttpStatus): string | undefined {
  const body = parsed(error.body);
  const raw = metadataOf(body, "raw");
  if (typeof raw === "string" && raw !== "") return messageOf(parsed(raw)) || raw;
  return messageOf(body) || undefined;
}

/** OpenRouter's media APIs, as the runner and cost lookups reach them. */
export const openRouterAdapter: MediaAdapter = {
  submit,
  sync: (binding, kind) => kind === "generate" && binding.api !== "video",
  ask,
  billed,
  refusal,
  refusalWords,
  contentBlocked: (error) => contentBlockedIn(parsed(error.body)),
  gone: () => false,
  steps: {},
};
