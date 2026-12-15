// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ft_ instance: pulling a link into storage (inner#2072 design 4.6, F10).
 *
 * Our url-ingest task (a canvas paste), our worker storing the link a model
 * run or a planned video tool's model step returned, or a server process (an
 * Agent saving a link) creates it through `POST /workflows/ft`. It pulls the
 * link into a multipart upload, finishes the object the way an upload is
 * finished, and writes the `fetch_finished` message: to the shared outbox,
 * where the pull loop registers it or, when it carries `stepOutput`, writes it
 * on that model step, or to the Agent turn's inbox. A link that cannot be stored is
 * refused at once, with the reason the old route answered in its status.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { Env } from "@ingest/index.js";
import type { MessageBody } from "@ingest/workflows/steps.js";
import { cloudflareRunEnv } from "@ingest/platform/cloudflare/run-env.js";
import { runFetch as runShared, type FetchParams } from "@ingest/workflows/fetch.js";
// Refusals thrown here are the platform's own NonRetryableError.
import "@ingest/platform/cloudflare/workflow-errors.js";

export type { FetchParams };

/**
 * Run an ft_ instance on Cloudflare: the shared run over this Worker's
 * outboxes and Workflows.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns What the shared run returns.
 * @throws {Error} What the shared run throws.
 */
export function runFetch(env: Env, event: Readonly<WorkflowEvent<FetchParams>>, step: WorkflowStep): Promise<MessageBody> {
  return runShared(cloudflareRunEnv(env), event, step);
}

/** The ft_ Workflow class wrangler binds as `FETCH_WORKFLOW`. */
export class FetchWorkflow extends WorkflowEntrypoint<Env, FetchParams> {
  /**
   * Run one instance.
   * @param event - Its params and id.
   * @param step - The step API.
   * @returns The message body.
   */
  async run(event: Readonly<WorkflowEvent<FetchParams>>, step: WorkflowStep): Promise<MessageBody> {
    return runFetch(this.env, event, step);
  }
}
