// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { isSecretEnvName, registerSecret } from "@breatic/shared";

/**
 * Register every secret the deployment configuration holds, so no output
 * carries one as itself (inner#2244): each value whose variable name says it
 * is a credential (`isSecretEnvName`, which every upstream's `key_env` in
 * `config/provider/upstreams.yaml` matches), and the password inside each
 * connection string.
 * @param rawEnv - The process environment handed to `initCore`.
 */
export function registerConfiguredSecrets(rawEnv: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(rawEnv)) {
    if (value === undefined || value === "") continue;
    if (isSecretEnvName(name)) registerSecret(value);
    if (name.endsWith("_URL")) registerUrlPassword(value);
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
