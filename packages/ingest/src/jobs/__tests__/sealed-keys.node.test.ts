// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The web-animation model relay reads its keys from the job, not the Worker
 * (#1532 design 4.8 "key", 4.11, acceptance 15).
 *
 * Our worker seals one `{owner, upstream, keyEnv, key}` entry per candidate
 * upstream (`sealProviderKeys`, shared) and puts the sealed text in the job
 * request; the job object opens it in memory with `PROVIDER_KEY_SEAL_SECRET`
 * and hands `modelCall` a key reader by `keyEnv`.
 */

import { describe, expect, it } from "vitest";

import { sealProviderKeys, type ProviderKeyEntry } from "@shared/upload/provider-key-seal.js";
import { sealedKeyOf } from "@ingest/jobs/sealed-keys.js";

const SECRET = "test-seal-secret";

const ENTRIES: ProviderKeyEntry[] = [
  { owner: "deployment", upstream: "openrouter", keyEnv: "OPENROUTER_API_KEY", key: "sk-or-test" },
  { owner: "account", upstream: "deepseek", keyEnv: "DEEPSEEK_API_KEY", key: "sk-ds-test" },
];

describe("sealedKeyOf", () => {
  it("reads each sealed candidate's key by its keyEnv", async () => {
    const keyOf = await sealedKeyOf(await sealProviderKeys(ENTRIES, SECRET), SECRET);

    expect(keyOf).not.toBeNull();
    expect(keyOf?.("OPENROUTER_API_KEY")).toBe("sk-or-test");
    expect(keyOf?.("DEEPSEEK_API_KEY")).toBe("sk-ds-test");
  });

  it("has no key for an upstream the job carries none for", async () => {
    const keyOf = await sealedKeyOf(await sealProviderKeys([ENTRIES[0]!], SECRET), SECRET);
    expect(keyOf?.("DEEPSEEK_API_KEY")).toBeUndefined();
  });

  it("answers null for keys sealed under another secret", async () => {
    await expect(sealedKeyOf(await sealProviderKeys(ENTRIES, "another-secret"), SECRET)).resolves.toBeNull();
  });

  it("answers null for text that is not sealed keys", async () => {
    await expect(sealedKeyOf("not-sealed", SECRET)).resolves.toBeNull();
  });
});
