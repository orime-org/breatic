// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cloudflare runtime types the shared code still names (inner#2181 design
 * 3.1). Types only: they are erased, so the shared code loads on Node, and
 * the dependency-cruiser rule `ingest-cloudflare-runtime-behind-entry` cannot
 * tell an unresolved `import type` from a value import.
 */

export type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
export type { OutboundHandlerContext } from "@cloudflare/containers";
