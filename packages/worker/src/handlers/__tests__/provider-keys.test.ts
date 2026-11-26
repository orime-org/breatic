// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Sealing the keys a run's candidate upstreams need (#1532 design 4.8, acceptance item 15). The worker service reads
 * each candidate's key with this process's `keyOf`, leaves out a candidate whose key it does not hold, and seals one
 * `{owner, upstream, keyEnv, key}` entry per remaining candidate, in candidate order, for the ingest Worker to open in
 * memory. When no candidate has a key, the run cannot go anywhere: `NoUpstreamAvailable` names every missing variable,
 * as the runner's `candidateOf().configured` does today.
 */

import { describe, it, expect } from "vitest";
import { NoUpstreamAvailable } from "@breatic/provider";
import { openProviderKeys } from "@breatic/shared";

import { sealCandidateKeys } from "@worker/handlers/provider-keys.js";

const SECRET = "seal-secret-at-least-32-bytes-long-xxxxx";
const CANDIDATES = [
  { upstream: "fal", keyEnv: "FAL_KEY" },
  { upstream: "wavespeed", keyEnv: "WAVESPEED_API_KEY" },
  { upstream: "sandbase", keyEnv: "SANDBASE_API_KEY" },
];

/**
 * A process's key reader over a fixed set of variables.
 * @param keys - The variables it holds.
 * @returns The reader.
 */
function keyOf(keys: Record<string, string>): (keyEnv: string) => string | undefined {
  return (keyEnv) => keys[keyEnv];
}

describe("sealCandidateKeys", () => {
  it("seals one deployment entry per candidate, in candidate order", async () => {
    const sealed = await sealCandidateKeys("nano-banana-2", CANDIDATES, keyOf({ FAL_KEY: "fal-k", WAVESPEED_API_KEY: "ws-k", SANDBASE_API_KEY: "sb-k" }), SECRET);

    await expect(openProviderKeys(sealed, SECRET)).resolves.toEqual({
      ok: true,
      entries: [
        { owner: "deployment", upstream: "fal", keyEnv: "FAL_KEY", key: "fal-k" },
        { owner: "deployment", upstream: "wavespeed", keyEnv: "WAVESPEED_API_KEY", key: "ws-k" },
        { owner: "deployment", upstream: "sandbase", keyEnv: "SANDBASE_API_KEY", key: "sb-k" },
      ],
    });
  });

  it("leaves out a candidate whose key is missing or empty", async () => {
    const sealed = await sealCandidateKeys("nano-banana-2", CANDIDATES, keyOf({ WAVESPEED_API_KEY: "ws-k", SANDBASE_API_KEY: "" }), SECRET);

    await expect(openProviderKeys(sealed, SECRET)).resolves.toEqual({
      ok: true,
      entries: [{ owner: "deployment", upstream: "wavespeed", keyEnv: "WAVESPEED_API_KEY", key: "ws-k" }],
    });
  });

  it("throws NoUpstreamAvailable naming every missing variable when no candidate has a key", async () => {
    const sealing = sealCandidateKeys("nano-banana-2", CANDIDATES, keyOf({}), SECRET);

    await expect(sealing).rejects.toBeInstanceOf(NoUpstreamAvailable);
    await expect(sealing).rejects.toMatchObject({
      model: "nano-banana-2",
      reasons: [
        { upstream: "fal", kind: "missing_key", envVar: "FAL_KEY" },
        { upstream: "wavespeed", kind: "missing_key", envVar: "WAVESPEED_API_KEY" },
        { upstream: "sandbase", kind: "missing_key", envVar: "SANDBASE_API_KEY" },
      ],
    });
  });

  it("carries no key in plain text", async () => {
    const sealed = await sealCandidateKeys("nano-banana-2", CANDIDATES, keyOf({ FAL_KEY: "fal-live-0123456789abcdef" }), SECRET);

    expect(typeof sealed).toBe("string");
    expect(sealed).not.toContain("fal-live-0123456789abcdef");
  });
});
