// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Authentication middleware.
 *
 * Reads the session token from the httpOnly session cookie
 * (`sessionCookieName()` — deployment-scoped, see `@core/infra/session-store`),
 * resolves it via the session store, and sets the user entity on the
 * Hono context.
 *
 * Bearer/Authorization-header auth has been removed (2026-05-26) —
 * the cookie is the single canonical channel so XSS payloads cannot
 * exfiltrate the session token from the page.
 */

import type { Context, MiddlewareHandler } from "hono";
import * as Sentry from "@sentry/node";
import { authService } from "@server/modules";
import { AccountAccessError, getRedis, logger, readSessionIdentity, registerAccountConsumer, type AccountConsumer, type AccountIdentity, type AccountStopCause, UnavailableError } from "@breatic/core";
import { t, type MembershipTier } from "@breatic/shared";
import { readSessionCookie } from "@server/middleware/session-cookie.js";

/** Hono context variables set by auth middleware. */
export interface AuthVariables {
  accountIdentity: AccountIdentity;
  /** Set by run-once: whether a repeat of this press finds its record. */
  answerStored?: boolean;
  user: {
    id: string;
    email: string;
    /**
     * Which membership tier the account is on.
     *
     * Carried here because the entity this middleware resolves already has
     * it — the account row was read to authenticate the request, so naming
     * the tier costs nothing further. `/auth/me` hands it to the client,
     * where the avatar menu shows it in every studio's top bar.
     */
    membershipTier: MembershipTier;
    /**
     * The account's language. `/auth/me` hands it to the client, which
     * switches the interface to it when a page loads with a session.
     */
    locale: string;
  };
}

// Only this fixed public acknowledgement can outlive the session it ended.
// Match its exact body: Hono may reconstruct Response objects while merging
// middleware headers, but replacing that body must remove the exception.
const sessionEndReceipts = new WeakMap<Context<{ Variables: AuthVariables }>, ReadableStream<Uint8Array>>();

/**
 * Acknowledge a successfully ended session without returning protected data.
 * @param c - The authenticated context after the route revoked its session.
 * @returns The fixed public logout receipt.
 */
export function sessionEndedResponse(c: Context<{ Variables: AuthVariables }>): Response {
  const response = c.json({ message: t("server.auth.logout_success") });
  sessionEndReceipts.set(c, response.body!);
  return response;
}

/**
 * Render the account kernel's public refusal in the request's language.
 * @param c - The authenticated request context.
 * @param reason - The stable public refusal.
 * @returns The translated authentication refusal.
 */
function refused(c: Context<{ Variables: AuthVariables }>, reason: AccountAccessError["code"]): Response {
  logger.warn({ reason, path: c.req.path }, "auth_rejected");
  return c.json({ error: { code: 401, reason, message: t(reason === "account_frozen" ? "server.auth.account_frozen" : "server.auth.session_ended") } }, 401);
}

/** Ordinary authenticated requests still being answered, each resolved once its body has been sent. */
const openRequests = new Set<Promise<void>>();

/**
 * Wait at shutdown for the requests in progress, so each gets its own answer
 * before the account consumers and the pools it uses are closed. An event
 * stream is not one of them: its own consumer ends it.
 * @param limitMs - The longest to wait; what is still open then fails once the account consumers stop: a body being sent is broken off, a later answer is a 503.
 * @returns Once every open request has been answered or the limit passed.
 */
export async function settleOpenRequests(limitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, limitMs); });
  await Promise.race([Promise.all(openRequests), limit]);
  clearTimeout(timer);
}

/**
 * Keep an ordinary HTTP body inside its admitted identity's output lifetime.
 * @param response - The handler's protected response.
 * @param consumer - Its leased synchronous output guard.
 * @param onError - The application's IO diagnostic boundary.
 * @returns The guarded body and an immediate stop invoked by account control.
 */
function protectBody(response: Response, consumer: AccountConsumer, onError: (error: unknown) => void): { response: Response; stop: () => Promise<void> } {
  const reader = response.body!.getReader();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let ended = false;

  /**
   * Close output first, then release only after its upstream read has ended.
   * @throws {Error} When the completed consumer cannot be released.
   */
  async function stop(): Promise<void> {
    if (ended) return;
    ended = true;
    controller.error(new Error("Response stopped with its account consumer"));
    try { await reader.cancel(); }
    catch (error) { onError(error); }
    finally { await consumer.release(); }
  }

  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    async pull(value) {
      if (ended) return;
      if (!consumer.isActive()) { await stop(); return; }
      try {
        const next = await reader.read();
        if (ended) return;
        if (!consumer.isActive()) { await stop(); return; }
        if (next.done) { ended = true; value.close(); await consumer.release(); }
        else value.enqueue(next.value);
      } catch (error) {
        if (!ended) { ended = true; value.error(error); onError(error); }
        await consumer.release();
      }
    },
    async cancel(reason) {
      if (ended) return;
      ended = true;
      try { await reader.cancel(reason); }
      finally { await consumer.release(); }
    },
  });
  return { response: new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }), stop };
}

/**
 * Require authentication — returns 401 if the session cookie is
 * missing or invalid.
 * @param c - The Hono request context; the resolved user (id, email, membershipTier, locale) is set on it.
 * @param next - The downstream handler, invoked only when authentication succeeds.
 * @returns A 401 JSON response when the session cookie is missing or expired; otherwise nothing (control passes to `next`).
 * @throws {UnavailableError} When this service, not the session, stopped the request.
 */
export const requireAuth: MiddlewareHandler<{
  Variables: AuthVariables;
}> = async (c, next) => {
  const token = readSessionCookie(c);
  if (!token) {
    logger.warn({ reason: "no_token", path: c.req.path }, "auth_rejected");
    return c.json({ error: { code: 401, message: t("server.auth.not_authenticated") } }, 401);
  }

  let refusal: AccountAccessError["code"] = "session_ended";
  const identity = await readSessionIdentity(getRedis(), token, (reason) => { refusal = reason; });
  if (identity === null) {
    return refused(c, refusal);
  }
  const user = await authService.getUserByToken(token);
  if (!user || user.id !== identity.userId) return refused(c, "session_ended");

  const stopped: { cause: AccountStopCause | null } = { cause: null };
  let stopBody: (() => Promise<void>) | null = null;
  let registered: AccountConsumer;
  try {
    registered = await registerAccountConsumer({ ...identity, kind: "http", stop: async (cause) => { stopped.cause = cause; await stopBody?.(); }, onError: (error) => logger.error({ err: error, userId: identity.userId, path: c.req.path }, "account_consumer_failed") });
  } catch (error) {
    if (error instanceof AccountAccessError) return refused(c, error.code);
    throw error;
  }

  let answered!: () => void;
  const open = new Promise<void>((resolve) => { answered = resolve; });
  openRequests.add(open);
  const consumer: AccountConsumer = {
    isActive: () => registered.isActive(),
    release: async () => {
      openRequests.delete(open);
      answered();
      await registered.release();
    },
  };

  c.set("accountIdentity", identity);
  c.set("user", {
    id: user.id,
    email: user.email,
    membershipTier: user.membershipTier,
    locale: user.locale,
  });
  // Errors raised while serving this request carry the account id, and
  // nothing else about the person (the Sentry request isolation scopes it).
  Sentry.setUser({ id: user.id });
  let bodyOwned = false;
  try {
    await next();
    if (sessionEndReceipts.get(c) === c.res.body && c.res.status === 200) return;
    // An SSE route registers its own account consumer and stops its own work on freeze.
    if (c.res.headers.get("Content-Type")?.startsWith("text/event-stream")) return;
    const current = await readSessionIdentity(getRedis(), token, (reason) => { refusal = reason; });
    if (current === null || current.userId !== identity.userId || current.accessVersion !== identity.accessVersion || stopped.cause === "access_ended") {
      await c.res.body?.cancel();
      c.res = refused(c, refusal);
      return;
    }
    if (!consumer.isActive()) {
      await c.res.body?.cancel();
      logger.warn({ path: c.req.path }, "request_interrupted");
      throw new UnavailableError(t("server.error.unavailable"), "interrupted");
    }
    if (c.res.body !== null) {
      const protectedBody = protectBody(c.res, consumer, (error) => logger.error({ err: error, userId: identity.userId, path: c.req.path }, "account_response_failed"));
      stopBody = protectedBody.stop;
      c.res = protectedBody.response;
      bodyOwned = true;
    }
  } catch (error) {
    // The error answer keeps the headers already set, and this one tells the page its press has its final answer. The page
    // asks again without it, which finds the stored answer; with none stored the route would run twice, so it stays.
    if (c.get("answerStored") !== false) c.res.headers.delete("Idempotency-Status");
    throw error;
  } finally {
    if (!bodyOwned) await consumer.release();
  }
};
