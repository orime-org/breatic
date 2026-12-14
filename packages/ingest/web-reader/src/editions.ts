// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the page reader serves and how its browser reaches the internet in
 * this edition (inner#2181 design 4.15.1, the ingest row, and 4.15.7 item 11).
 * The public edition runs on Cloudflare, which calls `POST /read` directly and
 * handles the container's egress itself (`READER_EGRESS=platform`), so it
 * serves `/read` alone and has no egress proxy of its own. An edition built
 * for another cloud replaces this file with one that adds the entry its
 * platform calls and the proxy its egress needs.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { readListener, type ReadPages } from "./read-listener.js";

/**
 * The page reader's request listener in this edition.
 * @param read - The `/read` handling.
 * @returns The listener.
 */
export function editionListener(read: ReadPages): (req: IncomingMessage, res: ServerResponse) => void {
  return readListener(read);
}

/**
 * Starts this edition's local egress proxy and resolves with its port, for
 * reads where the platform does not handle egress (`egressThroughProxy`);
 * null when the edition has none, and Chromium then starts with the
 * platform's egress.
 */
export const editionEgressProxyPort: (() => Promise<number>) | null = null;
