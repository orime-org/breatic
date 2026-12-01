// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The token that names one waiting-for-an-answer request in its landing URL.
 *
 * Every request row owns one, minted where the row is created, so the link in
 * an email stays valid for exactly as long as the request exists — what runs
 * out is the request, not the URL. Both channels that can reach a request carry
 * the same token: the email and the bell entry.
 *
 * It is a signpost, not a credential. Opening the landing page still requires
 * being signed in, and deciding still requires being the person the request is
 * addressed to — holding a token gets a stranger as far as reading one
 * sentence about an invitation they cannot act on.
 */

import { mintOwnToken } from "@breatic/core";

/**
 * Mints a fresh share token.
 *
 * Every request table stores this in a `varchar(64)` column with a unique
 * index, so the width here and the width there have to agree: the prefixed
 * token is 50 characters.
 * @returns The token, `bshare_` followed by 43 base64url characters.
 */
export function mintShareToken(): string {
  return mintOwnToken("share");
}
