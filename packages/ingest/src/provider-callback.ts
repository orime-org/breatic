// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The provider callback entry (#1532 design 4.8): `POST
 * /provider-callback/{token}`, the one route without our secret.
 *
 * An ai_ instance hands its upstream a callback address carrying a token that
 * names the instance. A good callback only wakes the instance (`sendEvent`
 * with no body): the instance reads the result from the upstream itself, once,
 * so a forged body is never believed and a repeated callback changes nothing.
 * A token that does not verify is refused and written down.
 */

import { decodeBase64Utf8, encodeBase64Utf8, readSignedPayload, signPayload } from "@breatic/shared";
import { noteFailure } from "@ingest/error-monitoring.js";
import { notFound } from "@ingest/workflows/steps.js";

/** `/provider-callback/{token}`. */
export const PROVIDER_CALLBACK_PATH = /^\/provider-callback\/([^/]+)$/;

/** What a callback token signs. */
export interface ProviderCallbackClaims {
  instanceId: string;
  /** Epoch ms after which the token is refused. */
  exp: number;
}

/** The kind field that keeps this token apart from tickets, session and preview tokens. */
const KIND = "provider_callback";

/**
 * Base64url of a string, so the token sits in a URL path as it is.
 * @param value - The text.
 * @returns Its base64url form.
 */
function toBase64Url(value: string): string {
  return encodeBase64Utf8(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Reverse {@link toBase64Url}.
 * @param value - The base64url text.
 * @returns The text, or null when it is not base64url.
 */
function fromBase64Url(value: string): string | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    return decodeBase64Utf8(padded);
  } catch {
    return null;
  }
}

/**
 * Sign the token an instance's callback address carries.
 * @param claims - The instance and the expiry.
 * @param secret - The shared secret.
 * @returns The token.
 */
export async function signProviderCallbackToken(claims: ProviderCallbackClaims, secret: string): Promise<string> {
  return toBase64Url(await signPayload({ kind: KIND, instanceId: claims.instanceId, exp: claims.exp }, secret));
}

/**
 * Read a callback token, or null when it is forged, expired or not one.
 * @param token - The token from the path.
 * @param secret - The shared secret.
 * @param now - The current time, in epoch ms.
 * @returns The instance it names, or null.
 */
async function verifyProviderCallbackToken(token: string, secret: string, now: number): Promise<string | null> {
  const signed = fromBase64Url(token);
  if (signed === null) return null;
  const read = await readSignedPayload<Record<string, unknown>>(signed, secret);
  if (!read.ok) return null;
  const { kind, instanceId, exp } = read.payload;
  if (kind !== KIND || typeof instanceId !== "string" || !instanceId.startsWith("ai_")) return null;
  if (typeof exp !== "number" || exp <= now) return null;
  return instanceId;
}

/** Host names that never reach us from the public internet. */
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?$)|\.local$/;

/**
 * The callback address for an instance, or null when this Worker's origin is
 * not public HTTPS: an upstream cannot reach it (SandBase refuses a non-public
 * HTTPS address), so the submit carries no callback and the instance checks
 * by itself.
 * @param origin - The Worker's public origin.
 * @param token - The callback token.
 * @returns The address, or null.
 */
export function providerCallbackUrl(origin: string, token: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || PRIVATE_HOST.test(url.hostname)) return null;
  return `${url.origin}/provider-callback/${token}`;
}

/** The ai_ Workflow as the callback route uses it. */
interface CallbackTarget {
  get(id: string): Promise<{
    sendEvent(event: { type: string }): Promise<void>;
    status(): Promise<{ status: string }>;
  }>;
}

/** The statuses in which an instance has ended. */
const ENDED = new Set(["complete", "errored", "terminated"]);

/**
 * `POST /provider-callback/{token}`.
 * @param env - The bindings.
 * @param env.AIGC_WORKFLOW - The ai_ Workflow.
 * @param env.INGEST_SHARED_SECRET - The shared secret.
 * @param token - The token as it appears in the path.
 * @returns 200 once the instance is told (or has ended), 401 for a token that
 *   does not verify, 503 when telling a live instance failed so the upstream
 *   sends again.
 */
export async function receiveProviderCallback(
  env: { AIGC_WORKFLOW: unknown; INGEST_SHARED_SECRET: string },
  token: string,
): Promise<Response> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    decoded = "";
  }
  const instanceId = await verifyProviderCallbackToken(decoded, env.INGEST_SHARED_SECRET, Date.now());
  if (instanceId === null) {
    noteFailure("ingest_provider_callback_refused", { token: token.slice(0, 16) }, undefined, { userInput: true });
    return new Response("Unauthorized", { status: 401 });
  }
  const workflow = env.AIGC_WORKFLOW as CallbackTarget;
  let instance: Awaited<ReturnType<CallbackTarget["get"]>>;
  try {
    instance = await workflow.get(instanceId);
  } catch (err) {
    if (notFound(err)) {
      // An instance past its retention or never created: nobody is waiting.
      noteFailure("ingest_provider_callback_no_instance", { instanceId }, err, { userInput: true });
      return Response.json({ ok: true });
    }
    // Workflows could not answer: the provider sends the callback again.
    noteFailure("ingest_provider_callback_failed", { instanceId }, err);
    return new Response("Try again", { status: 503 });
  }
  try {
    await instance.sendEvent({ type: "callback" });
  } catch (err) {
    const ended = await instance.status().then(({ status }) => ENDED.has(status), () => false);
    if (ended) {
      noteFailure("ingest_provider_callback_after_end", { instanceId }, err, { userInput: true });
      return Response.json({ ok: true });
    }
    noteFailure("ingest_provider_callback_failed", { instanceId }, err);
    return new Response("Try again", { status: 503 });
  }
  return Response.json({ ok: true });
}
