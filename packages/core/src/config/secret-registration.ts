// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { registerSecret } from "@breatic/shared";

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
 * is a credential (with each string inside it when it is JSON, such as a key
 * ring or a service account), and the password inside each connection string.
 * @param rawEnv - The process environment handed to `initCore`.
 */
export function registerConfiguredSecrets(rawEnv: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(rawEnv)) {
    if (value === undefined || value === "") continue;
    if (isSecretEnvName(name)) {
      registerSecret(value);
      registerJsonStrings(value);
    }
    if (name.endsWith("_URL")) registerUrlPassword(value);
  }
}

/**
 * Register every string inside a JSON value.
 * @param value - The setting's text.
 */
function registerJsonStrings(value: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // Not JSON; the whole value is registered already.
    return;
  }
  const stack: unknown[] = [parsed];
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
