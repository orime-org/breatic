// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The LLM part of a provider instance: routing a model id to
 * its upstreams, what each upstream is sent, the cost of a finished call,
 * reading media, the decisions endpoint and the picture capability.
 */

import type { JSONValue, SystemModelMessage } from "ai";
import { candidateOf, exclusiveOn, ProviderConfigError, type LlmRoute, type ProviderConfig } from "@provider/config/schema.js";
import { feeOf, termsOf } from "@provider/config/fee.js";
import { charge, rate, type ChargeTerms, type Cost, type Payer, type PendingCost, type TokenBuckets, type UpstreamCharge } from "@provider/cost.js";
import { AccountKeyFailure, BilledAnswerLost, NoUpstreamAvailable, UnderstandInterrupted, UpstreamRequestRejected } from "@provider/errors.js";
import { HttpStatus, NoAnswer } from "@provider/http/errors.js";
import { answerText, boundSignal, fetchJson, isSuccess, parsed, send } from "@provider/http/request.js";
import { SYSTEM_PART_ORDER, type CapabilityPolicy, type CallWants, type FinishedCall, type LlmApi, type PreparedCall, type SystemParts } from "@provider/llm/api.js";
import { priceAt, tokenUsd } from "@provider/llm/prices.js";
import { classifyLlm, costRefOf, InBandError, pauseBeforeRetry, statusFailure, SwitchingModel } from "@provider/llm/switching.js";
import { AnswerUnread, assertSucceeded, MediaReadFailed, StepRefused, UnreadableAnswer, type UnderstandSession } from "@provider/llm/understand/adapter.js";
import { understandAdapterOf } from "@provider/llm/understand/dispatch.js";
import { messagesSpeakerOf } from "@provider/llm/upstreams/messages.js";
import { assertAccountReaches, hasKey, keyFailureOf, keyFor, keyScope, llmFailureOn, ownerMarked, paidAsMarked, paidOn, payerMark, triedOn, type KeySet } from "@provider/keys.js";
import { cacheMark, hasLlmAdapter, isClaude, messageOf, optionsFor, vendorOf, type ModelV4, type Vendor, type VendorOptions } from "@provider/llm/vendors.js";
import type { MessagesPlan } from "@provider/messages/relay.js";
import type { ProviderOptions } from "@provider/provider.js";
import type { Availability } from "@provider/pricing/estimate.js";
import { accountFailureOf, type Failure } from "@provider/routing/decide.js";
import { planRoute, type Candidate, type Route, type RoutePlan } from "@provider/routing/route.js";
import { tryInOrder } from "@provider/routing/try-in-order.js";

/** How long a decisions refusal's words may take to arrive; the status already says what happened. */
const REFUSAL_WORDS_MS = 500;

const DEFAULT_ROUTE: Route = { mode: "default" };

/** One model's cached context window and its clocks. */
interface WindowEntry {
  window: number | undefined;
  freshUntil: number;
  retryAfter: number;
  refreshing: Promise<void> | undefined;
}

/**
 * Wait for the shared refresh while letting just this caller leave.
 * @param pending - The shared request, which this function never cancels.
 * @param signal - This caller's stop signal.
 * @returns Once the refresh settles, for a caller still waiting.
 * @throws {unknown} The stop signal's reason when the caller leaves.
 */
async function waitForCatalog(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (signal === undefined) return pending;
  return new Promise<void>((resolve, reject) => {
    /**
     * Reject only this wait and leave the refresh alive.
     */
    const stop = (): void => {
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
    void pending.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}

/**
 * Apply the caller's text cleaning to every string and key of a value.
 * @param value - The value.
 * @param clean - The cleaning.
 * @returns The cleaned copy.
 */
function cleanDeep(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v, clean));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), cleanDeep(v, clean)]));
  }
  return value;
}

/**
 * The LLM part of a provider instance.
 * @param config - The validated configuration.
 * @param options - The caller's options.
 * @param deploymentKeys - The deployment's key set, which a call handed no key set runs on.
 * @returns The LLM API.
 */
export function createLlm(config: ProviderConfig, options: ProviderOptions, deploymentKeys: KeySet): LlmApi {
  /** Each upstream's model factory on the deployment's keys, by the key it was built with (hashed). */
  const factories = new Map<string, (modelId: string) => ModelV4>();
  let refreshing: Promise<void> | undefined;
  let catalog: { pictures: ReadonlyMap<string, boolean>; freshUntil: number; retryAfter: number } = {
    pictures: new Map(),
    freshUntil: 0,
    retryAfter: 0,
  };
  /** Each model's context window and its clocks, refreshed apart from the model list. */
  const windows = new Map<string, WindowEntry>();

  /**
   * An upstream's adapter kind.
   * @param upstream - The upstream.
   * @returns Its kind.
   */
  const kindOf = (upstream: string): string => config.upstreams[upstream]!.kind;

  /**
   * An upstream's LLM adapter, when its kind has one (a media upstream has none).
   * @param upstream - The upstream.
   * @returns Its adapter, or undefined.
   */
  const llmVendorOf = (upstream: string): Vendor | undefined => (hasLlmAdapter(kindOf(upstream)) ? vendorOf(kindOf(upstream)) : undefined);

  /**
   * The id an upstream serves our model id under.
   * @param route - The route that matched.
   * @param upstream - The upstream.
   * @param modelId - Our model id.
   * @returns The upstream's id.
   */
  const vendorModelId = (route: LlmRoute, upstream: string, modelId: string): string => {
    const vendor = vendorOf(kindOf(upstream));
    return config.llm.vendor_ids[modelId]?.[upstream] ?? (vendor.gateway ? modelId : vendor.vendorId(modelId.slice(route.prefix.length)));
  };

  /**
   * The model an upstream serves our model id as. An account's client is built for the call and kept nowhere else
   * (inner#1953), so a key the user replaced or deleted leaves no copy in the process; the deployment's is reused.
   * @param route - The route that matched.
   * @param upstream - The upstream.
   * @param modelId - Our model id.
   * @param keys - The key set the call is sent on.
   * @returns Its model.
   */
  const modelOn = (route: LlmRoute, upstream: string, modelId: string, keys: KeySet): ModelV4 => {
    const decl = config.upstreams[upstream]!;
    const key = keyFor(keys, upstream);
    if (keys.owner === "account") return vendorOf(decl.kind).build(decl, key)(vendorModelId(route, upstream, modelId));
    const cacheKey = keyScope(upstream, key);
    let factory = factories.get(cacheKey);
    if (factory === undefined) {
      factory = vendorOf(decl.kind).build(decl, key);
      factories.set(cacheKey, factory);
    }
    return factory(vendorModelId(route, upstream, modelId));
  };

  /**
   * The first route a model id matches.
   * @param routes - The routes to look in.
   * @param modelId - Our model id.
   * @returns The route.
   * @throws {UpstreamRequestRejected} When no route matches.
   */
  const routeOf = (routes: readonly LlmRoute[], modelId: string): LlmRoute => {
    const route = routes.find((r) => modelId.startsWith(r.prefix));
    if (route === undefined) throw new UpstreamRequestRejected(modelId, "", `No LLM route matches ${modelId}`);
    return route;
  };

  /**
   * The upstreams a call tries, in order.
   * @param route - The matched route.
   * @param modelId - Our model id.
   * @param given - The caller's mode.
   * @param keys - The key set; an account's tries only the first upstream it holds a key for.
   * @returns The plan.
   * @throws {NoUpstreamAvailable} When none is configured.
   * @throws {UpstreamRequestRejected} When the mode names an upstream the route does not have.
   * @throws {AccountKeyFailure} When an account's set holds a key for none of the route's upstreams.
   * @throws {MalformedKey} When an account's key is not printable ASCII.
   */
  const planFor = (route: LlmRoute, modelId: string, given: Route, keys: KeySet): RoutePlan => {
    // On the exclusive upstream a call pinned to another upstream is served as the default route is.
    const chosen = exclusiveOn(config, keys) === undefined ? given : DEFAULT_ROUTE;
    const candidates = candidatesOn(route, keys);
    assertAccountReaches(modelId, keys, candidates);
    const plan = planRoute(modelId, chosen.mode === "cheapest" ? DEFAULT_ROUTE : chosen, candidates);
    const order = chosen.mode === "cheapest" ? byUnitPrice(modelId, plan.order, keys.owner) : plan.order;
    return { ...plan, order: triedOn(keys, order), ...(keys.owner === "account" ? { heldToOne: true as const } : {}) };
  };

  /**
   * Upstreams cheapest first by unit price: input first, then output, then weight; an upstream without a price goes
   * last. A price is what the keys pay, the upstream's top-up fee on them in it (OpenRouter's on ours). One moment for
   * the whole ranking: the direct price in effect now.
   * @param modelId - Our model id.
   * @param upstreams - The upstreams, each with its weight.
   * @param owner - Whose keys the call runs on.
   * @returns Them in price order.
   */
  const byUnitPrice = <T extends { upstream: string; weight: number }>(modelId: string, upstreams: readonly T[], owner: Payer): T[] => {
    const at = Date.now();
    const direct = priceAt(config.llm.prices[modelId], at);
    /**
     * An upstream's input and output unit prices.
     * @param c - The upstream.
     * @returns Both prices; infinite when unknown.
     */
    const price = (c: T): [number, number] => {
      const listed = vendorOf(kindOf(c.upstream)).listedPrice;
      const p = listed === undefined ? direct : listed(config.llm, modelId, at);
      const paid = 1 + feeOf(config, c.upstream, owner);
      return p === undefined ? [Infinity, Infinity] : [p.input_cache_miss_per_mtok * paid, p.output_per_mtok * paid];
    };
    return [...upstreams].sort((a, b) => {
      const [pa, pb] = [price(a), price(b)];
      return pa[0] - pb[0] || pa[1] - pb[1] || a.weight - b.weight;
    });
  };

  /**
   * A route's upstreams as routing candidates, in the order the route holds them:
   * lowest weight first, since parseProviderConfig sorts every route when it loads; the exclusive upstream alone on the
   * deployment's keys that hold its key.
   * @param route - The route.
   * @param keys - The key set.
   * @returns One candidate per upstream.
   */
  const candidatesOn = (route: LlmRoute, keys: KeySet): Candidate[] => {
    const exclusive = exclusiveOn(config, keys);
    if (exclusive !== undefined) return [candidateOf(config, exclusive, 0, keys)];
    return route.upstreams.map(({ upstream, weight }) => candidateOf(config, upstream, weight, keys));
  };

  /**
   * The upstreams that serve the decisions endpoint, the one it uses first.
   * @param keys - The key set.
   * @returns Their names.
   */
  const judgeUpstreams = (keys: KeySet): string[] => {
    const exclusive = exclusiveOn(config, keys);
    if (exclusive !== undefined) return [exclusive];
    const names = Object.keys(config.upstreams).filter((u) => llmVendorOf(u)?.decisions !== undefined);
    const used = names.find((u) => hasKey(keys, u)) ?? names[0];
    return used === undefined ? [] : [used, ...names.filter((u) => u !== used)];
  };

  /**
   * Candidates as an availability answer, marked with the exclusive upstream the key set's calls go to alone.
   * @param candidates - The candidates.
   * @param keys - The key set.
   * @returns The availability.
   */
  const availabilityOf = (candidates: readonly Candidate[], keys: KeySet): Availability => {
    const exclusive = exclusiveOn(config, keys);
    return {
      upstreams: candidates.map(({ upstream, weight, configured, envVar }) => ({ upstream, weight, configured, envVar })),
      ...(exclusive === undefined ? {} : { exclusive }),
    };
  };

  /**
   * What an upstream is told about where to send one call, its own routing options, or nothing.
   * @param upstream - The upstream the call goes to.
   * @param modelId - Our model id.
   * @param chosen - The caller's mode.
   * @param pinned - Whether the call is held to the model's backend pin: an understand call is, a prepared call never.
   * @returns The options, or undefined.
   */
  const routingFor = (upstream: string, modelId: string, chosen: Route, pinned: boolean): VendorOptions | undefined =>
    vendorOf(kindOf(upstream)).routing?.(config.llm, modelId, chosen.mode === "cheapest", pinned);

  /**
   * What a call sends each upstream of its plan, keyed by the SDK name each reads.
   * @param plan - The plan.
   * @param modelId - Our model id.
   * @param wants - What the call asks for.
   * @param chosen - The caller's mode.
   * @returns The merged provider options.
   */
  const providerOptionsFor = (plan: RoutePlan, modelId: string, wants: CallWants, chosen: Route): Record<string, VendorOptions> => {
    const merged: Record<string, VendorOptions> = {};
    for (const { upstream } of plan.order) {
      const vendor = vendorOf(kindOf(upstream));
      // A prepared call is never pinned to a backend: the pin is understand's alone.
      const provider = routingFor(upstream, modelId, chosen, false);
      merged[vendor.sdkName] = { ...optionsFor(vendor, modelId, wants), ...(provider === undefined ? {} : { provider }) };
    }
    return merged;
  };

  /**
   * The upstream a finished call names as the one that served it.
   * @param finished - The call's metadata.
   * @returns The upstream, when the configuration declares it.
   */
  const servedBy = (finished: Pick<FinishedCall, "providerMetadata">): string | undefined => {
    const upstream = (finished.providerMetadata?.breatic as { upstream?: unknown } | undefined)?.upstream;
    return typeof upstream === "string" && config.upstreams[upstream] !== undefined ? upstream : undefined;
  };

  /**
   * The backend the gateway that served a finished call handed it to.
   * @param finished - The call's metadata.
   * @returns The gateway's name for that backend; nothing for a direct upstream or a finish that names none.
   */
  const backendOf = (finished: Pick<FinishedCall, "providerMetadata">): string | undefined => {
    const upstream = servedBy(finished);
    return upstream === undefined ? undefined : llmVendorOf(upstream)?.backend?.(finished.providerMetadata);
  };

  /**
   * The terms an upstream's charge on one owner's keys is rated under.
   * @param upstream - The upstream that charged.
   * @param owner - Whose keys paid.
   * @returns The terms.
   */
  const termsOn = (upstream: string, owner: Payer): ChargeTerms => termsOf(upstream, config.upstreams[upstream], owner);

  /**
   * The cost of a finished call: its upstream's charge, rated on the keys its metadata names, marked with its payer.
   * @param finished - The call's model, usage and metadata.
   * @returns Known, pending or missing.
   */
  const costOf = (finished: FinishedCall): Cost => {
    const breatic = finished.providerMetadata?.breatic;
    const upstream = servedBy(finished);
    const cost: Cost = upstream === undefined
      ? { state: "missing", reason: "the call names no upstream", tokens: tokensOf(finished) }
      : rate(chargeOf(finished, upstream), termsOn(upstream, ownerMarked(breatic)));
    return paidAsMarked(breatic)(cost);
  };

  /**
   * The token buckets of a finished call: input counts every input token, the cached among them; reasoning is part of
   * output.
   * @param finished - The call's usage.
   * @returns The buckets.
   */
  const tokensOf = (finished: Pick<FinishedCall, "usage">): TokenBuckets => ({
    input: finished.usage.inputTokens ?? 0,
    cachedInput: finished.usage.inputTokenDetails?.cacheReadTokens ?? 0,
    output: finished.usage.outputTokens ?? 0,
    reasoning: finished.usage.outputTokenDetails?.reasoningTokens ?? 0,
  });

  /**
   * What the upstream that served a finished call charged for it, before it is rated.
   * @param finished - The call's model, usage and metadata.
   * @param upstream - The upstream that served it.
   * @returns Charged, pending or missing.
   */
  const chargeOf = (finished: FinishedCall, upstream: string): UpstreamCharge => {
    const breatic = finished.providerMetadata?.breatic as { costRef?: unknown; cacheTtl?: unknown; sentAt?: unknown } | undefined;
    const { usage } = finished;
    const tokens = tokensOf(finished);
    const costs = llmVendorOf(upstream)?.costs;
    if (costs !== undefined) {
      const reported = costs.reported(finished.providerMetadata);
      if (reported !== undefined) return charge.known(reported, "reported", tokens);
      const ref = breatic?.costRef as { upstream?: unknown; generationId?: unknown } | undefined;
      return typeof ref?.generationId === "string"
        ? charge.pending({ upstream: String(ref.upstream ?? upstream), generationId: ref.generationId })
        : charge.missing(`${upstream} reported no cost and no generation id`, tokens);
    }
    // Priced when the request that served the call was sent, which provider stamped on its finish.
    if (typeof breatic?.sentAt !== "number") return charge.missing(`the call of ${finished.model} on ${upstream} names no send time`, tokens);
    // A finish with no token counts at all (a stream closed before its usage chunk) is unknown, never free; one count
    // alone is priced, as Gemini answers a blocked prompt with its input tokens only.
    if (usage.inputTokens === undefined && usage.outputTokens === undefined) return charge.missing(`${upstream} reported no token usage for ${finished.model}`, tokens);
    const price = priceAt(config.llm.prices[finished.model], breatic.sentAt);
    if (price === undefined) return charge.missing(`no direct price for ${finished.model}`, tokens);
    const written = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
    return charge.known(tokenUsd(price, { input: tokens.input, cachedInput: tokens.cachedInput, written, output: usage.outputTokens ?? 0 }, breatic?.cacheTtl), "price_table", tokens);
  };

  /**
   * The failure class of an understand attempt's error: a vendor's refusal forms are read
   * only on its model answers, never on a preparatory step's.
   * @param error - What the attempt threw.
   * @param upstream - The upstream it was on.
   * @returns Its class, or null.
   */
  const understandFailure = (error: unknown, upstream: string): Failure | null => {
    // The caller's reader failed: the upstream was never asked, so the call stops here and moves on nowhere.
    if (error instanceof MediaReadFailed) return null;
    return classifyLlm(error, error instanceof StepRefused ? undefined : vendorOf(kindOf(upstream)));
  };

  /**
   * How an understand call ended, when it did not answer: a refusal the route
   * stopped on becomes UpstreamRequestRejected with the upstream's status (an error in a 2xx
   * answer with no code of its own takes that answer's status), an unusable answer one with
   * none, running out of upstreams NoUpstreamAvailable, anything else UnderstandInterrupted.
   * Each carries what every billed answer cost, recorded as it arrived.
   * @param model - Our model id.
   * @param upstream - The upstream that answered last.
   * @param error - What the call threw.
   * @param billed - What the billed answers cost, in order.
   * @returns The error to throw.
   */
  const understandEnding = (model: string, upstream: string | undefined, error: unknown, billed: Cost[]): Error => {
    if (error instanceof NoUpstreamAvailable) return new NoUpstreamAvailable(error.model, error.reasons, billed);
    // Each attempt names its upstream as it starts, and a plan with none throws NoUpstreamAvailable, handled above.
    /* v8 ignore next -- @preserve */
    if (upstream === undefined) return new UnderstandInterrupted(model, billed, error);
    if (error instanceof MediaReadFailed) return new UnderstandInterrupted(model, billed, error.cause);
    /**
     * What the refusal was about, read the answering upstream's way from its error value.
     * @param value - The upstream's error value.
     * @returns The reason, when it says one.
     */
    const reasonOf = (value: unknown): { reason?: "content_blocked" } =>
      (understandAdapterOf(kindOf(upstream)).contentBlocked?.(value) === true ? { reason: "content_blocked" } : {});
    if (error instanceof UnreadableAnswer) return new UpstreamRequestRejected(model, upstream, error.message, billed, { cause: error });
    const failure = understandFailure(error, upstream);
    if (error instanceof InBandError) {
      const status = failure?.kind === "http_status" ? failure.status : error.answerStatus;
      // understand builds its InBandError only with the answer's status, so a status is named here.
      /* v8 ignore next -- @preserve */
      if (status === undefined) return new UnderstandInterrupted(model, billed, error);
      const said = (error.error as { message?: unknown } | null)?.message;
      return new UpstreamRequestRejected(model, upstream, typeof said === "string" ? said : error.message, billed, { status, cause: error, ...reasonOf(error.error) });
    }
    if (failure?.kind !== "http_status") return new UnderstandInterrupted(model, billed, error);
    // The refused answer's whole text, a model answer's or an upload step's.
    // understand speaks only through provider's HTTP module, so a status reaches here only on an HttpStatus.
    const refused = parsed(error instanceof HttpStatus ? error.body : /* v8 ignore next -- @preserve */ undefined);
    const said = messageOf(refused);
    const value = (refused as { error?: unknown } | null | undefined)?.error;
    return new UpstreamRequestRejected(model, upstream, said !== "" ? said : (error as Error).message, billed, { status: failure.status, cause: error, ...reasonOf(value) });
  };

  /**
   * What an answer that served nothing cost, read from its body: the cost it
   * reported, else a lookup by the generation it names, else missing for a 2xx.
   * @param upstream - The upstream that answered.
   * @param status - The answer's status.
   * @param text - The answer's body.
   * @param owner - Whose keys it was sent on.
   * @returns The cost, or undefined for a refusal status whose body names none.
   */
  const answerCost = (upstream: string, status: number, text: string | undefined, owner: Payer): Cost | undefined => {
    const costs = vendorOf(kindOf(upstream)).costs;
    const body = costs?.ofBody(parsed(text)) ?? {};
    const ref = costRefOf(upstream, costs, body.id, undefined);
    const raw = body.cost !== undefined ? charge.known(body.cost, "reported")
      : ref !== undefined ? charge.pending(ref)
        : isSuccess(status) ? charge.missing(`${upstream} answered with no cost and no generation id`) : undefined;
    return raw === undefined ? undefined : rate(raw, termsOn(upstream, owner));
  };

  /**
   * The first upstream serving the decisions endpoint that the route allows.
   * @param given - The caller's mode; a pin is served as the default route on the exclusive upstream.
   * @param keys - The key set.
   * @returns Its name, key and the endpoint it serves.
   * @throws {NoUpstreamAvailable} When none has a key.
   * @throws {UpstreamRequestRejected} When the route names an upstream that does not serve it.
   */
  const decisionsUpstream = (given: Route, keys: KeySet): { upstream: string; key: string; decisions: NonNullable<Vendor["decisions"]> } => {
    const chosen = exclusiveOn(config, keys) === undefined ? given : DEFAULT_ROUTE;
    const names = judgeUpstreams(keys);
    // The endpoint's model, named in an error before an upstream is chosen.
    const model = names.length === 0 ? "the decisions endpoint" : llmVendorOf(names[0]!)!.decisions!.model;
    if (chosen.mode === "upstream" && !names.includes(chosen.upstream)) {
      throw new UpstreamRequestRejected(model, chosen.upstream, `${chosen.upstream} does not serve ${model}`);
    }
    const pool = chosen.mode === "upstream" ? [chosen.upstream] : names;
    const configured = pool.find((u) => hasKey(keys, u));
    if (configured === undefined) {
      throw new NoUpstreamAvailable(model, pool.map((u) => ({ upstream: u, kind: "missing_key", envVar: config.upstreams[u]!.key_env })));
    }
    return { upstream: configured, key: keyFor(keys, configured), decisions: llmVendorOf(configured)!.decisions! };
  };

  /**
   * Read the model list of the first upstream that has one into the picture capability of each model.
   * @param policy - Its timeout and cache intervals.
   * @returns Once the cache clocks are updated.
   */
  const refreshCatalog = async (policy: CapabilityPolicy): Promise<void> => {
    try {
      const name = Object.keys(config.upstreams).find((u) => llmVendorOf(u)?.catalog !== undefined);
      if (name === undefined) throw new Error("No upstream to read the model list from");
      const lister = llmVendorOf(name)!.catalog!;
      const body = await fetchJson(
        { url: lister.url(config.upstreams[name]!), method: "GET", headers: { accept: "application/json" } },
        { replaySafe: true, deadlineAt: Date.now() + policy.timeoutMs, maxBodyBytes: Number.MAX_SAFE_INTEGER, idleMs: policy.timeoutMs },
      );
      const pictures = lister.read(body);
      if (pictures === undefined) throw new Error("The model list holds no models");
      catalog = { pictures, freshUntil: Date.now() + policy.ttlMs, retryAfter: 0 };
    } catch {
      catalog = { ...catalog, retryAfter: Date.now() + policy.retryMs };
    }
  };

  /**
   * Read one model's endpoint list, at the first upstream that has a model list, into its context window. A failure
   * keeps the last window and cools down.
   * @param modelId - Our model id.
   * @param entry - Its cache entry, updated in place.
   * @param policy - Its timeout and cache intervals.
   * @returns Once the entry's clocks are updated.
   */
  const refreshWindow = async (modelId: string, entry: WindowEntry, policy: CapabilityPolicy): Promise<void> => {
    try {
      const name = Object.keys(config.upstreams).find((u) => llmVendorOf(u)?.catalog !== undefined);
      if (name === undefined) throw new Error("No upstream to read the endpoint list from");
      const reader = llmVendorOf(name)!.catalog!.contextWindow;
      const body = await fetchJson(
        { url: reader.url(config.upstreams[name]!, modelId), method: "GET", headers: { accept: "application/json" } },
        { replaySafe: true, deadlineAt: Date.now() + policy.timeoutMs, maxBodyBytes: Number.MAX_SAFE_INTEGER, idleMs: policy.timeoutMs },
      );
      const window = reader.read(body);
      if (window === undefined) throw new Error("No endpoint of the model states a context length");
      Object.assign(entry, { window, freshUntil: Date.now() + policy.ttlMs, retryAfter: 0 });
    } catch {
      entry.retryAfter = Date.now() + policy.retryMs;
    }
  };

  /**
   * One model's context window, refreshed when its cache is stale and not cooling down.
   * @param modelId - Our model id.
   * @param policy - Its timeout and cache intervals.
   * @param signal - The waiting caller's stop signal.
   * @returns The window, or undefined when it has never been read.
   * @throws {unknown} The stop signal's reason when the caller leaves.
   */
  const contextWindowOf = async (modelId: string, policy: CapabilityPolicy, signal?: AbortSignal): Promise<number | undefined> => {
    let entry = windows.get(modelId);
    if (entry === undefined) {
      entry = { window: undefined, freshUntil: 0, retryAfter: 0, refreshing: undefined };
      windows.set(modelId, entry);
    }
    const now = Date.now();
    if (now >= entry.freshUntil && now >= entry.retryAfter) {
      const one = entry;
      one.refreshing ??= refreshWindow(modelId, one, policy).finally(() => {
        one.refreshing = undefined;
      });
    }
    if (entry.refreshing !== undefined) await waitForCatalog(entry.refreshing, signal);
    return entry.window;
  };

  return {
    prepare(modelId, wants, chosen = DEFAULT_ROUTE, given): PreparedCall {
      const keys = given ?? deploymentKeys;
      const route = routeOf(config.llm.routes, modelId);
      const plan = planFor(route, modelId, chosen, keys);
      const pending = new Map<string, PendingCost>();
      const first = plan.order[0]!.upstream;
      // Built once per upstream for this call, and dropped with it.
      const models = new Map<string, ModelV4>();
      const model = new SwitchingModel({
        modelId,
        plan,
        modelFor: (c) => {
          const built = models.get(c.upstream) ?? modelOn(route, c.upstream, modelId, keys);
          models.set(c.upstream, built);
          return built;
        },
        vendorFor: (upstream) => vendorOf(kindOf(upstream)),
        maxRetries: options.llmMaxRetries,
        pending,
        breatic: { ...(wants.cache === false ? {} : { cacheTtl: wants.cache }), ...payerMark(keys) },
        failed: llmFailureOn(keys, modelId, first, (error) => classifyLlm(error, vendorOf(kindOf(first)))),
      });
      const paid = paidOn(keys);
      const temperature = wants.temperature === undefined || isClaude(modelId) ? {} : { temperature: wants.temperature };
      return {
        model,
        // provider retries and switches itself; an AI SDK retry around it would resend what it gave up on.
        options: { providerOptions: providerOptionsFor(plan, modelId, wants, chosen), maxRetries: 0, ...temperature },
        system(parts: SystemParts): SystemModelMessage[] {
          const marks: Record<string, VendorOptions> = {};
          for (const { upstream } of plan.order) {
            const vendor = vendorOf(kindOf(upstream));
            const mark = cacheMark(vendor, modelId, wants.cache);
            if (Object.keys(mark).length > 0) marks[vendor.sdkName] = mark;
          }
          const present = SYSTEM_PART_ORDER.flatMap((part) => {
            const content = parts[part];
            return content === undefined ? [] : [{ part, content }];
          });
          if (Object.keys(marks).length === 0) {
            return [{ role: "system", content: present.map(({ content }) => content).join("\n\n") }];
          }
          const providerOptions = marks as Record<string, Record<string, JSONValue>>;
          return present.map(({ part, content }) => ({
            role: "system" as const,
            content,
            ...((part === "base" || part === "project") && { providerOptions }),
          }));
        },
        pendingCosts: () => [...pending.values()].map((cost) => paid(cost) as PendingCost),
      };
    },

    costOf,
    servedBy,
    backendOf,

    async understand(request, chosen = DEFAULT_ROUTE, given) {
      const keys = given ?? deploymentKeys;
      const route = routeOf(config.llm.understand_routes, request.model);
      const plan = planFor(route, request.model, chosen, keys);
      const first = plan.order[0]!.upstream;
      const failed = llmFailureOn(keys, request.model, first, (error) => understandFailure(error, first));
      const paid = paidOn(keys);
      const { signal, dispose } = boundSignal({ deadlineAt: request.deadlineAt, ...(request.signal ? { signal: request.signal } : {}) });
      const question = options.cleanText(request.question);
      let answering: string | undefined;
      // What every billed answer cost, in the order they arrived.
      const billed: Cost[] = [];
      const session: UnderstandSession = { uploads: new Map(), cleanups: [] };
      try {
        const served = await tryInOrder(plan, {
          phase: "llm_before_content",
          maxRetries: options.llmMaxRetries,
          classify: (error, c) => understandFailure(error, c.upstream),
          pause: (error, retry) => pauseBeforeRetry(error, retry, signal),
          attempt: async (c) => {
            answering = c.upstream;
            const decl = config.upstreams[c.upstream]!;
            const adapter = understandAdapterOf(decl.kind);
            // Held to the model's backend pin, which is understand's alone, and in cheapest mode sorted by price as a prepared call is.
            const provider = routingFor(c.upstream, request.model, chosen, true);
            let answered;
            try {
              answered = await adapter.ask({
                decl,
                key: keyFor(keys, c.upstream),
                modelId: vendorModelId(route, c.upstream, request.model),
                question,
                media: request.media,
                maxOutputTokens: request.maxOutputTokens,
                ...(provider === undefined ? {} : { provider }),
                deadlineAt: request.deadlineAt,
                signal,
                inlineMaxBytes: config.llm.gemini_inline_max_bytes,
                filePollMs: config.llm.gemini_file_poll_ms,
                session,
              });
            } catch (error) {
              // A 2xx whose body was lost was still billed, for an amount nobody can now read.
              if (error instanceof AnswerUnread) {
                billed.push(rate(charge.missing(`${c.upstream} answered ${error.status} and its body could not be read`), termsOn(c.upstream, keys.owner)));
              }
              throw error;
            }
            // Every billed answer is recorded as it arrives, before the route judges it.
            /**
             * Record what an answer that served nothing carried: a refusal that names a cost or a
             * generation was billed; an unusable 2xx always was, never a price-table guess.
             */
            const recordUnserved = (): void => {
              const cost = answerCost(c.upstream, answered.status, answered.text, keys.owner);
              if (cost !== undefined) billed.push(cost);
            };
            if (!isSuccess(answered.status)) {
              recordUnserved();
              assertSucceeded(answered);
            }
            const reading = adapter.read(answered.body);
            if ("unreadable" in reading) {
              recordUnserved();
              throw new UnreadableAnswer(reading.unreadable);
            }
            const { usage, providerMetadata, generationId, missing } = adapter.billing(answered.body);
            const costRef = costRefOf(c.upstream, vendorOf(kindOf(c.upstream)).costs, generationId, providerMetadata);
            // Marked with the payer as a prepared call's finish is, so an account's own key is never rated with our fee.
            billed.push(missing !== undefined
              ? rate(charge.missing(missing), termsOn(c.upstream, keys.owner))
              : costOf({ model: request.model, usage, providerMetadata: { ...providerMetadata, breatic: { upstream: c.upstream, sentAt: answered.sentAt, ...(costRef ? { costRef } : {}), ...payerMark(keys) } } }));
            if ("error" in reading) throw new InBandError(reading.error, answered.status);
            return reading;
          },
        });
        return { text: served.value.text, finishReason: served.value.finishReason, costs: billed.map(paid), upstream: served.servedBy };
      } catch (error) {
        throw failed(understandEnding(request.model, answering, error, billed.map(paid)));
      } finally {
        dispose();
        for (const cleanup of session.cleanups) cleanup();
      }
    },

    messagesPlan(modelId, given = DEFAULT_ROUTE, keys): MessagesPlan {
      const route = routeOf(config.llm.routes, modelId);
      const onAccount = keys?.owner === "account";
      // On the deployment's keys that hold the exclusive upstream's key, the relay goes there alone, however pinned.
      const exclusive = exclusiveOn(config, keys ?? deploymentKeys);
      const chosen = exclusive === undefined ? given : DEFAULT_ROUTE;
      const listed = exclusive === undefined ? route.upstreams : [{ upstream: exclusive, weight: 0 }];
      // Every upstream of the route that takes a Messages request, whatever keys this process holds: the Worker that
      // sends the call reads its own. On an account's keys, only those the account holds a key for.
      const speaking = listed.filter(({ upstream }) => messagesSpeakerOf(kindOf(upstream)) !== undefined && (!onAccount || hasKey(keys, upstream)));
      if (onAccount && speaking.length === 0) throw new AccountKeyFailure(modelId, "account_key_missing");
      if (chosen.mode === "upstream" && !speaking.some(({ upstream }) => upstream === chosen.upstream)) {
        throw new UpstreamRequestRejected(modelId, chosen.upstream, `${chosen.upstream} takes no Messages request for ${modelId}`);
      }
      const picked = chosen.mode === "upstream"
        ? speaking.filter(({ upstream }) => upstream === chosen.upstream)
        : chosen.mode === "cheapest" ? byUnitPrice(modelId, speaking, onAccount ? "account" : "deployment") : speaking;
      if (picked.length === 0) {
        throw new NoUpstreamAvailable(modelId, route.upstreams.map(({ upstream }) => ({ upstream, kind: "failed", failure: "takes no Messages request" })));
      }
      return {
        model: modelId,
        ...(onAccount ? { keysOwner: "account" as const } : {}),
        candidates: picked.map(({ upstream }) => {
          const decl = config.upstreams[upstream]!;
          // An upstream that reports no cost of its own is priced from the model's direct prices.
          const prices = vendorOf(decl.kind).costs === undefined ? config.llm.prices[modelId] : undefined;
          // The Worker reads no configuration: the fee its charges are rated with travels with the plan.
          const fee = feeOf(config, upstream, onAccount ? "account" : "deployment");
          const provider = routingFor(upstream, modelId, chosen, false);
          return {
            upstream,
            kind: decl.kind,
            baseUrl: decl.base_url,
            vendorModel: vendorModelId(route, upstream, modelId),
            keyEnv: decl.key_env,
            ...(prices === undefined ? {} : { prices }),
            ...(fee === 0 ? {} : { fee }),
            ...(provider === undefined ? {} : { provider }),
          };
        }),
      };
    },

    async judge(request, chosen = DEFAULT_ROUTE, keys) {
      const used = keys ?? deploymentKeys;
      const { upstream, key, decisions } = decisionsUpstream(chosen, used);
      const served = { upstream, model: decisions.model };
      const url = decisions.url(config.upstreams[upstream]!);
      const body = JSON.stringify({
        model: decisions.model,
        state: cleanDeep(request.state, options.cleanText),
        questions: cleanDeep(request.questions, options.cleanText),
      });
      const bounds = { replaySafe: false, deadlineAt: Date.now() + request.budgetMs, ...(request.signal ? { signal: request.signal } : {}) };
      const response = await send({ url, method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body }, bounds);
      let text: string;
      try {
        // A refusal is complete at its status; its words are an addition, and a body that stalls is not worth the
        // rest of the call's budget, so they get a short wait of their own.
        const remaining = Math.max(1, bounds.deadlineAt - Date.now());
        text = await answerText(url, response, Number.MAX_SAFE_INTEGER, isSuccess(response.status) ? remaining : Math.min(remaining, REFUSAL_WORDS_MS), bounds);
      } catch (error) {
        // A 2xx was billed though its body was lost; a refusal's lost body reads as no words.
        throw new NoAnswer(url, new BilledAnswerLost(`the decisions endpoint answered ${response.status} and its body could not be read`, error, served));
      }
      if (!isSuccess(response.status)) {
        // On the payer's own key a refusal of that key is the payer's to act on, never a refusal of the question.
        const turned = used.owner === "account" ? accountFailureOf(statusFailure(response.status, parsed(text), vendorOf(kindOf(upstream))), "llm_before_content") : undefined;
        if (turned?.kind === "account_key_failed") throw keyFailureOf(decisions.model, upstream, turned);
        return { status: response.status, body: text, ...served };
      }
      const reported = vendorOf(kindOf(upstream)).costs?.ofBody(parsed(text)).cost;
      const raw = reported === undefined ? charge.missing("the decisions endpoint reported no cost") : charge.known(reported, "reported");
      return { status: response.status, body: text, cost: paidOn(used)(rate(raw, termsOn(upstream, used.owner))), ...served };
    },

    availability(modelId, use, given) {
      const keys = given ?? deploymentKeys;
      return availabilityOf(candidatesOn(routeOf(use === "call" ? config.llm.routes : config.llm.understand_routes, modelId), keys), keys);
    },

    judgeAvailability(given) {
      const keys = given ?? deploymentKeys;
      return availabilityOf(judgeUpstreams(keys).map((upstream, weight) => candidateOf(config, upstream, weight, keys)), keys);
    },

    assertModelsPriced(models) {
      const problems = new Set<string>();
      for (const model of models) {
        const routes = [config.llm.routes, config.llm.understand_routes].flatMap((list) => list.find((r) => model.startsWith(r.prefix)) ?? []);
        for (const { upstream } of routes.flatMap((r) => r.upstreams)) {
          const decl = config.upstreams[upstream]!;
          if (vendorOf(decl.kind).gateway || !hasKey(deploymentKeys, upstream) || config.llm.prices[model] !== undefined) continue;
          problems.add(`${model}: reached directly on ${upstream} with no token price in llm.yaml`);
        }
      }
      if (problems.size > 0) throw new ProviderConfigError([...problems]);
    },

    async capabilities(modelId, policy, signal) {
      signal?.throwIfAborted();
      /**
       * Whether the model takes pictures: the deployment's override, else the model list.
       * @returns The answer.
       */
      const pictures = async (): Promise<boolean> => {
        if (policy.override !== "auto") return policy.override === "yes";
        const now = Date.now();
        if (now >= catalog.freshUntil && now >= catalog.retryAfter) {
          refreshing ??= refreshCatalog(policy).finally(() => {
            refreshing = undefined;
          });
          await waitForCatalog(refreshing, signal);
        }
        return catalog.pictures.get(modelId) === true;
      };
      const [takesPictures, contextWindow] = await Promise.all([pictures(), contextWindowOf(modelId, policy, signal)]);
      signal?.throwIfAborted();
      return { pictures: takesPictures, ...(contextWindow === undefined ? {} : { contextWindow }) };
    },
  };
}
