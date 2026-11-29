// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tokens we issue (sessions, password resets, share links, desktop handoffs).
 *
 * Each starts with its kind's prefix from `OWN_TOKEN_PREFIXES`, so the
 * redactor finds it in any text by that prefix (inner#2244). 32 random bytes
 * in base64url keep the longest one inside the 64-character share column.
 */

import { randomBytes } from "node:crypto";
import { OWN_TOKEN_PREFIXES } from "@breatic/shared";

/**
 * A fresh token of one kind.
 * @param kind - Which kind of token.
 * @returns The prefix followed by 32 random bytes in base64url.
 */
export function mintOwnToken(kind: keyof typeof OWN_TOKEN_PREFIXES): string {
  return `${OWN_TOKEN_PREFIXES[kind]}${randomBytes(32).toString("base64url")}`;
}
