// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Authentication service - email/password and Google OAuth.
 *
 * Manages user registration, login, session creation/resolution,
 * and logout. Sessions are stored in Redis via the session store.
 */

import bcrypt from "bcryptjs";

import * as userRepo from "@server/modules/auth/user.repo.js";
import { claimEmailInvitations } from "@server/modules/invitation/claim-email-invitations.js";
import {
  generateRecoveryCode,
  hashRecoveryCode,
  verifyRecoveryCode,
} from "@server/modules/auth/recovery-code.service.js";
import { buildPasswordResetMail } from "@server/modules/auth/auth-mail.js";
import { isUniqueViolation } from "@server/utils/pg-error.js";
import { getRedis, mintOwnToken, registerLegacyToken } from "@breatic/core";
import { sendMail, type SendMailResult } from "@breatic/core";
import {
  commerceOutboxRepo,
  currentConsent,
  enqueueAdsConversion,
  env,
  getHonouredTierForUser,
  logger,
  recordReportedConsent,
  trackServerEvent,
} from "@breatic/core";
import {
  AccountAccessError,
  setSession,
  getSession,
  revokeSession,
  revokeAllSessions,
  type RevokeOutcome,
} from "@breatic/core";
import {
  ConflictError,
  UnauthorizedError,
  ValidationError,
  db,
} from "@breatic/core";
import { wakeCommerceRelay } from "@server/modules/commerce/commerce-relay.js";
import { influencerCodeFor } from "@server/modules/auth/influencer-code.js";
import { checkReferralCode, type ReferralCodeCheck } from "@server/modules/commerce/referral-check.service.js";
import { adClickFrom, getActiveLocale, normalizeEmail, t } from "@breatic/shared";
import type { Attribution, ReportedConsent, SignupReferralSource, UserEntity } from "@breatic/shared";

const BCRYPT_ROUNDS = 12;

/** A referral code carried by a sign-up (inner#1868 §5). */
export interface SignupReferral {
  code: string;
  source: SignupReferralSource;
}

/**
 * What became of a sign-up's referral code: none given, bound, not used, or
 * kept for the billing service to decide because it could not be asked
 * (inner#1993 §8.4 S3).
 */
export type SignupReferralOutcome = "applied" | "pending" | "not_applied" | null;

/** What a sign-up hears for each answer of the code check. */
const OUTCOME_OF = { active: "applied", unknown: "pending", inactive: "not_applied" } as const satisfies Record<ReferralCodeCheck["status"], SignupReferralOutcome>;

/** A sign-up refused because the referral code it carried is not valid; nothing was created. */
export class SignupReferralRefused extends ValidationError {
  /** Creates the refusal with the translated message. */
  constructor() {
    super(t("server.referral.invalid_code"));
  }
}

/**
 * Hash an account password at the cost every stored password uses.
 * @param password - The password as typed.
 * @returns The bcrypt hash to store.
 */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * Create an account, answering "email already registered" when another
 * sign-up for the same mailbox wrote first. Every sign-up checks the address
 * before it writes, and two that arrive together both pass that check; the
 * unique index is what decides between them.
 *
 * Every way of signing up ends here, so this is where `signup_completed` is
 * sent. The campaign source is kept only when the signing-up browser accepted
 * a consent category (inner#1442 design §4.5).
 * A referral code goes to the billing service as a `commerce_outbox` row
 * written in the account's transaction; the billing service binds it or
 * refuses it when the row arrives. Where nothing is sold (`SELLING`) the code
 * is ignored: the program does not exist.
 * @param data - The account to create, as `userRepo.createUser` takes it.
 * @param referral - The code the sign-up carried, and what to do when it is
 *   refused: `reject` creates nothing, `skip` creates the account unbound.
 * @param origin - The sign-up request's `Origin`: the account is recorded
 *   under the influencer registered on it (inner#2157), whatever the consent.
 * @returns The created account and what became of the code.
 * @throws {ConflictError} When the address already belongs to an account.
 * @throws {SignupReferralRefused} When the code is refused and `onRefused` is `reject`.
 */
export async function createAccount(
  data: Omit<Parameters<typeof userRepo.createUser>[0], "influencerCode">,
  referral?: SignupReferral & { onRefused: "reject" | "skip" },
  origin?: string,
): Promise<{ user: UserEntity; referral: SignupReferralOutcome }> {
  const consent = currentConsent();
  const influencerCode = await influencerCodeFor(origin);
  const attribution = consent.analytics || consent.ads ? (data.attribution ?? null) : null;
  const wanted = referral !== undefined && env.SELLING ? referral : undefined;
  // Asked before the account's transaction opens: the transaction never waits on the network.
  const checked = wanted === undefined ? null : await checkReferralCode(wanted.code);
  if (checked?.status === "inactive" && wanted?.onRefused === "reject") throw new SignupReferralRefused();
  const outcome: SignupReferralOutcome = checked === null ? null : OUTCOME_OF[checked.status];
  const binding = wanted === undefined || checked === null || checked.status === "inactive" ? null : { code: checked.code, source: wanted.source };
  let user: UserEntity;
  try {
    user = binding === null
      ? await userRepo.createUser({ ...data, attribution, influencerCode })
      : await db.transaction(async (tx) => {
        const created = await userRepo.createUser({ ...data, attribution, influencerCode }, tx);
        await commerceOutboxRepo.appendReferralBinding({ userId: created.id, ...binding }, tx);
        return created;
      });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError(t("server.auth.email_taken"));
    throw err;
  }
  if (binding !== null) wakeCommerceRelay();
  trackServerEvent("signup_completed", {
    userId: user.id,
    insertId: `signup:${user.id}`,
    properties: { method: data.googleId ? "google" : "email" },
  });
  enqueueAdsConversion({
    userId: user.id,
    conversion: "signup",
    transactionId: `signup:${user.id}`,
    click: adClickFrom(attribution, Date.now()),
  }).catch((err: unknown) => {
    logger.error({ err, userId: user.id }, "ads_conversion_enqueue_failed");
  });
  if (user.emailVerified) await claimEmailInvitations(user);
  return { user, referral: outcome };
}

/**
 * Register a new user with email and password (step 1 of 2).
 *
 * Creates the pure account row (no display name, no personal studio) and a
 * one-time recovery code. Credits belong to purchases, so a new account has
 * nothing to hold them in until it buys some. The personal studio
 * — which carries the user's display name + URL handle — is created in
 * the SECOND step (`setup-studio`) once the user picks a slug. Until then
 * `/auth/me` reports `personalStudio: null` and the frontend gate forces
 * the slug-setup page (email-registration rewrite, 2026-06-06).
 *
 * The recovery code (GitHub backup-codes pattern) lets the user reset
 * their password without an SMTP backend (self-host friendly). The
 * plaintext code is returned exactly once — callers MUST display it with
 * a "save this now" UX; only the bcrypt hash is persisted server-side.
 * @param email - The user's email address
 * @param password - Plaintext password (hashed with bcrypt, 12 rounds)
 * @param attribution - Campaign source the browser recorded before sign-up
 * @param referral - The referral code the sign-up carried, bound with the account
 * @param origin - The sign-up request's `Origin`, naming the influencer site
 * @returns `{ user, recoveryCode, referral }` - recoveryCode is plaintext
 *   `XXXX-XXXX-XXXX-XXXX`, shown once.
 * @throws {ConflictError} If the email is already registered
 * @throws {SignupReferralRefused} If the referral code carried is not valid; nothing is created
 */
export async function register(
  email: string,
  password: string,
  attribution: Attribution | null = null,
  referral?: SignupReferral,
  origin?: string,
): Promise<{ user: UserEntity; recoveryCode: string; referral: SignupReferralOutcome }> {
  const existing = await userRepo.getUserByEmail(email);
  if (existing) {
    throw new ConflictError(t("server.auth.email_taken"));
  }

  const hashedPassword = await hashPassword(password);
  const { user, referral: referralOutcome } = await createAccount(
    { email, hashedPassword, locale: getActiveLocale(), attribution },
    referral && { ...referral, onRefused: "reject" },
    origin,
  );

  // Generate + store recovery code. Done after createUser so we have
  // a user.id to attach to. Failures here bubble up; the user row will
  // still exist (no transaction wrap) but recovery_code_hash will be
  // NULL — the user can request a fresh code via the
  // reset-with-recovery-code → resend flow.
  const recoveryCode = generateRecoveryCode();
  const recoveryCodeHash = await hashRecoveryCode(recoveryCode);
  await userRepo.setRecoveryCode(user.id, recoveryCodeHash);

  // NO personal studio here — that is the user's explicit second step
  // (setup-studio), where they choose their slug. Per
  // AGENTS.md#library-packages-do-not-log, the caller logs the `user_registered`
  // audit line after this resolves.
  return { user, recoveryCode, referral: referralOutcome };
}

/** A public authentication refusal translated from the shared identity kernel. */
export class AccountAccessRefused extends UnauthorizedError {
  override readonly reason: AccountAccessError["code"];

  /**
   * Translate the stable account refusal at the public service boundary.
   * @param code - The shared kernel's public refusal code.
   */
  constructor(code: AccountAccessError["code"]) {
    super(t(code === "account_frozen" ? "server.auth.account_frozen" : "server.auth.session_ended"));
    this.name = "AccountAccessRefused";
    this.reason = code;
  }
}

/**
 * Open a session for an account.
 * @param userId - The account the session signs in.
 * @param expectedVersion - The identity being exchanged, when derived from an existing session.
 * @returns The opaque session token for the cookie.
 * @throws {AccountAccessRefused} When account access or the exchanged identity has ended.
 * @throws {Error} When the account or session store cannot be reached.
 */
export async function createSession(userId: string, expectedVersion?: number): Promise<string> {
  const token = mintOwnToken("session");
  try { await setSession(getRedis(), token, userId, expectedVersion); }
  catch (error) {
    if (error instanceof AccountAccessError) throw new AccountAccessRefused(error.code);
    throw error;
  }
  return token;
}

/**
 * The account as it is shown to the person signed in: with the tier actually
 * in force rather than the one stored, so the avatar menu names the tier the
 * ceilings grant (#307).
 * @param user - The account as stored.
 * @returns The same account carrying the tier in force.
 * @throws {Error} if the tier or the subscriptions cannot be read.
 */
export async function withTierInForce<
  T extends { readonly id: string; readonly membershipTier: UserEntity["membershipTier"] },
>(user: T): Promise<T> {
  return { ...user, membershipTier: await getHonouredTierForUser(user.id) };
}

/**
 * Authenticate a user via email and password.
 * @param email - The user's email address
 * @param password - Plaintext password to verify
 * @returns The authenticated user and a session token
 * @throws {UnauthorizedError} If credentials are invalid
 */
export async function loginEmail(
  email: string,
  password: string,
): Promise<{ user: UserEntity; token: string }> {
  const user = await userRepo.getUserByEmail(email);
  if (!user) {
    throw new UnauthorizedError(t("server.auth.invalid_credentials"));
  }

  const hashed = await userRepo.getHashedPassword(user.id);
  if (!hashed) {
    throw new UnauthorizedError(t("server.auth.invalid_credentials"));
  }

  const valid = await bcrypt.compare(password, hashed);
  if (!valid) {
    throw new UnauthorizedError(t("server.auth.invalid_credentials"));
  }

  if (user.emailVerified) await claimEmailInvitations(user);
  const token = await createSession(user.id);
  // Caller logs `user_logged_in` (method=email) audit line.
  return { user, token };
}

/** Google vouches for an address that belongs to an email account it cannot claim. */
export class GoogleLinkRequiresEmailLogin extends UnauthorizedError {
  /** Build the refusal with its user-facing message. */
  constructor() {
    super(t("server.auth.google_link_requires_email_login"));
  }
}

/**
 * Find or create the account a verified Google identity signs in to.
 *
 * If a user with the given Google ID exists, that is the account. Otherwise
 * the identity links to an existing email account or creates a new account
 * (no personal studio — like email step 1), which then goes through the
 * "no personal studio → pick a slug" gate. The caller opens the session.
 *
 * Google is pure authentication: we never import its display name or
 * avatar. Identity is user-owned — the display name is the slug chosen at
 * slug-setup, the avatar is a UI upload (#1809).
 * @param googleId - The Google account identifier
 * @param email - The email address from Google
 * @param authoritativeEmail - Whether Google owns verification of this email (Gmail or Workspace).
 * @param attribution - Campaign source the browser recorded, kept only on a new account.
 * @param referral - The referral code the sign-in carried; bound only to a new account.
 * @param origin - The site the sign-in started on; a new account is recorded under its influencer (inner#2157).
 * @throws {SignupReferralRefused} If a new account's referral code is not valid; nothing is created
 * @throws {GoogleLinkRequiresEmailLogin} If linking would claim an unproven or differently bound email.
 * @returns The user, whether this call created the account, and what became of the code
 */
export async function resolveGoogleAccount(
  googleId: string,
  email: string,
  authoritativeEmail = false,
  attribution: Attribution | null = null,
  referral?: SignupReferral,
  origin?: string,
): Promise<{ user: UserEntity; created: boolean; referral: SignupReferralOutcome }> {
  let user = await userRepo.getUserByGoogleId(googleId);
  let created = false;
  let referralOutcome: SignupReferralOutcome = referral && env.SELLING ? "not_applied" : null;

  if (!user) {
    user = await userRepo.getUserByEmail(email);
    if (user) {
      if (!authoritativeEmail || (user.googleId && user.googleId !== googleId)) {
        throw new GoogleLinkRequiresEmailLogin();
      }
      const linked = await userRepo.linkGoogleIdentity(user.id, googleId);
      if (!linked) throw new GoogleLinkRequiresEmailLogin();
      user = linked;
    } else {
      ({ user, referral: referralOutcome } = await createAccount(
        { email, googleId, emailVerified: authoritativeEmail, locale: getActiveLocale(), attribution },
        referral && { ...referral, onRefused: "reject" },
        origin,
      ));
      created = true;
    }
  }

  // Google may attest a different address after the account's email changes.
  // It cannot verify the old address still stored on our account.
  if (!created && authoritativeEmail && user.email === normalizeEmail(email)) {
    user = (await userRepo.updateUser(user.id, { emailVerified: true })) ?? user;
  }

  if (user.emailVerified) await claimEmailInvitations(user);
  return { user, created, referral: referralOutcome };
}

/**
 * Look up a single user by id.
 *
 * Thin pass-through to the user repository so route handlers reach
 * the data layer through the service (prohibition #1).
 * @param userId - The user UUID to resolve
 * @returns The matching {@link UserEntity}, or null if not found / soft-deleted
 */
export async function getUserById(userId: string): Promise<UserEntity | null> {
  return userRepo.getUserById(userId);
}

/**
 * Record the account's language, which every later email to it is rendered in.
 *
 * Called when the user switches the interface language; the caller has
 * already checked the value against the languages the product ships.
 * @param userId - The account
 * @param locale - One of the shipped locale codes
 */
export async function setLocale(userId: string, locale: string): Promise<void> {
  await userRepo.updateUser(userId, { locale });
}

/**
 * Keep what a signed-in browser reports as the account's latest consent
 * (`PUT /users/me/consent`, inner#1442 design §4.4.6); a deleted account is
 * left as it is.
 * @param userId - The account.
 * @param report - The browser's consent in force.
 */
export async function reportConsent(userId: string, report: ReportedConsent): Promise<void> {
  await recordReportedConsent(userId, report);
}

/**
 * Look up many users by id in one query.
 *
 * Thin pass-through to the user repository so route handlers reach
 * the data layer through the service (prohibition #1).
 * @param ids - User UUIDs to resolve (soft-deleted / missing ids are dropped)
 * @returns The matching {@link UserEntity} rows in arbitrary order
 */
export async function getUsersByIds(ids: string[]): Promise<UserEntity[]> {
  return userRepo.getUsersByIds(ids);
}

/**
 * Resolve a session token to a user.
 * @param token - The session token string
 * @returns The corresponding user entity, or null if invalid/expired
 */
export async function getUserByToken(
  token: string,
): Promise<UserEntity | null> {
  const redis = getRedis();
  const userId = await getSession(redis, token);
  if (!userId) return null;
  return userRepo.getUserById(userId);
}

/**
 * End a single session; collab closes the connections opened with it.
 * @param token - The session token to revoke
 * @returns Whether telling collab failed; the caller logs it.
 * @throws {Error} When Redis cannot delete the session.
 */
export async function logout(token: string): Promise<RevokeOutcome> {
  return revokeSession(getRedis(), token);
}

/**
 * End every session of a user except the one making the request ("sign out of
 * other devices"); collab closes the connections opened with them.
 * @param userId - Whose sessions end.
 * @param currentToken - The caller's own session, which stays.
 * @returns Whether telling collab failed; the caller logs it.
 * @throws {Error} When Redis cannot be scanned or written.
 */
export async function logoutOthers(userId: string, currentToken: string): Promise<RevokeOutcome> {
  return revokeAllSessions(getRedis(), userId, { keep: currentToken });
}

const RESET_TOKEN_TTL = 3600;

/**
 * Discriminated outcome of {@link forgotPassword}. Per
 * AGENTS.md#library-packages-do-not-log, the service returns the
 * branch it took (anti-enumeration: caller still responds to the
 * client with the same generic body) and the route handler logs
 * the appropriate audit line.
 */
export type ForgotPasswordResult =
  | { status: "unknown_email" }
  | { status: "reset_email_sent"; userId: string; mailResult: SendMailResult };

/**
 * Generate a password reset token and send reset email.
 *
 * Silently succeeds even if email not found (prevents email
 * enumeration). The returned discriminant lets the caller log
 * audit context internally without ever leaking the
 * existence/non-existence of the email back to the client.
 * @param email - Email address the reset was requested for
 * @param resetBaseUrl - Base URL the reset token is appended to in the email link
 * @returns `{ status: "unknown_email" }` when no user matches, otherwise
 *   `{ status: "reset_email_sent", userId, mailResult }` for audit logging
 */
export async function forgotPassword(
  email: string,
  resetBaseUrl: string,
): Promise<ForgotPasswordResult> {
  const user = await userRepo.getUserByEmail(email);
  if (!user) {
    return { status: "unknown_email" };
  }

  const token = mintOwnToken("reset");
  const redis = getRedis();
  const key = `${env.ENV}:password-reset:${token}`;
  await redis.set(key, user.id, "EX", RESET_TOKEN_TTL);

  const mailResult = await sendMail(
    await buildPasswordResetMail({
      locale: user.locale,
      to: email,
      url: `${resetBaseUrl}?token=${token}`,
      expiresInSeconds: RESET_TOKEN_TTL,
    }),
  );

  return { status: "reset_email_sent", userId: user.id, mailResult };
}

/**
 * Verify reset token and update password.
 * @param token - One-time reset token from the email link
 * @param newPassword - New plaintext password to hash and store
 * @returns Whose password it was, and whether telling collab about the ended sessions failed; the caller logs both.
 * @throws {UnauthorizedError} if token is invalid or expired
 */
export async function resetPassword(token: string, newPassword: string): Promise<{ userId: string } & RevokeOutcome> {
  const redis = getRedis();
  const key = `${env.ENV}:password-reset:${token}`;
  const userId = await redis.get(key);

  if (!userId) {
    throw new UnauthorizedError(t("server.auth.invalid_reset_token"));
  }
  registerLegacyToken(token);

  const hashed = await hashPassword(newPassword);
  await userRepo.updatePassword(userId, hashed);

  // Delete the token so it can't be reused
  await redis.del(key);

  // Invalidate all existing sessions (security: force re-login)
  return { userId, ...(await revokeAllSessions(redis, userId)) };
}

/**
 * Reset password using the one-time recovery code shown at
 * registration. No email backend required - designed for self-host
 * installs where `EMAIL_BACKEND=disabled`.
 *
 * Flow:
 *   1. Find user by email; reject generically if not found
 *      (avoids leaking account existence vs. wrong-code)
 *   2. Load stored recovery_code_hash + used_at;
 *      reject if no code stored or already used
 *   3. bcrypt.compare(code, hash); reject on mismatch
 *   4. Update password (bcrypt cost 12, same as `resetPassword`)
 *   5. markRecoveryCodeUsed (used_at = now)
 *   6. Generate + store a fresh recovery code (rotate-on-use -
 *      old one cannot reset again, new one shown to user)
 *   7. revokeAllSessions (force re-login on all devices)
 *   8. Return the new plaintext code (shown once - frontend MUST
 *      re-prompt user to save it)
 * @param email - Email address the reset is requested for
 * @param code - Plaintext recovery code the user supplied
 * @param newPassword - New plaintext password to hash and store
 * @returns `{ newRecoveryCode, userId }` - fresh plaintext code to display -
 *   plus `signalFailure` when telling collab about the ended sessions failed
 * @throws {UnauthorizedError} on any failure (uniform error to
 *   prevent oracle attacks on email vs. code)
 */
export async function resetPasswordWithRecoveryCode(
  email: string,
  code: string,
  newPassword: string,
): Promise<{ newRecoveryCode: string; userId: string } & RevokeOutcome> {
  const user = await userRepo.getUserByEmail(email);
  if (!user) {
    throw new UnauthorizedError(t("server.auth.invalid_recovery_code"));
  }

  const stored = await userRepo.getRecoveryCode(user.id);
  if (!stored || stored.usedAt !== null) {
    throw new UnauthorizedError(t("server.auth.invalid_recovery_code"));
  }

  const valid = await verifyRecoveryCode(code, stored.hash);
  if (!valid) {
    throw new UnauthorizedError(t("server.auth.invalid_recovery_code"));
  }

  // 1. Update password (bcrypt cost 12).
  const hashedPassword = await hashPassword(newPassword);
  await userRepo.updatePassword(user.id, hashedPassword);

  // 2. Mark current code consumed.
  await userRepo.markRecoveryCodeUsed(user.id);

  // 3. Rotate to fresh code (return plaintext to caller).
  const newRecoveryCode = generateRecoveryCode();
  const newHash = await hashRecoveryCode(newRecoveryCode);
  await userRepo.setRecoveryCode(user.id, newHash);

  // 4. Force re-login (security: all existing tokens revoked).
  const outcome = await revokeAllSessions(getRedis(), user.id);

  // Caller logs `password_reset_via_recovery_code` audit line.
  return { newRecoveryCode, userId: user.id, ...outcome };
}
