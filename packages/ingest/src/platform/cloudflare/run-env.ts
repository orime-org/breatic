// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the shared runs read on Cloudflare (inner#2181 design 4.6): the
 * Worker's bindings with its object store (the R2 binding), its outboxes (the
 * `COMPLETIONS` Durable Objects) and its background tasks (the three
 * Workflows) beside them.
 */

import type { Env } from "@ingest/index.js";
import { cloudflareBackgroundTasks } from "@ingest/platform/cloudflare/background-tasks.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";
import type { RunEnv } from "@ingest/workflows/steps.js";

/**
 * The run env over the Worker's bindings.
 * @param env - The bindings.
 * @returns The bindings with the platform's store, outboxes and tasks.
 */
export function cloudflareRunEnv(env: Env): RunEnv {
  return { ...env, store: cloudflareObjectStore(env.BUCKET), outbox: cloudflareOutbox(env), tasks: cloudflareBackgroundTasks(env) };
}
