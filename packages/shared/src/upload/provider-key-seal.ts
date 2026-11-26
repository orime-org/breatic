// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Provider keys sealed for one task (#1532 design 4.8, acceptance item 15).
 *
 * Our worker service seals the keys a run needs, one entry per candidate
 * upstream, and the ciphertext travels in the Workflows instance parameters or
 * the web-animation job request. The ingest Worker holds one shared secret
 * (`PROVIDER_KEY_SEAL_SECRET`) and opens the seal in memory only. The format
 * is written once here because both runtimes read it through Web Crypto.
 *
 * Format: `v1.<base64 iv>.<base64 AES-GCM ciphertext of the JSON entries>`;
 * the AES key is derived from the secret with HKDF-SHA-256.
 */

import { decodeBase64Bytes, encodeBase64Bytes } from "@shared/upload/base64.js";

/** Whose key an entry is: the deployment's own, or an account's own (BYOK). */
export const PROVIDER_KEY_OWNERS = ["deployment", "account"] as const;

/** One candidate upstream's key. */
export interface ProviderKeyEntry {
  owner: (typeof PROVIDER_KEY_OWNERS)[number];
  /** The upstream the key is for. */
  upstream: string;
  /** The variable the key is read from, which the relay asks for by name. */
  keyEnv: string;
  key: string;
}

/** Why a seal could not be opened. */
export type ProviderKeySealRejection = "malformed" | "undecryptable";

/** What opening a seal found. */
export type OpenedProviderKeys =
  | { ok: true; entries: ProviderKeyEntry[] }
  | { ok: false; reason: ProviderKeySealRejection };

const VERSION = "v1";
const IV_BYTES = 12;
const HKDF_INFO = new TextEncoder().encode("breatic provider key seal v1");

/**
 * The AES-GCM key a secret seals and opens with.
 * @param secret - The shared seal secret.
 * @returns The derived key.
 */
async function sealKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: HKDF_INFO },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Seal a run's candidate keys.
 * @param entries - One entry per candidate upstream, in candidate order.
 * @param secret - The shared seal secret.
 * @returns The seal text.
 */
export async function sealProviderKeys(entries: readonly ProviderKeyEntry[], secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(entries));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(secret), plain);
  return `${VERSION}.${encodeBase64Bytes(iv)}.${encodeBase64Bytes(cipher)}`;
}

/**
 * Whether a parsed value is a list of key entries.
 * @param value - What the plaintext parsed to.
 * @returns Whether every element has the entry's fields.
 */
function isEntryList(value: unknown): value is ProviderKeyEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        PROVIDER_KEY_OWNERS.includes((entry as ProviderKeyEntry).owner) &&
        typeof (entry as ProviderKeyEntry).upstream === "string" &&
        typeof (entry as ProviderKeyEntry).keyEnv === "string" &&
        typeof (entry as ProviderKeyEntry).key === "string",
    )
  );
}

/**
 * Open a seal. Never throws.
 * @param sealed - The seal text.
 * @param secret - The shared seal secret.
 * @returns The entries, or why they could not be read.
 */
export async function openProviderKeys(sealed: string, secret: string): Promise<OpenedProviderKeys> {
  const parts = sealed.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) return { ok: false, reason: "malformed" };
  let iv: Uint8Array;
  let cipher: Uint8Array;
  try {
    iv = decodeBase64Bytes(parts[1] ?? "");
    cipher = decodeBase64Bytes(parts[2] ?? "");
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (iv.length !== IV_BYTES) return { ok: false, reason: "malformed" };
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await sealKey(secret), cipher);
  } catch {
    return { ok: false, reason: "undecryptable" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  return isEntryList(parsed) ? { ok: true, entries: parsed } : { ok: false, reason: "malformed" };
}
