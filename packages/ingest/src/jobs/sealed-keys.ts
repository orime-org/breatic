// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The provider keys a job brings sealed (#1532 design 4.8, acceptance item
 * 15). Our worker service seals one entry per candidate upstream; this Worker
 * holds only the seal secret and opens them in memory when a model call needs
 * them, so no key is configured here, stored or handed to a container.
 */

import { openProviderKeys } from "@breatic/shared";

/** Reads one candidate's key by the variable its plan names. */
export type SealedKeyOf = (keyEnv: string) => string | undefined;

/**
 * Open a job's sealed keys.
 * @param sealed - The seal the job carries.
 * @param secret - `PROVIDER_KEY_SEAL_SECRET`.
 * @returns A reader of each candidate's key, or null when the seal does not open.
 */
export async function sealedKeyOf(sealed: string, secret: string): Promise<SealedKeyOf | null> {
  const opened = await openProviderKeys(sealed, secret);
  if (!opened.ok) return null;
  const keys = new Map(opened.entries.map((entry) => [entry.keyEnv, entry.key]));
  return (keyEnv) => keys.get(keyEnv);
}
