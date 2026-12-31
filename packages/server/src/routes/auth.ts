// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Auth routes - registration, login, and logout.
 *
 * All endpoints validate request bodies with Zod schemas and
 * delegate business logic to the auth service.
 */

import { Hono } from "hono";
import type { Context } from "hono";
import {
  cookieDomainHost,
  currentConsent,
  env,
  frontendOrigin,
  frontendOriginFor,
  isTrustedFrontendOrigin,
  logger,
  NotFoundError,
  runWithConsent,
  runWithLocale,
  trackServerEvent,
  UnauthorizedError,
  validate,
} from "@breatic/core";
import { setCookie, getCookie, deleteCookie } from "hono/cookie";
import { getLegalConfig } from "@server/config/legal.js";
import { SUPPORTED } from "@server/middleware/i18n.js";

import {
  registerSchema,
  signupVerifySchema,
  loginSchema,
  googleBeginSchema,
  setupStudioSchema,
  desktopHandoffSchema,
  desktopExchangeSchema,
} from "@server/routes/schemas.js";
import { z } from "zod";
import { requireAuth, sessionEndedResponse } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { authService, desktopHandoffService, googleLoginService, invitationService, signupCodeService, studioService } from "@server/modules";
import { randomUUID } from "node:crypto";
import { emailSchema, getActiveLocale, parseAttribution, t } from "@breatic/shared";
import type { PersonalStudioRef, SignupReferralSource, UserEntity } from "@breatic/shared";
import { rateLimitFor, rateLimitForAll } from "@server/middleware/rate-limit.js";
import {
  setSessionCookie,
  clearSessionCookie,
  readSessionCookie,
  setSignupTicketCookie,
  readSignupTicketCookie,
  clearSignupTicketCookie,
  googleBindCookieName,
} from "@server/middleware/session-cookie.js";
import { logMailResult } from "@server/utils/log-mail.js";
import { runAfterReply } from "@server/utils/after-reply.js";

const auth = new Hono<{ Variables: AuthVariables }>();

auth.get("/terms-version", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ data: { termsVersion: getLegalConfig().terms_version } });
});

/** Public registration invitation preview query. */
const invitationPreviewSchema = z.object({ token: z.string().min(1).max(64) });

auth.get("/invitation", rateLimitFor("invite-preview"), validate("query", invitationPreviewSchema), async (c) => {
  const { token } = c.req.valid("query");
  const data = await invitationService.getInvitationPreview(token);
  return c.json({ data });
});

/**
 * Project a studio row onto the wire shape every `/auth/*` response uses
 * for `personalStudio`.
 *
 * There is exactly one of these because there are four exits that carry it
 * (register, login, google, me) plus setup-studio, and they used to disagree:
 * register and login omitted the key entirely, me and setup-studio each
 * hand-built `{ name, slug }` and dropped the avatar. A client that logged in
 * therefore derived its display name from the email local part while a client
 * that refreshed got the studio name — the same account under two names
 * (#1882).
 *
 * The avatar belongs to the studio, not to the user (#1808's pointer model),
 * so it rides inside this ref and never beside it.
 * @param studio - The caller's personal studio, or null before onboarding picks a slug.
 * @returns The wire ref, or null to signal the onboarding gate.
 */
function toPersonalStudioRef(
  studio: { name: string; slug: string; avatarUrl?: string | null } | null,
): PersonalStudioRef | null {
  if (!studio) return null;
  return {
    name: studio.name,
    slug: studio.slug,
    avatarUrl: studio.avatarUrl ?? null,
  };
}

/**
 * Hand the browser the session a sign-in just opened, ending the one it
 * arrived with first.
 *
 * Every page of this browser, on every site that shares the cookie, was opened
 * under the session the cookie names. Ending it makes collab close those
 * pages' connections, so each finds out the account changed even where no
 * message from this page reaches it (inner#2399). A session that is already
 * gone ends without a word.
 * @param c - Hono context the cookie is read from and set on.
 * @param token - The new session's token.
 * @param userId - Who signed in, for the log line when collab could not be told.
 * @returns Once the previous session is ended and the cookie is set.
 * @throws {Error} When Redis cannot delete the previous session.
 */
async function startSession(c: Context, token: string, userId: string): Promise<void> {
  const previous = readSessionCookie(c);
  if (previous && previous !== token) {
    const { signalFailure } = await authService.logout(previous);
    logRevocationSignalFailure(signalFailure, userId);
  }
  setSessionCookie(c, token);
}

/**
 * The last steps every sign-in shares: the session cookie, the audit line,
 * the login count and the user as the page shows it.
 * @param c - Hono context the cookie is set on.
 * @param signedIn - The user and the session token.
 * @param signedIn.user - The signed-in user.
 * @param signedIn.token - The new session's token.
 * @param method - How the user signed in, in the log and the event.
 * @param countLogin - False for a sign-in that is a sign-up, already counted as one.
 * @returns The user with the tier in force and the personal studio.
 */
async function finishSignIn(
  c: Context,
  signedIn: { user: UserEntity; token: string },
  method: "email" | "desktop_handoff",
  countLogin = true,
): Promise<UserEntity & { personalStudio: PersonalStudioRef | null }> {
  const { user, token } = signedIn;
  await startSession(c, token, user.id);
  const [shown, studio] = await Promise.all([
    authService.withTierInForce(user),
    studioService.getPersonalStudio(user.id),
  ]);
  // Audit log moved from auth.service.ts (17B mandate).
  logger.info({ userId: user.id, method }, "user_logged_in");
  if (countLogin) {
    trackServerEvent("login_completed", {
      userId: user.id,
      insertId: `login:${randomUUID()}`,
      properties: { method },
    });
  }
  return { ...shown, personalStudio: toPersonalStudioRef(studio) };
}

/**
 * `GET /auth/options` - what the sign-up and recovery pages need to know
 * about this deployment: whether an email sign-up proves the address with a
 * code (and so whether recovery goes by email or by recovery code).
 * Also whether the referral code field exists: only where the deployment
 * sells (`SELLING`, inner#1868 §2), whether Google sign-in is offered
 * (client id and secret both set, inner#2157), and the desktop build this
 * deployment hands browser sign-ins back to: the confirmation page names it
 * and returns the code on its scheme, never on one the address asks for
 * (inner#2041). Also where that app is downloaded, null while it cannot be:
 * a browser greys local Agents out by it (inner#2163).
 * @returns `200` with `{ emailVerification, referralEnabled, googleSignIn, desktopAppScheme, desktopAppName, desktopDownloadUrl }`
 */
auth.get("/options", (c) => {
  return c.json({
    data: {
      emailVerification: signupCodeService.emailVerificationEnabled(),
      referralEnabled: env.SELLING,
      googleSignIn: googleLoginService.googleSignInAvailable(),
      desktopAppScheme: env.DESKTOP_APP_SCHEME,
      desktopAppName: env.DESKTOP_APP_NAME,
      desktopDownloadUrl: env.DESKTOP_DOWNLOAD_URL,
    },
  });
});

/**
 * The referral code a sign-up request carries; blank means none.
 * @param body - The request body's referral fields.
 * @param body.referralCode - What the code field held.
 * @param body.referralSource - Whether it came from a share link.
 * @returns The code to bind, or undefined.
 */
function signupReferral(body: {
  referralCode?: string;
  referralSource?: SignupReferralSource;
}): authService.SignupReferral | undefined {
  const code = body.referralCode?.trim();
  return code ? { code, source: body.referralSource ?? "signup_typed" } : undefined;
}

/**
 * Answers a sign-up refused for its referral code, as an error on that field.
 * @param c - Hono context.
 * @returns `422` naming the field and the reason.
 */
function refuseSignupReferral(c: Context): Response {
  return c.json(
    { error: { code: 422, message: t("server.referral.invalid_code"), reason: "invalid_code", field: "referralCode" } },
    422,
  );
}

/**
 * `POST /auth/register` - step 1 of an email sign-up.
 *
 * With an email backend enabled (#287) nothing is created yet: a six-digit
 * code is mailed to the address and the pending sign-up is held under a
 * ticket in an httpOnly cookie until `POST /auth/register/verify` matches
 * the code. With email disabled the account is created at once and a
 * one-time recovery code is returned for the "save this now" screen — the
 * only way to reset the password without email.
 *
 * Either way the personal studio is the second step (`POST /auth/setup-studio`).
 * @param c - Hono context with validated `registerSchema` body
 * @returns `202` `{ status: "code_sent", expiresInSeconds, resendAfterSeconds }`
 *   + ticket cookie, or `201` `{ status: "created", user, recoveryCode }` + session cookie
 * @throws {AppError} `409` if email is already registered
 * @throws {TooManyRequestsError} `429` while the address waits for another code
 * @throws {AppError} `503` when the code mail was not sent
 */
auth.post("/register", rateLimitFor("register"), validate("json", registerSchema), async (c) => {
  const body = c.req.valid("json");
  const { email, password, attribution } = body;

  if (signupCodeService.emailVerificationEnabled()) {
    let sent: Awaited<ReturnType<typeof signupCodeService.startSignup>>;
    try {
      sent = await signupCodeService.startSignup({
        ticket: readSignupTicketCookie(c),
        email,
        password,
        locale: getActiveLocale(),
        referral: signupReferral(body),
      });
    } catch (err) {
      if (err instanceof authService.SignupReferralRefused) return refuseSignupReferral(c);
      throw err;
    }
    setSignupTicketCookie(c, sent.ticket, sent.expiresInSeconds);
    return c.json({
      data: {
        status: "code_sent",
        expiresInSeconds: sent.expiresInSeconds,
        resendAfterSeconds: sent.resendAfterSeconds,
      },
    }, 202);
  }

  let registered: Awaited<ReturnType<typeof authService.register>>;
  try {
    registered = await authService.register(
      email, password, attribution ?? null, signupReferral(body), c.req.header("origin"),
    );
  } catch (err) {
    if (err instanceof authService.SignupReferralRefused) return refuseSignupReferral(c);
    throw err;
  }
  const { user, recoveryCode } = registered;
  const { token } = await authService.loginEmail(email, password);
  await startSession(c, token, user.id);
  // Audit log moved here from auth.service.ts per
  // AGENTS.md#library-packages-do-not-log. The route handler is
  // the application boundary that owns request context.
  logger.info({ userId: user.id, email }, "user_registered");
  logger.info({ userId: user.id, method: "email" }, "user_logged_in");
  // `personalStudio` is unconditionally null here: step one creates the
  // account and nothing else, so there is no studio to look up yet. The KEY
  // still ships — an absent key reads as `undefined` on the client, which
  // slips past the `=== null` onboarding gate and silently degrades the
  // display name (#1882).
  return c.json({
    data: { status: "created", user: { ...user, personalStudio: null }, recoveryCode },
  }, 201);
});

/**
 * `POST /auth/register/resend` - mail a new code for this browser's pending
 * sign-up; the previous code stops working.
 * @param c - Hono context carrying the ticket cookie
 * @returns `202` `{ status: "code_sent", expiresInSeconds, resendAfterSeconds }`
 * @throws {NotFoundError} `404` when no email backend is enabled
 * @throws {AppError} `410` when the pending sign-up is gone
 * @throws {TooManyRequestsError} `429` while the address waits for another code
 * @throws {AppError} `503` when the code mail was not sent
 */
auth.post("/register/resend", rateLimitFor("register-resend"), async (c) => {
  if (!signupCodeService.emailVerificationEnabled()) {
    throw new NotFoundError(t("server.error.not_found"));
  }
  const sent = await signupCodeService.resendSignupCode(readSignupTicketCookie(c));
  setSignupTicketCookie(c, sent.ticket, sent.expiresInSeconds);
  return c.json({
    data: {
      status: "code_sent",
      expiresInSeconds: sent.expiresInSeconds,
      resendAfterSeconds: sent.resendAfterSeconds,
    },
  }, 202);
});

/**
 * `POST /auth/register/verify` - finish an email sign-up: a matching code
 * writes the account (address verified) and signs it in.
 * @param c - Hono context with validated `signupVerifySchema` body and the ticket cookie
 * @returns `201` `{ user, referral? }` + session cookie; the ticket cookie is
 *   cleared. `referral` says what became of the code the sign-up carried:
 *   `applied`, `pending` (kept for the billing service to decide) or `not_applied`.
 * @throws {NotFoundError} `404` when no email backend is enabled
 * @throws {AppError} `400` wrong code · `410` sign-up gone · `422` code used up · `409` address taken
 */
auth.post(
  "/register/verify",
  rateLimitFor("register-verify"),
  validate("json", signupVerifySchema),
  async (c) => {
    if (!signupCodeService.emailVerificationEnabled()) {
      throw new NotFoundError(t("server.error.not_found"));
    }
    const { code, attribution } = c.req.valid("json");
    const { user, referral } = await signupCodeService.verifySignupCode(
      readSignupTicketCookie(c),
      code,
      attribution ?? null,
      c.req.header("origin"),
    );
    clearSignupTicketCookie(c);
    if (user.emailVerified) await invitationService.claimEmailInvitations(user);
    await startSession(c, await authService.createSession(user.id), user.id);
    logger.info({ userId: user.id, email: user.email }, "user_registered");
    logger.info({ userId: user.id, method: "email" }, "user_logged_in");
    // Same shape as the created branch of `/register`: the personal studio
    // is the next step, and the key must be present for the onboarding gate.
    return c.json({ data: { user: { ...user, personalStudio: null }, ...(referral ? { referral } : {}) } }, 201);
  },
);

/**
 * `POST /auth/setup-studio` - create the user's personal studio (step 2).
 *
 * The authenticated-but-studio-less user picks their slug. The slug
 * format is validated by `setupStudioSchema` (lowercase handle, 6–39
 * chars); the service re-checks uniqueness against `studios.slug` and
 * creates `studios` (slug = name = chosen slug, type='personal') + the
 * creator's admin `studio_members` row atomically. A concurrent
 * duplicate slug that loses the pre-check race is caught by the
 * `studios_slug_idx` unique index → `ConflictError` → 409 (never 500).
 * @param c - Hono context with validated `setupStudioSchema` body + authed user
 * @returns `201` with `{ personalStudio: { name, slug } }`
 * @throws {AppError} `409` if the slug is already taken (or the user
 *   already has a personal studio)
 */
auth.post("/setup-studio", requireAuth, validate("json", setupStudioSchema), async (c) => {
  const user = c.get("user");
  const { slug } = c.req.valid("json");
  const studio = await studioService.createPersonalStudio(user.id, slug);
  logger.info({ userId: user.id, studioId: studio.id, slug }, "personal_studio_created");
  return c.json({ data: { personalStudio: toPersonalStudioRef(studio) } }, 201);
});

/**
 * `POST /auth/login` - authenticate with email and password.
 *
 * Session is delivered as an httpOnly cookie (see `/register` for
 * rationale); the body returns the user plus their `personalStudio`, which
 * is where their display name and avatar live. Before #1882 this response
 * omitted the studio, so the tab that had just logged in fell back to the
 * email local part for its display name while every other tab (populated by
 * `/auth/me`) showed the studio name.
 * @param c - Hono context with validated `loginSchema` body
 * @returns `200` with `{ user: { ...user, personalStudio } }` + Set-Cookie
 * @throws {AppError} `401` if credentials are invalid
 */
auth.post(
  "/login",
  validate("json", loginSchema),
  rateLimitForAll([{ action: "login-ip" }, { action: "login", keyBy: "ip+email" }]),
  async (c) => {
    const { email, password } = c.req.valid("json");
    const user = await finishSignIn(c, await authService.loginEmail(email, password), "email");
    return c.json({ data: { user } });
  },
);

/**
 * Where the browser goes back to after a Google sign-in: the page it started
 * on, with what happened in the query (inner#2157 design 7.9).
 * @param origin - The site the sign-in started on.
 * @param page - Its page.
 * @param params - The query to carry.
 * @returns The absolute URL.
 */
function backToPage(origin: string, page: googleLoginService.GooglePage, params: Record<string, string | undefined>): string {
  const url = new URL(`${origin}/${page}`);
  for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value);
  return url.toString();
}

/** The form a begin posted, validated. */
type BeginForm = z.infer<typeof googleBeginSchema>;

/**
 * Where a refused begin sends the browser back to.
 * @param c - Hono context with the validated form; the Origin is already trusted.
 * @param reason - Why the begin was refused.
 * @returns A 303 to the starting page.
 */
function refuseBegin(c: Context, reason: googleLoginService.GoogleFailure): Response {
  const form = (c.req.valid as (target: "form") => BeginForm)("form");
  return c.redirect(backToPage(c.req.header("origin")!, form.page, { googleError: reason, next: form.next }), 303);
}

/**
 * The bind cookie's scope: the site-wide domain when set, so both the starting
 * site and the official callback receive it; otherwise the starting host.
 * @returns The cookie options besides the value and lifetime.
 */
function bindCookieScope(): { path: "/"; domain?: string } {
  const domain = cookieDomainHost();
  return { path: "/", ...(domain ? { domain } : {}) };
}

/**
 * `POST /auth/google/begin` - start a full-page Google sign-in (inner#2157).
 *
 * The sign-in and sign-up pages post a form here; the answer is always a
 * 303: to Google, or back to the page with `googleError`. The Origin must be
 * a trusted site (403 otherwise): it names the influencer a new account is
 * recorded under and the page the browser returns to. The consent and the
 * page's language are stored with the sign-in, since the callback's host
 * sees neither.
 * @param c - Hono context with the validated begin form
 * @returns `303` to Google, or back to the page
 */
auth.post(
  "/google/begin",
  validate("form", googleBeginSchema),
  async (c, next) => {
    const origin = c.req.header("origin");
    if (!origin || !(await isTrustedFrontendOrigin(origin))) {
      logger.warn({ origin }, "google_begin_untrusted_origin");
      return c.json({ error: { code: 403, message: t("server.error.forbidden") } }, 403);
    }
    await next();
  },
  rateLimitFor("google", "ip", {
    onLimited: (c) => refuseBegin(c, "rate_limited"),
    failClosed: (c) => refuseBegin(c, "unavailable"),
  }),
  async (c) => {
    const form = c.req.valid("form");
    if (!googleLoginService.googleSignInAvailable()) {
      logger.warn("google_oauth_unconfigured");
      return refuseBegin(c, "unavailable");
    }
    const origin = c.req.header("origin")!;
    const locale = (SUPPORTED as ReadonlyArray<string>).includes(form.locale ?? "") ? form.locale! : getActiveLocale();
    const begun = await googleLoginService.beginGoogleLogin({
      origin,
      page: form.page,
      next: form.next,
      locale,
      consent: currentConsent(),
      attribution: form.attribution,
      referral: signupReferral(form),
    });
    setCookie(c, googleBindCookieName(), begun.bind, {
      ...bindCookieScope(),
      httpOnly: true,
      secure: env.ENV !== "dev",
      sameSite: "Lax",
      maxAge: begun.ttlSeconds,
    });
    return c.redirect(begun.authUrl, 303);
  },
);

/**
 * `GET /auth/google/callback` - Google sends the browser back here.
 *
 * The state is taken once; the browser must carry the bind cookie begin
 * set, so a callback link from someone else's sign-in signs nobody in. On
 * success the session cookie is set (site-wide when `COOKIE_DOMAIN` is) and
 * the browser returns to the starting page with `google=created|signed_in`;
 * otherwise with `googleError`. Not rate limited: a missing state or bind
 * returns before Google is asked anything.
 * @param c - Hono context with Google's query
 * @returns `303` back to the page the sign-in started on
 */
auth.get("/google/callback", async (c) => {
  const query = c.req.query();
  const parsed = googleLoginService.parseState(query["state"]);
  if (parsed === null) return c.redirect(backToPage(frontendOrigin(), "login", { googleError: "expired" }), 303);
  const stored = await googleLoginService.takeGoogleLogin(parsed.random);
  if (stored === null) {
    const site = (await isTrustedFrontendOrigin(parsed.origin)) ? parsed : { origin: frontendOrigin(), page: "login" as const };
    return c.redirect(backToPage(site.origin, site.page, { googleError: "expired" }), 303);
  }
  /**
   * Send the browser back to the page the sign-in started on.
   * @param params - The query to carry.
   * @returns The 303.
   */
  const back = (params: Record<string, string | undefined>): Response =>
    c.redirect(backToPage(stored.origin, stored.page, params), 303);
  if (!googleLoginService.bindMatches(stored, getCookie(c, googleBindCookieName()))) {
    logger.warn({ origin: stored.origin }, "google_callback_bind_mismatch");
    return back({ googleError: "expired" });
  }
  deleteCookie(c, googleBindCookieName(), bindCookieScope());
  if (query["error"] !== undefined) return back({ googleError: "cancelled", next: stored.next });
  const code = query["code"];
  if (!code) return back({ googleError: "invalid_credential", next: stored.next });

  const identity = await googleLoginService.verifyGoogleCode(stored, code);
  if (!identity.ok) {
    logger.warn({ reason: identity.reason, err: identity.err instanceof Error ? identity.err.message : undefined }, "google_id_token_verification_failed");
    return back({ googleError: identity.reason, next: stored.next });
  }

  let signedIn: Awaited<ReturnType<typeof authService.resolveGoogleAccount>>;
  try {
    signedIn = await runWithLocale(stored.locale, () => runWithConsent(stored.consent, () => authService.resolveGoogleAccount(
      identity.sub,
      identity.email,
      identity.authoritativeEmail,
      parseAttribution(stored.attribution),
      stored.referral,
      stored.origin,
    )));
  } catch (err) {
    if (err instanceof authService.SignupReferralRefused) return back({ googleError: "referral_invalid", next: stored.next });
    if (err instanceof authService.GoogleLinkRequiresEmailLogin) return back({ googleError: "link_requires_email_login", next: stored.next });
    throw err;
  }
  const { user, created, referral } = signedIn;
  await startSession(c, await authService.createSession(user.id), user.id);
  logger.info({ userId: user.id, method: "google" }, "user_logged_in");
  // A first Google sign-in is a sign-up, already counted as `signup_completed`.
  // The consent is the starting site's: this host never sees its cookie.
  if (!created) {
    trackServerEvent("login_completed", {
      userId: user.id,
      insertId: `login:${randomUUID()}`,
      properties: { method: "google" },
    }, stored.consent);
  }
  return back({
    google: created ? "created" : "signed_in",
    ...(referral === "not_applied" ? { referral } : {}),
    next: stored.next,
  });
});

/**
 * `POST /auth/desktop-handoff` - hand a signed-in browser's account to the
 * desktop client (inner#2041). The browser page calls it only after the user
 * pressed Continue, so a program that opens the page cannot take the account
 * silently (RFC 8252 §8.6).
 * @param c - Hono context with the challenge in the body
 * @returns `200` with `{ data: { code } }`
 * @throws {AppError} `401` without a session; `429` past `desktop-handoff` in `config/rate-limits.yaml`
 */
auth.post(
  "/desktop-handoff",
  requireAuth,
  rateLimitForAll([{ action: "desktop-handoff", keyBy: "user" }]),
  validate("json", desktopHandoffSchema),
  async (c) => {
    const user = c.get("user");
    // requireAuth has read this cookie, so it is present.
    const session = readSessionCookie(c) ?? "";
    const code = await desktopHandoffService.issueDesktopHandoff(user.id, c.req.valid("json").challenge, session);
    logger.info({ userId: user.id }, "desktop_handoff_issued");
    return c.json({ data: { code } });
  },
);

/**
 * `POST /auth/desktop-exchange` - the desktop client trades a handoff code and
 * the verifier behind its challenge for a session of its own (inner#2041). The
 * session token leaves in the cookie; the user is shaped like the Google
 * sign-in answer.
 * @param c - Hono context with code and verifier in the body
 * @returns `200` with `{ data: { user: { ...user, personalStudio } } }`
 * @throws {AppError} `401` for an unknown, spent or expired code, a wrong verifier, a browser session that has since ended, or a deleted account
 */
auth.post("/desktop-exchange", rateLimitFor("desktop-exchange"), validate("json", desktopExchangeSchema), async (c) => {
  const { code, verifier } = c.req.valid("json");
  const outcome = await desktopHandoffService.redeemDesktopHandoff(code, verifier);
  if (!outcome.ok) {
    logger.warn({ reason: outcome.reason }, "desktop_exchange_refused");
    throw new UnauthorizedError(t("server.auth.desktop_exchange_invalid"));
  }
  const user = await finishSignIn(c, outcome, "desktop_handoff");
  return c.json({ data: { user } });
});

/**
 * `GET /auth/me` - get the current authenticated user + onboarding state.
 *
 * `personalStudio` is the onboarding-gate data source: `null` means the
 * user registered (step 1) but has not yet picked a slug (step 2), so the
 * frontend gate routes them to the slug-setup page. Once set it carries
 * the studio `name` (the user's display name), `slug` (their URL handle),
 * and `avatarUrl` (their avatar). The service already loads the whole studio
 * row; this route used to drop the avatar while assembling the response,
 * which left the client's avatar unset on every cold load (#1882).
 * @param c - Hono context with authenticated user
 * @returns `200` with `{ data: { ...user, personalStudio: PersonalStudioRef | null } }`
 */
auth.get("/me", requireAuth, async (c) => {
  const user = c.get("user");
  const [shown, studio] = await Promise.all([
    authService.withTierInForce(user),
    studioService.getPersonalStudio(user.id),
  ]);
  return c.json({ data: { ...shown, personalStudio: toPersonalStudioRef(studio) } });
});

/**
 * `POST /auth/logout` - invalidate the current session.
 *
 * Requires a session cookie; ends that session and clears the cookie.
 * @param c - Hono context with authenticated user
 * @returns `200` with `{ message: "Logged out" }`
 */
auth.post("/logout", requireAuth, async (c) => {
  const token = readSessionCookie(c);
  if (token) {
    const { signalFailure } = await authService.logout(token);
    logRevocationSignalFailure(signalFailure, c.get("user").id);
  }
  clearSessionCookie(c);
  return sessionEndedResponse(c);
});

/**
 * `POST /auth/logout-others` — end every session of the caller except this
 * one (inner#1548). Collab closes the documents the ended sessions opened.
 * Calling it again only ends what was opened since, so a repeated press is
 * harmless.
 * @returns `200` with `{ message }`; `401` without a session; `429` past
 *   `logout-others-ip` or `logout-others` in `config/rate-limits.yaml`
 */
auth.post(
  "/logout-others",
  requireAuth,
  rateLimitForAll([{ action: "logout-others-ip" }, { action: "logout-others", keyBy: "user" }]),
  async (c) => {
    const user = c.get("user");
    const token = readSessionCookie(c);
    if (!token) throw new UnauthorizedError(t("server.auth.not_authenticated"));
    const { signalFailure } = await authService.logoutOthers(user.id, token);
    logRevocationSignalFailure(signalFailure, user.id);
    logger.info({ userId: user.id }, "logged_out_other_sessions");
    return c.json({ message: t("server.auth.logout_others_success") });
  },
);

/**
 * Log that ended sessions were not announced to collab. The sessions are gone
 * either way; collab's periodic recheck closes their connections later.
 * @param signalFailure - The publish error, when there was one.
 * @param userId - Whose sessions ended.
 */
function logRevocationSignalFailure(signalFailure: unknown, userId: string): void {
  if (signalFailure !== undefined) {
    logger.error({ err: signalFailure, userId }, "session_revocation_signal_failed");
  }
}

// ── Password Reset ───────────────────────────────────────────────

const forgotPasswordSchema = z.object({
  email: emailSchema,
});

auth.post(
  "/forgot-password",
  validate("json", forgotPasswordSchema),
  rateLimitForAll([{ action: "forgot-ip" }, { action: "forgot", keyBy: "ip+email" }]),
  async (c) => {
    const { email } = c.req.valid("json");
    const resetBaseUrl = `${await frontendOriginFor(c.req.header("Origin"))}/reset-password`;

    // Everything that depends on the account — the lookup, the token, the
    // send — runs after the reply, so a registered and an unregistered
    // address get the same answer at the same speed (OWASP Forgot Password
    // Cheat Sheet). A failure there is logged, never shown.
    runAfterReply({ task: "password_reset", email }, async () => {
      const result = await authService.forgotPassword(email, resetBaseUrl);
      if (result.status === "unknown_email") {
        logger.info({ email }, "password_reset_unknown_email");
      } else {
        logger.info(
          { userId: result.userId, email, mailStatus: result.mailResult.status },
          "password_reset_email_sent",
        );
        logMailResult(result.mailResult, { userId: result.userId, subject: "password_reset" });
      }
    });

    return c.json({ message: t("server.auth.reset_link_sent") });
  },
);

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8),
});

auth.post(
  "/reset-password",
  rateLimitFor("reset"),
  validate("json", resetPasswordSchema),
  async (c) => {
    const { token, password } = c.req.valid("json");
    const { userId, signalFailure } = await authService.resetPassword(token, password);
    // Both lines name the user, as user_logged_in does; no part of the
    // reset token is ever logged (inner#2244).
    if (signalFailure !== undefined) {
      logger.error({ err: signalFailure, userId }, "session_revocation_signal_failed");
    }
    logger.info({ userId }, "password_reset_completed");
    return c.json({ message: t("server.auth.reset_success") });
  },
);

// ── Recovery code reset (self-host, no SMTP needed) ──────────────

const resetWithRecoveryCodeSchema = z.object({
  email: emailSchema,
  recoveryCode: z.string().min(1),
  newPassword: z.string().min(8),
});

/**
 * `POST /auth/reset-password-with-recovery-code` - reset password
 * using the one-time recovery code from registration.
 *
 * Returns a fresh recovery code on success - frontend (PR-b) MUST
 * re-display it with the same "save this now" modal as registration.
 * Rate limited per client address and per address-and-email
 * (`reset-recovery-ip` / `reset-recovery` in `config/rate-limits.yaml`) to
 * slow online code-guessing attacks (80 bits of entropy makes offline
 * infeasible already, but rate limit hardens the online surface).
 * @returns `200` with `{ data: { newRecoveryCode } }`
 * @throws {AppError} `401` on any failure (uniform: email-not-found / code-used /
 *   code-mismatch all surface as "Invalid email or recovery code"
 *   to avoid leaking which condition matched)
 */
auth.post(
  "/reset-password-with-recovery-code",
  validate("json", resetWithRecoveryCodeSchema),
  rateLimitForAll([{ action: "reset-recovery-ip" }, { action: "reset-recovery", keyBy: "ip+email" }]),
  async (c) => {
    const { email, recoveryCode, newPassword } = c.req.valid("json");
    const { newRecoveryCode, userId, signalFailure } = await authService.resetPasswordWithRecoveryCode(
      email,
      recoveryCode,
      newPassword,
    );
    // Audit log moved from auth.service.ts (17B mandate).
    logRevocationSignalFailure(signalFailure, userId);
    logger.info({ userId }, "password_reset_via_recovery_code");
    return c.json({
      data: { newRecoveryCode },
      message: t("server.auth.reset_recovery_success"),
    });
  },
);

export { auth as authRoute };
