// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `BackgroundTasks` contract on the Cloudflare branch (inner#2181 design
 * 4.2, 4.6: Workflows `up_`, `ft_`, `pk_`; test spec section 5, layer `mf`),
 * over the real Workflows bindings in workerd.
 *
 * What only another platform runs here: a handler's result and failure (BT-04, BT-05)
 * are the Workflow classes' own, which the existing workflow suites cover;
 * terminating a running task (BT-06) needs a task that holds, which only the
 * test probe Workflow does (`workflows/__tests__/platform-workflow.test.ts`);
 * the one-day retention (BT-08, BT-09) is the platform's `default_retention`,
 * checked in `workflows/__tests__/workflow-retention.node.test.ts`.
 */

import { env } from "cloudflare:test";

import { peaksKeyFor } from "@breatic/shared";

import { cloudflareBackgroundTasks } from "@ingest/platform/cloudflare/background-tasks.js";
import { backgroundTasksContract } from "./contracts/background-tasks-contract.js";

backgroundTasksContract("Cloudflare (Workflows)", async () => ({
  tasks: cloudflareBackgroundTasks(env),
  // A waveform read whose peaks already stand ends without a container, and
  // may have ended by the time it is read; on Workflows a created instance is
  // any of these.
  liveStatuses: ["queued", "running", "waiting", "complete"],
  async paramsFor() {
    const storageKey = `h-test-2181/${crypto.randomUUID()}/standing.mp3`;
    await env.BUCKET.put(peaksKeyFor(storageKey), new Uint8Array(8));
    return { storageKey, contentType: "audio/mpeg", budgetMs: 60_000 };
  },
}));
