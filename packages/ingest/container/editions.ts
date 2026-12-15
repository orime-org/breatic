// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media container's listener in this edition (inner#2181 design 4.15.1,
 * the ingest row). The public edition runs on Cloudflare, where the Worker
 * calls each route directly, so it serves the routes and nothing else. An
 * edition built for another cloud replaces this file with one that adds the
 * entry its platform calls.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { routeListener, type ContainerRoute } from "@ingest/container/route-listener.js";

/**
 * The container's request listener in this edition.
 * @param routes - The routes, by path.
 * @returns The listener.
 */
export function editionListener(routes: Record<string, ContainerRoute>): (req: IncomingMessage, res: ServerResponse) => void {
  return routeListener(routes);
}
