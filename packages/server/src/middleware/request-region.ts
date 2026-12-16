// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Open the request's region context from Cloudflare's country header
 * (inner#2429).
 *
 * Cloudflare puts the visitor's country on every request it proxies as
 * `CF-IPCountry`: two letters, `XX` when it has none and `T1` for Tor. Only
 * `CN` is mainland China; a deployment without Cloudflare sends no header and
 * nobody is treated as being there.
 */

import type { MiddlewareHandler } from "hono";
import { runInRequestRegion } from "@breatic/core";

/** The header Cloudflare carries the visitor's country in. */
const COUNTRY_HEADER = "CF-IPCountry";

/**
 * Put whether the request comes from mainland China in scope for the rest of
 * the request; later steps read it from `requestInMainlandChina`.
 * @param c - The request context.
 * @param next - The rest of the chain.
 * @returns The chain's response.
 */
export const requestRegionMiddleware: MiddlewareHandler = (c, next) =>
  runInRequestRegion(c.req.header(COUNTRY_HEADER)?.trim().toUpperCase() === "CN", next);
