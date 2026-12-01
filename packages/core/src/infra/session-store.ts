// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Redis-backed session store for authentication tokens.
 *
 * Key format: `{env}:session:{token}` → a versioned account identity.
 * Default TTL: 30 days.
 */

import { createHash } from "node:crypto";
import type Redis from "ioredis";
import { z } from "zod";
import { env } from "@core/config/env.js";
import { readAccountAccess } from "@core/auth/account-access.repo.js";
import { withActorAdmission, type AccountIdentity, type AccountAccessError } from "@core/auth/account-access.js";
import { publishSessionsRevoked } from "@core/infra/control-events.js";
import { redactSessionError } from "@core/infra/session-error.js";
import { registerLegacyToken } from "@core/secrets/recent-secret-registry.js";

/**
 * Name of the httpOnly session cookie, namespaced per deployment.
 *
 * Single source of truth shared by every backend service: the server writes /
 * reads / clears it through `setSessionCookie` &c., and collab parses it during
 * native WebSocket admission and each document's `onAuthenticate`. Defined here (next to the
 * session token store) so the two can never drift.
 *
 * The `REDIS_KEY_PREFIX` suffix is what keeps concurrent deployments from
 * evicting each other's logins (#1831). Cookies are NOT scoped by port
 * (RFC 6265 §8.5): every service on `localhost` shares one cookie jar, so two
 * worktrees using the same cookie name overwrite each other's token on every
 * login — and since each looks its token up in its own Redis DB, the other
 * side reads as logged out. Ports isolate the servers; only the name isolates
 * the cookie.
 *
 * A function rather than a constant because the value is env-derived: the
 * first call must happen after the entry's `initCore()`, which holds for every
 * caller (they all run inside a request / upgrade handler).
 * @returns The cookie name for this deployment, e.g. `breatic_session_dev`.
 */
export function sessionCookieName(): string {
  // A site-wide credential takes its own name, so a host-only cookie issued
  // before COOKIE_DOMAIN was set can never shadow it on the same host.
  return cookieDomainHost() === "" ? hostOnlySessionCookieName() : `breatic_site_session_${env.REDIS_KEY_PREFIX}`;
}

/**
 * The host-only session cookie's name: the credential while `COOKIE_DOMAIN`
 * is empty, and the one the server expires once site-wide sign-in is on.
 * @returns The name, e.g. `breatic_session_dev`.
 */
export function hostOnlySessionCookieName(): string {
  return `breatic_session_${env.REDIS_KEY_PREFIX}`;
}

/**
 * `COOKIE_DOMAIN` as a bare lowercase host: trimmed, leading dot dropped.
 *
 * Every consumer reads the domain through this (the session cookie `Domain`,
 * its name, the influencer host suffix), so an operator writing `.Example.com`
 * and one writing `example.com` get the same behaviour (inner#2157).
 * @returns The host, or an empty string when no site-wide domain is set.
 */
export function cookieDomainHost(): string {
  return (env.COOKIE_DOMAIN ?? "").trim().replace(/^\.+/, "").toLowerCase();
}

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const accountId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const storedIdentity = z.object({ v: z.literal(1), userId: accountId, accessVersion: z.number().int().min(0).max(2147483647) }).strict();

/**
 * Decode a stored identity, including a legacy UUID's epoch-zero identity.
 * @param value - One Redis session value.
 * @returns The identity, or null for an invalid or absent value.
 */
function decodeIdentity(value: string | null): AccountIdentity | null {
  if (value === null) return null;
  if (accountId.safeParse(value).success) return { userId: value, accessVersion: 0 };
  let json: unknown;
  try { json = JSON.parse(value); } catch { return null; }
  const parsed = storedIdentity.safeParse(json);
  return parsed.success ? { userId: parsed.data.userId, accessVersion: parsed.data.accessVersion } : null;
}

/**
 * Build the Redis key for a session token.
 * @param token - the opaque session token
 * @returns the environment-scoped Redis key `{env}:session:{token}`
 */
function sessionKey(token: string): string {
  return `${env.ENV}:session:${token}`;
}

/**
 * Store the current admitted account identity in one TTL-bearing value.
 * @param redis - connected ioredis instance (session DB)
 * @param token - the session token to store
 * @param userId - the user the token authenticates
 * @param expectedVersion - The original identity version when replacing an existing credential.
 * @throws {Error} When account admission or the session write fails.
 */
export async function setSession(redis: Redis, token: string, userId: string, expectedVersion?: number): Promise<void> {
  await withActorAdmission(userId, async (_tx, identity) => {
    await redis.set(sessionKey(token), JSON.stringify({ v: 1, ...identity }), "EX", SESSION_TTL_SECONDS);
  }, expectedVersion);
}

/**
 * Resolve a session token to a user ID. Returns null if expired/invalid.
 * @param redis - connected ioredis instance (session DB)
 * @param token - the session token to resolve
 * @returns the user ID, or `null` if the token is expired or unknown
 * @throws {Error} When Redis cannot read the session, with credential-redacted diagnostics.
 */
export async function getSession(redis: Redis, token: string): Promise<string | null> {
  return (await readSessionIdentity(redis, token))?.userId ?? null;
}

/**
 * Read one identity and validate it against the current account facts.
 * @param redis - The session database.
 * @param token - The opaque credential to look up.
 * @param onRefused - Receives the stable public refusal without administrator text.
 * @returns The current accepted identity, or null when it has ended.
 * @throws {Error} When the session or account store cannot be read.
 */
export async function readSessionIdentity(redis: Redis, token: string, onRefused?: (code: AccountAccessError["code"]) => void): Promise<AccountIdentity | null> {
  let value: string | null;
  try {
    value = await redis.get(sessionKey(token));
  } catch (error) {
    throw redactSessionError(error, [token]);
  }
  const identity = decodeIdentity(value);
  if (identity === null) { onRefused?.("session_ended"); return null; }
  // Only a token that opened a session is a credential worth remembering.
  registerLegacyToken(token);
  const access = await readAccountAccess(identity.userId);
  if (access.status === "active" && access.accessVersion === identity.accessVersion) return identity;
  onRefused?.(access.status === "frozen" ? "account_frozen" : "session_ended");
  return null;
}

/** What ending sessions did besides deleting them. */
export interface RevokeOutcome {
  /**
   * Why the announcement to collab failed, when it did. The sessions are
   * deleted either way, so REST refuses them at once; collab finds the
   * connections on its next recheck. The caller logs it.
   */
  signalFailure?: unknown;
}

/**
 * The id a session goes by outside this store: the SHA-256 of its token, so
 * what travels between processes cannot be used to sign in.
 * @param token - The session token.
 * @returns Its lowercase hex digest.
 */
export function sessionId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Announce ended sessions, reporting a failure instead of throwing: the
 * deletion it follows has already happened and must not be undone by it.
 * @param userId - Whose sessions they were.
 * @param tokens - The ended sessions' tokens.
 * @returns The outcome to hand back to the caller.
 */
async function announce(userId: string, tokens: string[]): Promise<RevokeOutcome> {
  if (tokens.length === 0) return {};
  try {
    await publishSessionsRevoked(userId, tokens.map(sessionId));
    return {};
  } catch (err) {
    return { signalFailure: err };
  }
}

/**
 * End one session: delete it and tell collab, which closes the connections
 * opened with it. A session that is already gone announces nothing.
 * @param redis - connected ioredis instance (session DB)
 * @param token - the session token to end
 * @returns Whether announcing it failed.
 * @throws {Error} When Redis cannot delete it.
 */
export async function revokeSession(redis: Redis, token: string): Promise<RevokeOutcome> {
  const key = sessionKey(token);
  const results = await redis.multi().get(key).del(key).exec();
  const [err, value] = results?.[0] ?? [];
  if (err) throw err;
  const deleteError = results?.[1]?.[0];
  if (deleteError) throw deleteError;
  const identity = typeof value === "string" ? decodeIdentity(value) : null;
  if (identity === null) return {};
  return announce(identity.userId, [token]);
}

/**
 * End every session of one person, except the one to keep, and tell collab.
 * @param redis - connected ioredis instance (session DB)
 * @param userId - the person whose sessions end
 * @param options - Which session survives.
 * @param options.keep - The token of the session to keep (the caller's own, for "sign out of other devices").
 * @returns Whether announcing them failed.
 * @throws {Error} When Redis cannot be scanned or written.
 */
export async function revokeAllSessions(
  redis: Redis,
  userId: string,
  options: { keep?: string } = {},
): Promise<RevokeOutcome> {
  return revokeMatchingSessions(redis, userId, options);
}

/**
 * End only sessions admitted before one immutable freeze cutoff.
 * @param redis - The session database.
 * @param userId - The account whose old identities end.
 * @param cutoffVersion - The first version excluded from this cleanup.
 * @returns Any failure announcing the exact ended credentials.
 * @throws {RangeError} When the cutoff is outside the account version domain.
 * @throws {Error} When Redis cannot read or delete a session.
 */
export async function revokeSessionsBefore(redis: Redis, userId: string, cutoffVersion: number): Promise<RevokeOutcome> {
  if (!Number.isInteger(cutoffVersion) || cutoffVersion < 1 || cutoffVersion > 2147483647) throw new RangeError("Invalid session cutoff version");
  return revokeMatchingSessions(redis, userId, { cutoffVersion });
}

/**
 * Scan the existing opaque credentials and revoke only matching identities.
 * @param redis - The session database.
 * @param userId - The decoded owner to match.
 * @param options - A surviving credential or an exclusive version cutoff.
 * @param options.keep - A credential whose session must remain.
 * @param options.cutoffVersion - A version at or above which sessions remain.
 * @returns Any failure announcing deleted credentials.
 * @throws {Error} When Redis cannot read or delete a session.
 */
async function revokeMatchingSessions(redis: Redis, userId: string, options: { keep?: string; cutoffVersion?: number }): Promise<RevokeOutcome> {
  const prefix = `${env.ENV}:session:`;
  const kept = options.keep === undefined ? null : sessionKey(options.keep);
  const ended: string[] = [];
  let cursor = "0";
  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
    cursor = nextCursor;
    if (keys.length > 0) {
      const pipeline = redis.pipeline();
      for (const key of keys) { pipeline.get(key); }
      const values = await pipeline.exec();
      const toDelete: string[] = [];
      if (values) {
        for (let i = 0; i < keys.length; i++) {
          const [err, val] = values[i] ?? [];
          if (err) throw err;
          const identity = typeof val === "string" ? decodeIdentity(val) : null;
          if (identity?.userId === userId && keys[i] !== kept && (options.cutoffVersion === undefined || identity.accessVersion < options.cutoffVersion)) toDelete.push(keys[i]!);
        }
      }
      if (toDelete.length > 0) {
        await redis.del(...toDelete);
        ended.push(...toDelete.map((key) => key.slice(prefix.length)));
      }
    }
  } while (cursor !== "0");
  return announce(userId, ended);
}
