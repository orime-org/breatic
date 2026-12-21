// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One request to Brave, from the address to the parsed answer.
 *
 * Two tools reach two endpoints of the same service, and everything between
 * the address and the JSON is the same for both: the header the service names,
 * the redirect it must not follow, the budget each delivery gets, and the three
 * ways the round trip ends badly. Written once here, so that the security
 * invariant among them -- a subscription token must not travel to a host a
 * redirect names -- is stated in one place rather than copied per endpoint.
 */
import { env } from "@breatic/core";
import { exclusiveOn } from "@breatic/provider";
import { httpRequest, reasonOf, readWithin } from "@breatic/shared";

import {
  failedWith,
  isStop,
  notOurPayloadReason,
  readFailedReason,
  refusalReason,
  stoppedByUser,
} from "@domain/agent/tools/failure.js";
import type { FailureVoice } from "@domain/agent/tools/failure.js";
import { provider } from "@domain/provider/instance.js";

const BRAVE = "https://api.search.brave.com";

/** Where a search goes: the address Brave's paths follow, the headers that carry the key, and whose service it is. */
export interface SearchRoute {
  /** Brave's own paths (`/res/v1/...`) are appended to it. */
  base: string;
  headers: Record<string, string>;
  /** Whose service answers it, as the usage records name it: the gateway upstream's name, or `brave`. */
  provider: string;
  /** Whether it goes through our gateway, which states its charge in `X-Orime-Cost`. */
  viaGateway: boolean;
}

/**
 * Where this deployment sends a search (inner#2460). With ORIME_SEARCH_ENABLED on and the gateway routing the
 * deployment's model calls, to the gateway's Brave endpoint with the gateway key: that endpoint takes official keys
 * only, so a deployment declares that its key may search. Otherwise to Brave with its own key; with neither, nowhere.
 * @returns The route, or null when this deployment cannot search.
 */
export function searchRoute(): SearchRoute | null {
  if (env.ORIME_SEARCH_ENABLED) {
    const { config, deploymentKeys } = provider();
    const gateway = exclusiveOn(config, deploymentKeys);
    const key = gateway === undefined ? undefined : deploymentKeys.keyOf(gateway);
    if (gateway !== undefined && key) {
      return { base: `${config.upstreams[gateway]!.base_url}/brave`, headers: { Authorization: `Bearer ${key}` }, provider: gateway, viaGateway: true };
    }
  }
  const braveKey = env.BRAVE_SEARCH_API_KEY;
  return braveKey ? { base: BRAVE, headers: { "X-Subscription-Token": braveKey }, provider: "brave", viaGateway: false } : null;
}

/**
 * What the gateway charged for a search, from its `X-Orime-Cost` header: a finite amount of dollars, not below zero.
 * @param res - The gateway's answer.
 * @returns The charge, or undefined when the header is missing or unreadable.
 */
function gatewayCharge(res: Response): number | undefined {
  const raw = res.headers.get("x-orime-cost");
  const usd = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(usd) && usd >= 0 ? usd : undefined;
}

/** What one call to Brave needs to know. */
export interface BraveRequest {
  /** The endpoint, with its query already on it. */
  url: URL;
  /** Where the search goes and the headers that carry its key. */
  route: SearchRoute;
  /** How the calling tool names what it does, for the sentences it may fail with. */
  voice: FailureVoice;
  /** What was searched for, as it should read in those sentences. */
  query: string;
  /** How long ONE LEG may take. */
  budgetMs: number;
  /** The turn's signal, when the tool was given one. */
  abortSignal?: AbortSignal;
  /**
   * Called once Brave has answered with a success status, which is the
   * request it bills: its rate-limiting guide says "Only successful requests
   * (non-error responses) are counted against your quota and billed". Called
   * before the body is read, so a body that then fails to arrive or parse is
   * still recorded. Through the gateway it is handed the gateway's charge
   * (`X-Orime-Cost`), undefined when that cannot be read.
   */
  onBilled: (costUsd?: number) => void;
}

/**
 * Ask Brave, and hand back whatever JSON it answered with.
 *
 * Reading and parsing are guarded apart because they are two different facts
 * about the same answer. A read that threw means this side never saw what the
 * service meant to send, so asking again may well get it; a body that arrived
 * whole and is not JSON is the service answering something else, and a second
 * delivery returns the same bytes.
 *
 * What the answer means is the caller's business -- this gets as far as
 * "the service replied, and it replied with JSON".
 * @param request - Where to ask and how to talk about it.
 * @returns The parsed body.
 * @throws {Error} Carrying tool failure detail, or the user's stop.
 */
export async function braveJson(request: BraveRequest): Promise<unknown> {
  const { url, route, voice, query, budgetMs, abortSignal, onBilled } = request;

  // Through the shared transport, which owns the retrying. Either search is a
  // read: its only effect is the response, so a delivery that produced none
  // produced no effect to repeat -- which is what `replaySafe` states.
  //
  // The budget goes in as `timeoutMs` rather than as a signal on the init: the
  // transport replaces the caller's signal, so one left there would be a no-op
  // and the call would silently get the transport's default instead. That
  // figure bounds ONE DELIVERY -- the transport may deliver this request more
  // than once and gives each of them the full budget.
  //
  // `redirect: "manual"` is not a detail of either endpoint. The Fetch
  // specification strips only Authorization, Cookie and Proxy-Authorization
  // across origins, so a custom header travels: following a 301 would carry
  // the subscription token to whatever host the redirect names. We never
  // intend to leave this host, so a 3xx is a refusal.
  const res = await httpRequest(
    url.toString(),
    {
      headers: {
        Accept: "application/json",
        ...route.headers,
      },
      redirect: "manual",
    },
    {
      replaySafe: true,
      timeoutMs: budgetMs,
      ...(abortSignal ? { signal: abortSignal } : {}),
    },
  );

  if (!res.ok) {
    // A body nobody reads keeps its connection out of the pool: the transport
    // measured reuse collapsing past undici's buffering threshold, and says a
    // caller discarding one should cancel it. A run of refusals -- a revoked
    // key, a rate limit -- is a run of these.
    //
    // Discarding the promise is safe only while nothing awaits between the
    // transport handing this response back and this line: cancelling a body
    // that has already errored rejects, and server and worker treat an
    // unhandled rejection as fatal: Node's default, or Sentry's strict mode
    // when monitoring is on (which ignores ones named `AbortError` or
    // `AI_NoOutputGeneratedError`). Measured
    // against a real server, a socket broken 0 to 50ms after the headers is
    // always still healthy here, and an await of 30ms is what makes it reject.
    void res.body?.cancel();
    throw failedWith(refusalReason(voice, query, res.status));
  }
  onBilled(route.viaGateway ? gatewayCharge(res) : undefined);

  let text: string;
  try {
    text = await readWithin(res, budgetMs, abortSignal);
  } catch (err: unknown) {
    // Asked here rather than left to the caller's guard, which never sees
    // this: that guard passes anything carrying failure detail straight
    // through, past the question of whether the user stopped.
    if (isStop(err, abortSignal)) throw stoppedByUser();
    throw failedWith(readFailedReason(voice, query, reasonOf(err)));
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw failedWith(notOurPayloadReason(voice, query));
  }
}
