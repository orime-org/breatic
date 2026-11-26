// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The provider key seal (#1532 design 4.8, acceptance item 15).
 *
 * Our worker service encrypts the keys a task needs (AES-GCM, one entry per
 * candidate upstream `{owner, upstream, keyEnv, key}`) and the ciphertext
 * rides in the Workflows instance parameters or the web-animation job request.
 * The ingest Worker opens it in memory with the one shared secret. Both sides
 * use Web Crypto, so the format lives here beside the upload ticket.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  PROVIDER_KEY_OWNERS,
  openProviderKeys,
  sealProviderKeys,
  type ProviderKeyEntry,
} from "@shared/upload/provider-key-seal.js";

const SECRET = "seal-secret-at-least-32-bytes-long-xxxxx";

const entries: ProviderKeyEntry[] = [
  { owner: "deployment", upstream: "fal", keyEnv: "FAL_KEY", key: "fal-live-0123456789abcdef" },
  { owner: "account", upstream: "openrouter", keyEnv: "OPENROUTER_API_KEY", key: "sk-or-v1-user-owned-key" },
  { owner: "deployment", upstream: "wavespeed", keyEnv: "WAVESPEED_API_KEY", key: "ws-9f8e7d6c5b4a" },
];

/** Every common text spelling of a secret a log or a store could carry. */
function spellings(key: string): string[] {
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(key)));
  const b64url = b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return [key, b64, b64.replace(/=+$/, ""), b64url];
}

const entryArb: fc.Arbitrary<ProviderKeyEntry> = fc.record({
  owner: fc.constantFrom(...PROVIDER_KEY_OWNERS),
  upstream: fc.string({ minLength: 1, maxLength: 20 }),
  keyEnv: fc.stringMatching(/^[A-Z][A-Z0-9_]{0,30}$/),
  key: fc.string({ unit: "grapheme", minLength: 16, maxLength: 120 }),
});

describe("PROVIDER_KEY_OWNERS", () => {
  it("names the deployment's own keys and an account's BYOK keys", () => {
    expect([...PROVIDER_KEY_OWNERS].sort()).toEqual(["account", "deployment"]);
  });
});

describe("sealProviderKeys / openProviderKeys", () => {
  it("opens what it sealed, entries in the same candidate order", async () => {
    const sealed = await sealProviderKeys(entries, SECRET);

    await expect(openProviderKeys(sealed, SECRET)).resolves.toEqual({ ok: true, entries });
  });

  it("round-trips any list of entries", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(entryArb, { minLength: 1, maxLength: 5 }), async (list) => {
        const sealed = await sealProviderKeys(list, SECRET);
        expect(await openProviderKeys(sealed, SECRET)).toEqual({ ok: true, entries: list });
      }),
      { numRuns: 50 },
    );
  });

  it("never carries a key in plain text or in base64", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(entryArb, { minLength: 1, maxLength: 3 }), async (list) => {
        const sealed = await sealProviderKeys(list, SECRET);
        for (const { key } of list) {
          for (const spelling of spellings(key)) expect(sealed).not.toContain(spelling);
        }
      }),
      { numRuns: 50 },
    );
  });

  it("seals the same entries to a different ciphertext each time", async () => {
    const a = await sealProviderKeys(entries, SECRET);
    const b = await sealProviderKeys(entries, SECRET);

    expect(a).not.toBe(b);
  });

  it("refuses to open with a different secret", async () => {
    const sealed = await sealProviderKeys(entries, SECRET);

    await expect(openProviderKeys(sealed, `${SECRET}-other`)).resolves.toEqual({
      ok: false,
      reason: "undecryptable",
    });
  });

  it("refuses a ciphertext that was cut short", async () => {
    const sealed = await sealProviderKeys(entries, SECRET);

    const opened = await openProviderKeys(sealed.slice(0, -4), SECRET);

    expect(opened.ok).toBe(false);
  });

  it("answers malformed for text that is not a seal, without throwing", async () => {
    await expect(openProviderKeys("", SECRET)).resolves.toEqual({ ok: false, reason: "malformed" });
    await expect(openProviderKeys("not-a-seal", SECRET)).resolves.toEqual({ ok: false, reason: "malformed" });
  });

  it("is exported from the package entry", async () => {
    const entry: Record<string, unknown> = await import("@shared/index.js");
    expect(entry.sealProviderKeys).toBeTypeOf("function");
    expect(entry.openProviderKeys).toBeTypeOf("function");
    expect(entry.PROVIDER_KEY_OWNERS).toBeDefined();
  });
});
