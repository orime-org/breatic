// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Secrets that exist only at run time, registered for redaction by value
 * (inner#2244). Each kind keeps its most recently seen values up to a bound
 * and forgets the oldest past it.
 */

import { isRegisteredSecret, OWN_TOKEN_PREFIXES, registerSecret, unregisterSecret } from "@breatic/shared";
import { getSecretsConfig } from "@core/config/secrets.js";

/** Account keys registered for redaction, oldest opened first. */
const accountKeys = new Set<string>();

/** Desktop handoff codes registered for redaction, oldest issued first. */
const handoffCodes = new Set<string>();

/** Tokens in the format before the prefixed one, oldest read first. */
const legacyTokens = new Set<string>();

/**
 * Register a value of one kind, keeping that kind's `max` most recent.
 * @param registered - The kind's values, oldest first.
 * @param value - The plaintext value.
 * @param max - How many values of the kind stay registered.
 */
function registerRecent(registered: Set<string>, value: string, max: number): void {
  const known = registered.delete(value);
  registered.add(value);
  if (!known || !isRegisteredSecret(value)) registerSecret(value);
  for (const oldest of registered) {
    if (registered.size <= max) break;
    registered.delete(oldest);
    unregisterSecret(oldest);
  }
}

/**
 * Register an account's own key for redaction, keeping the `max` most
 * recently opened.
 * @param key - The plaintext key.
 * @param max - How many account keys stay registered.
 */
export function registerAccountKey(key: string, max: number): void {
  registerRecent(accountKeys, key, max);
}

/**
 * Register a desktop handoff code for redaction where it is issued and where
 * it is redeemed. The code keeps the plain base64url shape installed desktop
 * clients check, so it is found by value.
 * @param code - The handoff code.
 * @throws {Error} When config/secrets.yaml cannot be read or is invalid.
 */
export function registerHandoffCode(code: string): void {
  registerRecent(handoffCodes, code, getSecretsConfig().handoff_codes_registered_max);
}

/**
 * Register a session, share or password-reset token issued before tokens
 * carried a prefix, where it is read; a prefixed token is left to the
 * own-token checksum rule. Temporary: remove once no token in the old format is valid, which is
 * 30 days after release for sessions (`SESSION_TTL_SECONDS`), one hour for
 * resets, and for share tokens once every request row holding a 64-character
 * hex token has been answered or has expired.
 * @param token - The token as presented.
 * @throws {Error} When config/secrets.yaml cannot be read or is invalid.
 */
export function registerLegacyToken(token: string): void {
  if (Object.values(OWN_TOKEN_PREFIXES).some((prefix) => token.startsWith(prefix))) return;
  registerRecent(legacyTokens, token, getSecretsConfig().legacy_tokens_registered_max);
}
