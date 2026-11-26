// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sealing the keys a run's candidate upstreams need (#1532 design 4.8). The
 * ingest Worker holds no model keys of its own: the worker service reads each
 * candidate's key with this process's `keyOf` and seals them for the Worker to
 * open in memory for this one run.
 */

import { NoUpstreamAvailable } from "@breatic/provider";
import { sealProviderKeys, type ProviderKeyEntry } from "@breatic/shared";

/** One upstream a run may go to, and the variable its key is read from. */
export interface KeyCandidate {
  upstream: string;
  keyEnv: string;
}

/**
 * Seal one deployment entry per candidate whose key this process holds, in
 * candidate order.
 * @param model - Our model id, named when no candidate has a key.
 * @param candidates - The run's upstreams, in try order.
 * @param keyOf - This process's key reader.
 * @param secret - The seal secret shared with the ingest Worker.
 * @returns The sealed entries.
 * @throws {NoUpstreamAvailable} When no candidate has a key, naming every missing variable.
 */
export async function sealCandidateKeys(
  model: string,
  candidates: readonly KeyCandidate[],
  keyOf: (keyEnv: string) => string | undefined,
  secret: string,
): Promise<string> {
  const entries: ProviderKeyEntry[] = [];
  for (const { upstream, keyEnv } of candidates) {
    const key = keyOf(keyEnv);
    if (key !== undefined && key !== "") entries.push({ owner: "deployment", upstream, keyEnv, key });
  }
  if (entries.length === 0) {
    throw new NoUpstreamAvailable(
      model,
      candidates.map(({ upstream, keyEnv }) => ({ upstream, kind: "missing_key" as const, envVar: keyEnv })),
    );
  }
  return sealProviderKeys(entries, secret);
}
