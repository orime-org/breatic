// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media container's whole service (#209 + #210, design §4.2): its routes
 * (`media-routes.ts`) served on the probe port, directly as the Worker calls
 * them, through the listener this edition serves them with (`editions.ts`,
 * inner#2181 design 4.15.1).
 *
 * Bundled into one file at image build time, which is why it imports from the
 * Worker's source: the argument lists and the answer format are one agreement
 * between the two sides, and a second copy in here would drift from it.
 */

import { createServer } from "node:http";

import { PROBE_PORT } from "@ingest/probe-answer.js";
import { editionListener } from "@ingest/container/editions.js";
import { MEDIA_CONTAINER_ROUTES } from "@ingest/container/media-routes.js";

createServer(editionListener(MEDIA_CONTAINER_ROUTES)).listen(PROBE_PORT);
