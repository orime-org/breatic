// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tokens we issue (sessions, password resets, share links).
 *
 * Each is its kind's prefix, 37 random base64url characters and a checksum
 * (`ownTokenFrom`), so the redactor recognises it in any text (inner#2244);
 * the longest stays inside the 64-character share column.
 */

import { randomBytes } from "node:crypto";
import type { OWN_TOKEN_PREFIXES } from "@breatic/shared";
import { ownTokenFrom } from "@breatic/shared";

/**
 * A fresh token of one kind.
 * @param kind - Which kind of token.
 * @returns The token: prefix, 37 random base64url characters and a checksum.
 */
export function mintOwnToken(kind: keyof typeof OWN_TOKEN_PREFIXES): string {
  return ownTokenFrom(kind, randomBytes(28).toString("base64url").slice(0, 37));
}
