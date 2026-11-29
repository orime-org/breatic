// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { redactValue, registerSecret } from "@breatic/shared";

/**
 * Whether an environment variable's name says it holds a credential: it ends
 * in a credential word, singular or plural, optionally followed by
 * `_PREVIOUS` for the key kept during a rotation. Every setting of the core
 * schema is either such a name, an `*_URL` whose password is registered, or
 * listed as not secret in this module's test.
 * @param name - The variable name.
 * @returns True for a credential name.
 */
export function isSecretEnvName(name: string): boolean {
  return /(^|_)(KEYS?|TOKENS?|SECRETS?|PASS|PASSWORD|DSN|CREDENTIALS?)(_PREVIOUS)?$/.test(name);
}

/**
 * Register every secret the deployment configuration holds, so no output
 * carries one as itself (inner#2244): each value whose variable name says it
 * is a credential, the secrets inside it when it is JSON, and the password
 * inside each connection string.
 * @param rawEnv - The process environment handed to `initCore`.
 */
export function registerConfiguredSecrets(rawEnv: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(rawEnv)) {
    if (value === undefined || value === "") continue;
    if (isSecretEnvName(name)) {
      registerSecret(value);
      registerJsonSecrets(name, value);
    }
    if (name.endsWith("_URL")) registerUrlPassword(value);
  }
}

/** A variable holding a ring of keys: every value inside it is a key, its names are ids. */
const KEY_RING = /(KEYS|SECRETS|TOKENS)(_PREVIOUS)?$/;

/**
 * Register the secrets inside a JSON setting: every string of a key ring
 * (`PROVIDER_KEY_SECRETS`), and in any other JSON (a service account) only
 * the fields whose name says they hold a credential, by the rule
 * `redactValue` applies, so its hosts and kinds stay readable.
 * @param name - The variable name.
 * @param value - The setting's text.
 */
function registerJsonSecrets(name: string, value: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // Not JSON; the whole value is registered already.
    return;
  }
  if (KEY_RING.test(name)) registerStrings(parsed);
  else registerRedactedFields(parsed, redactValue(parsed));
}

/**
 * Register every string the fields `redactValue` replaced held.
 * @param original - The parsed value.
 * @param redacted - Its redacted copy.
 */
function registerRedactedFields(original: unknown, redacted: unknown): void {
  if (redacted === "[Redacted]" && original !== "[Redacted]") {
    registerStrings(original);
    return;
  }
  if (typeof original !== "object" || original === null || typeof redacted !== "object" || redacted === null) return;
  for (const [key, inner] of Object.entries(original)) registerRedactedFields(inner, (redacted as Record<string, unknown>)[key]);
}

/**
 * Register every string inside a value.
 * @param value - The value.
 */
function registerStrings(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const next = stack.pop();
    if (typeof next === "string") registerSecret(next);
    else if (typeof next === "object" && next !== null) stack.push(...Object.values(next));
  }
}

/**
 * Register the password of a `scheme://user:password@host` address.
 * @param value - The address.
 */
function registerUrlPassword(value: string): void {
  let password: string;
  try {
    password = new URL(value).password;
  } catch {
    // Not an address; nothing in it to register.
    return;
  }
  if (password === "") return;
  registerSecret(password);
  try {
    registerSecret(decodeURIComponent(password));
  } catch {
    // A malformed escape has no decoded form; the raw form is registered.
  }
}
