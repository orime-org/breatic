// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The language model a prepared call hands the AI SDK. Its
 * first model call tries the route's upstreams in order until the first
 * content part arrives, and the upstream that sent it serves every later
 * step of the call: each vendor reads back only its own reasoning, so a
 * second step elsewhere would lose or be refused the first step's.
 */

import { APICallError } from "ai";
import type { PendingCost } from "@provider/cost.js";
import { noteFailedCall } from "@provider/failed-call.js";
import { Aborted, HttpStatus, NoAnswer, NotSent } from "@provider/http/errors.js";
import { backoff, isSuccess, MAX_RETRY_AFTER_MS, parsed, retryAfterOf, tapAnswers, wait } from "@provider/http/request.js";
import { inBandBodyOf, inBandStatusOf, type ModelV4, type ReportedCosts, type Vendor } from "@provider/llm/vendors.js";
import { passingStatus, type Failure } from "@provider/routing/decide.js";
import type { Candidate, RoutePlan } from "@provider/routing/route.js";
import { tryInOrder } from "@provider/routing/try-in-order.js";

type CallOptions = Parameters<ModelV4["doStream"]>[0];
type GenerateResult = Awaited<ReturnType<ModelV4["doGenerate"]>>;
type FinishReason = GenerateResult["finishReason"];
type StreamResult = Awaited<ReturnType<ModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** What a switching model needs from the call that made it. */
export interface SwitchingSetup {
  modelId: string;
  plan: RoutePlan;
  /** The upstream's model for this call. */
  modelFor: (candidate: Candidate) => ModelV4;
  /** How an upstream's vendor is spoken to, for reading its refusals and the costs it reports. */
  vendorFor: (upstream: string) => Vendor;
  maxRetries: number;
  /**
   * Each billed answer the call could not hand over in a finish, shared with the prepared call:
   * a lookup when its generation id is known, else a missing cost.
   */
  pending: Map<string, PendingCost>;
  /** Extra fields for `providerMetadata.breatic`. */
  breatic: Record<string, string>;
  /** What an attempt's error is thrown as: itself on the deployment's keys, an AccountKeyFailure for a failure of an account's key. */
  failed: (error: unknown) => unknown;
}

/**
 * The generation id a stream part names: a raw chunk's, read as its upstream writes an answer, or the
 * response metadata's.
 * @param part - One part of the stream.
 * @param costs - How the upstream reports costs, when it does.
 * @returns The id, or undefined for a part that names none.
 */
function idOf(part: StreamPart, costs: ReportedCosts | undefined): unknown {
  if (part.type === "raw") return costs?.ofBody(part.rawValue).id;
  return part.type === "response-metadata" ? part.id : undefined;
}

/** Parts that are the model's content: the switch boundary. */
const CONTENT = new Set(["text-delta", "reasoning-delta", "tool-input-start", "tool-input-delta", "tool-call", "file", "source"]);

/**
 * An error an answer carried before any content, as the vendor wrote it (often a plain
 * `{ code, message }` object): an error part of a stream, or the error on a gateway's
 * choice that wrote nothing.
 */
export class InBandError extends Error {
  /** The vendor's own error value. */
  readonly error: unknown;
  /** The status of the answer that carried it, when it came in a whole answer. */
  readonly answerStatus?: number;

  /**
   * Record the vendor's error value.
   * @param error - What the error part carried.
   * @param answerStatus - The status of the answer that carried it, for a whole answer.
   */
  constructor(error: unknown, answerStatus?: number) {
    super(`The answer carried an error before its content: ${JSON.stringify(error) ?? String(error)}`, { cause: error });
    this.name = "InBandError";
    this.error = error;
    if (answerStatus !== undefined) this.answerStatus = answerStatus;
  }
}

/**
 * What an error that ended a stream already answering is told as: a connection the platform reports broken (its error
 * names a code on its cause, as `UND_ERR_SOCKET`) is an answer lost part way (inner#2417); any other stays as it came.
 * @param error - What the stream carried, or its read threw.
 * @param upstream - The upstream that was answering.
 * @returns The error to end the stream with.
 */
function brokenOff(error: unknown, upstream: string): unknown {
  return error instanceof TypeError && typeof (error.cause as { code?: unknown } | undefined)?.code === "string" ? new NoAnswer(upstream, error) : error;
}

/**
 * The failure class of a status and body, read with the answering vendor's own forms.
 * @param status - The status, or an in-band error's code.
 * @param body - The parsed error body.
 * @param vendor - The vendor that answered.
 * @returns The failure.
 */
export function statusFailure(status: number, body: unknown, vendor: Vendor | undefined): Failure {
  const refusal = vendor?.refusal(status, body);
  return refusal === undefined ? { kind: "http_status", status } : { kind: refusal };
}

/**
 * The failure an error carried as a value stands for (an in-band error part, or the error
 * OpenRouter's SDK puts on a status-200 answer), read with the vendor's own forms.
 * @param value - The error value.
 * @param vendor - The vendor that answered.
 * @returns The failure, or undefined when the value names no status.
 */
function valueFailure(value: unknown, vendor: Vendor | undefined): Failure | undefined {
  const status = inBandStatusOf(vendor, value);
  return status === undefined ? undefined : statusFailure(status, inBandBodyOf(value), vendor);
}

/**
 * The failure class of an error a model call threw, read down its cause chain.
 * @param error - What the call threw.
 * @param vendor - The vendor of the upstream that answered; its refusal forms are the only ones read.
 * @returns Its class, or null for an error that is none of them.
 */
export function classifyLlm(error: unknown, vendor?: Vendor): Failure | null {
  const seen = new Set<unknown>();
  for (let current: unknown = error; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current);
    if (current instanceof NotSent) return { kind: "not_sent" };
    if (current instanceof NoAnswer) return { kind: "no_answer" };
    if (current instanceof Aborted || current.name === "AbortError" || current.name === "TimeoutError") return { kind: "aborted" };
  }
  if (APICallError.isInstance(error) && typeof error.statusCode === "number") {
    // OpenRouter's SDK throws a 200 whose body is an error as a status-200 error carrying that
    // error as data; it is judged by its own code, as the same error in a stream is.
    const carried = error.statusCode === 200 && error.data !== undefined ? valueFailure(error.data, vendor) : undefined;
    if (carried !== undefined) return carried;
    return statusFailure(error.statusCode, parsed(error.responseBody), vendor);
  }
  if (error instanceof InBandError) return valueFailure(error.error, vendor) ?? null;
  if (error instanceof HttpStatus) return statusFailure(error.status, parsed(error.body), vendor);
  return null;
}

/**
 * Wait before a retry on the same upstream: as long as the upstream
 * asked, up to a minute; beyond that the upstream is not retried. Otherwise a
 * full-jitter backoff. The wait ends with the call's signal.
 * @param error - What the attempt threw.
 * @param retry - The retry about to be made, from 1.
 * @param signal - The call's signal.
 * @returns Whether to retry or to leave the upstream.
 * @throws {Aborted} When the signal ends the wait.
 */
export async function pauseBeforeRetry(error: unknown, retry: number, signal: AbortSignal | undefined): Promise<"retry" | "switch"> {
  /**
   * One response header of the failure, from the AI SDK's error or provider's own.
   * @param name - The header, lower-case.
   * @returns Its value, or null.
   */
  const header = (name: string): string | null => {
    if (APICallError.isInstance(error)) return error.responseHeaders?.[name] ?? null;
    return error instanceof HttpStatus ? (error.headers?.get(name) ?? null) : null;
  };
  const ms = header("retry-after-ms")?.trim();
  const asked = ms !== undefined && /^\d+$/.test(ms) ? Number(ms) : retryAfterOf(header("retry-after"));
  if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) return "switch";
  await wait(asked ?? backoff(retry), { replaySafe: false, ...(signal ? { signal } : {}) }, "the model call");
  return "retry";
}

/**
 * The lookup a finished call carries: an upstream that reports
 * generations, a generation id, and no cost reported on the answer.
 * @param upstream - The upstream that served the call.
 * @param costs - How that upstream reports costs, when it does.
 * @param generationId - The id the answer carried, if any.
 * @param metadata - The answer's provider metadata.
 * @returns The lookup, or undefined when there is nothing to look up.
 */
export function costRefOf(upstream: string, costs: ReportedCosts | undefined, generationId: unknown, metadata: unknown): { upstream: string; generationId: string } | undefined {
  return costs !== undefined && costs.isGeneration(generationId) && costs.reported(metadata) === undefined ? { upstream, generationId } : undefined;
}

/** A language model that switches upstream before its first content and then stays. */
export class SwitchingModel implements ModelV4 {
  readonly specificationVersion = "v4" as const;
  readonly provider = "breatic";
  readonly modelId: string;
  readonly supportedUrls: ModelV4["supportedUrls"];
  private pinned: Candidate | undefined;

  /**
   * Build the model of one prepared call.
   * @param setup - The call's route and upstream models.
   */
  constructor(private readonly setup: SwitchingSetup) {
    this.modelId = setup.modelId;
    // The first upstream's: the AI SDK downloads any other url itself.
    this.supportedUrls = setup.modelFor(setup.plan.order[0]!).supportedUrls;
  }

  /**
   * Note which model and upstream an error ended.
   * @param error - The error, or the value a stream carried.
   * @param upstream - The upstream.
   * @returns The same error.
   */
  private failedOn(error: unknown, upstream: string): unknown {
    noteFailedCall(error, { model: this.modelId, upstream });
    return error;
  }

  /**
   * Run one model call: on the pinned upstream with its retries, or along the route.
   * @param run - The call on one upstream.
   * @param signal - The call's signal, which ends a wait before a retry.
   * @returns What it answered and who served it.
   * @throws {unknown} The call's own error when it may not move on, or NoUpstreamAvailable, as the setup's `failed` throws it.
   */
  private async attempt<T>(run: (candidate: Candidate) => Promise<T>, signal: AbortSignal | undefined): Promise<{ value: T; servedBy: Candidate }> {
    /**
     * The call on one upstream, its failure noted with that upstream.
     * @param candidate - The upstream.
     * @returns What it answered.
     * @throws {unknown} What the call threw.
     */
    const noting = async (candidate: Candidate): Promise<T> => {
      try {
        return await run(candidate);
      } catch (error) {
        throw this.failedOn(error, candidate.upstream);
      }
    };
    try {
      return await this.tried(noting, signal);
    } catch (error) {
      throw this.setup.failed(error);
    }
  }

  /**
   * Run one model call: on the pinned upstream with its retries, or along the route.
   * @param run - The call on one upstream.
   * @param signal - The call's signal, which ends a wait before a retry.
   * @returns What it answered and who served it.
   * @throws {unknown} The call's own error when it may not move on, or NoUpstreamAvailable.
   */
  private async tried<T>(run: (candidate: Candidate) => Promise<T>, signal: AbortSignal | undefined): Promise<{ value: T; servedBy: Candidate }> {
    const pinned = this.pinned;
    if (pinned !== undefined) {
      /**
       * One try on the pinned upstream, and the retries after it.
       * @param retries - The retries made so far.
       * @returns What it answered.
       * @throws {unknown} What the last try threw.
       */
      const onPinned = async (retries: number): Promise<{ value: T; servedBy: Candidate }> => {
        try {
          return { value: await run(pinned), servedBy: pinned };
        } catch (error) {
          // Pinned: only a request that never left and a passing status are retried, here
          // and never elsewhere; a missing model or balance is thrown at once, since a retry cannot fix it.
          const failure = classifyLlm(error, this.setup.vendorFor(pinned.upstream));
          const passing = failure?.kind === "not_sent" || (failure?.kind === "http_status" && passingStatus(failure.status, "llm_before_content"));
          if (!passing || retries >= this.setup.maxRetries) throw error;
          if ((await pauseBeforeRetry(error, retries + 1, signal)) === "switch") throw error;
          return onPinned(retries + 1);
        }
      };
      return onPinned(0);
    }
    const served = await tryInOrder(this.setup.plan, {
      phase: "llm_before_content",
      maxRetries: this.setup.maxRetries,
      attempt: run,
      classify: (error, c) => classifyLlm(error, this.setup.vendorFor(c.upstream)),
      pause: (error, retry) => pauseBeforeRetry(error, retry, signal),
    });
    const by = this.setup.plan.order.find((c) => c.upstream === served.servedBy)!;
    this.pinned = by;
    return { value: served.value, servedBy: by };
  }

  /**
   * The `breatic` metadata of a finished model call.
   * @param upstream - Who served it.
   * @param generationId - Its generation id, when the upstream gave one.
   * @param metadata - The call's provider metadata.
   * @param sentAt - When the request that served it was sent, in epoch ms: a direct price is the one in effect then.
   * @returns The metadata to add.
   */
  private finished(upstream: string, generationId: string | undefined, metadata: unknown, sentAt: number): Record<string, unknown> {
    const costRef = costRefOf(upstream, this.setup.vendorFor(upstream).costs, generationId, metadata);
    return { ...this.setup.breatic, upstream, sentAt, ...(costRef === undefined ? {} : { costRef }) };
  }

  /**
   * Why a call ended, a cut at the upstream's own limit for one request told as any other length cut, so the caller
   * carries the reply on or tells the user it is unfinished.
   * @param upstream - Who served it.
   * @param reason - The reason its SDK read.
   * @returns The reason to hand on.
   */
  private endedBy(upstream: string, reason: FinishReason): FinishReason {
    const limit = this.setup.vendorFor(upstream).requestLimitReason;
    return limit !== undefined && reason.raw === limit ? { ...reason, unified: "length" } : reason;
  }

  /**
   * Hand a generation an upstream billed to the call's pending lookups.
   * @param upstream - The upstream that answered.
   * @param generationId - The id the answer named, if any.
   * @returns The id, when it is one the upstream's costs are looked up by.
   */
  private track(upstream: string, generationId: unknown): string | undefined {
    const costs = this.setup.vendorFor(upstream).costs;
    if (costs === undefined || !costs.isGeneration(generationId)) return undefined;
    this.setup.pending.set(generationId, { state: "pending", lookup: { upstream, generationId } });
    return generationId;
  }

  /**
   * Hand over the generation a streamed answer names, withdrawing the missing cost it was held
   * under since it opened: from then on it is looked up by that generation.
   * @param upstream - The upstream that answered.
   * @param generationId - The id a part named, if any.
   * @param opened - The answer's missing entry, while it has one.
   * @param opened.missing - Its key.
   * @returns The id, when it is one the upstream's costs are looked up by.
   */
  private named(upstream: string, generationId: unknown, opened: { missing?: string }): string | undefined {
    const id = this.track(upstream, generationId);
    if (id !== undefined && opened.missing !== undefined) {
      this.setup.pending.delete(opened.missing);
      delete opened.missing;
    }
    return id;
  }

  /**
   * Hand a billed call whose cost nothing can look up to the call's pending costs, as missing.
   * @param upstream - The upstream that answered.
   * @param reason - Why its cost is unknown.
   * @returns The key it is held under.
   */
  private missing(upstream: string, reason: string): string {
    const key = `${upstream}:${crypto.randomUUID()}`;
    this.setup.pending.set(key, { state: "missing", reason, upstream });
    return key;
  }

  /**
   * One model call, whole.
   * @param options - The AI SDK's call options.
   * @returns The answer, its metadata naming the upstream that served it.
   * @throws {unknown} As `attempt` throws.
   */
  async doGenerate(options: CallOptions): Promise<GenerateResult> {
    const { value: { answer, sentAt }, servedBy } = await this.attempt(async (c) => {
      const costs = this.setup.vendorFor(c.upstream).costs;
      // The answer's status, and a copy of its body when a 2xx may name a generation; any other copy
      // is cancelled at once. The SDK fetches once per call (its own retries are off).
      let last: { status: number; copy: Response | undefined } | undefined;
      /**
       * Keep what the call needs of the answer the SDK fetched.
       * @param copy - A copy of the answer.
       */
      const keep = (copy: Response): void => {
        const needed = costs !== undefined && isSuccess(copy.status);
        // Cancelling one branch of a fresh clone settles once the other branch ends; neither has errored yet, so it never rejects.
        if (!needed) void copy.body?.cancel().catch(/* v8 ignore next -- @preserve */ () => undefined);
        last = { status: copy.status, copy: needed ? copy : undefined };
      };
      try {
        // The moment of the request that served the call, which its finish carries.
        const sentAt = Date.now();
        const answer = await tapAnswers(keep, async () => this.setup.modelFor(c).doGenerate(options));
        // The SDK read its branch to the end, so cancelling the kept copy settles and never rejects.
        void last?.copy?.body?.cancel().catch(/* v8 ignore next -- @preserve */ () => undefined);
        return { answer, sentAt };
      } catch (error) {
        // A 2xx that arrived was billed, however the call then ended (its SDK refused the body, it
        // was cut, the caller stopped): by the generation it names, else missing.
        if (last !== undefined && isSuccess(last.status)) {
          const text = last.copy === undefined ? "" : await last.copy.text().catch(() => "");
          const id = costs === undefined ? undefined : this.track(c.upstream, costs.ofBody(parsed(text)).id);
          if (id === undefined) this.missing(c.upstream, `${c.upstream} answered ${last.status} and the call ended before it could use the answer`);
        }
        throw error;
      }
    }, options.abortSignal);
    const responseId = answer.response?.id;
    const id = this.setup.vendorFor(servedBy.upstream).costs?.isGeneration(responseId) === true ? responseId : undefined;
    const breatic = this.finished(servedBy.upstream, id, answer.providerMetadata, sentAt);
    return { ...answer, finishReason: this.endedBy(servedBy.upstream, answer.finishReason), providerMetadata: { ...answer.providerMetadata, breatic: breatic as Record<string, never> } };
  }

  /**
   * One model call, streamed; parts before the first content are held until it arrives. The
   * upstream is asked for raw chunks so a generation is registered from the first chunk, an
   * error included; they reach the caller only when it asked for them.
   * @param options - The AI SDK's call options.
   * @returns The stream, its finish naming the upstream that served it.
   * @throws {unknown} As `attempt` throws.
   */
  async doStream(options: CallOptions): Promise<StreamResult> {
    const { pending } = this.setup;
    const { value, servedBy } = await this.attempt(async (c) => {
      const sentAt = Date.now();
      const result = await this.setup.modelFor(c).doStream({ ...options, includeRawChunks: true });
      // An opened stream was billed: it is missing until it names a generation to look up, or until
      // its finish is read; a direct vendor never names one.
      const opened: { missing?: string } = { missing: this.missing(c.upstream, `${c.upstream} opened a stream that did not finish`) };
      const reader = result.stream.getReader();
      const held: StreamPart[] = [];
      /**
       * The stream's next part, the stream cancelled when reading it fails.
       * @returns The read.
       * @throws {unknown} What the read threw.
       */
      const next = async (): Promise<ReadableStreamReadResult<StreamPart>> => {
        try {
          return await reader.read();
        } catch (error) {
          await reader.cancel().catch(() => undefined);
          throw error;
        }
      };
      for (let read = await next(); !read.done; read = await next()) {
        // Registered as soon as it is read: a call stopped before its content is still billed.
        const part = read.value;
        this.named(c.upstream, idOf(part, this.setup.vendorFor(c.upstream).costs), opened);
        if (part.type === "error") {
          // An AI SDK stream stays readable after an error part, so its cancel resolves.
          await reader.cancel().catch(/* v8 ignore next -- @preserve */ () => undefined);
          throw new InBandError(part.error);
        }
        held.push(part);
        if (CONTENT.has(part.type) || part.type === "finish") break;
      }
      return { result, reader, held, opened, sentAt };
    }, options.abortSignal);
    const { result, reader, held, opened, sentAt } = value;
    const upstream = servedBy.upstream;
    const costs = this.setup.vendorFor(upstream).costs;
    let generationId: string | undefined;
    /**
     * What ended the stream, told as an answer broken off when it was, and noted with who was answering.
     * @param error - What the stream carried, or its read threw.
     * @returns The error to end it with.
     */
    const ended = (error: unknown): unknown => this.failedOn(brokenOff(error, upstream), upstream);
    /**
     * Note the generation a part names and mark the finish with who served it.
     * @param part - One part of the stream.
     * @returns The part to hand on, or undefined for a raw chunk the caller did not ask for.
     */
    const pass = (part: StreamPart): StreamPart | undefined => {
      if (part.type === "raw" || part.type === "response-metadata") {
        generationId = this.named(upstream, idOf(part, costs), opened) ?? generationId;
        return part.type === "raw" && options.includeRawChunks !== true ? undefined : part;
      }
      if (part.type === "error") return { ...part, error: ended(part.error) };
      if (part.type !== "finish") return part;
      // The AI SDK reports the end of the call once it reads the finish, a stop or not, and the
      // finish hands its generation over as costRef; so the generation leaves the pending
      // lookups here, and a stream stopped before its finish keeps it there.
      if (generationId !== undefined) pending.delete(generationId);
      if (opened.missing !== undefined) pending.delete(opened.missing);
      const breatic = this.finished(upstream, generationId, part.providerMetadata, sentAt);
      return { ...part, finishReason: this.endedBy(upstream, part.finishReason), providerMetadata: { ...part.providerMetadata, breatic: breatic as Record<string, never> } };
    };
    const stream = new ReadableStream<StreamPart>(
      {
        async pull(controller) {
          for (;;) {
            let part = held.shift();
            if (part === undefined) {
              let read: ReadableStreamReadResult<StreamPart>;
              try {
                read = await reader.read();
              } catch (error) {
                controller.error(ended(error));
                return;
              }
              if (read.done) {
                controller.close();
                return;
              }
              part = read.value;
            }
            const out = pass(part);
            if (out !== undefined) {
              controller.enqueue(out);
              return;
            }
          }
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      },
      // Read only on demand: a part is passed on, and its generation handed over, only when the reader asks for it.
      { highWaterMark: 0 },
    );
    return { ...result, stream };
  }
}
