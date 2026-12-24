// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ingest Worker's Cloudflare entry (#173, design §4; inner#2181 design
 * 3.1): it assembles the Cloudflare platform (R2, the Durable Objects, the
 * Workflows) and hands each request to the shared `route`. It also exports the
 * Durable Object, Container and Workflow classes wrangler binds, wrapped for
 * Sentry.
 */

import type { DurableObject } from "cloudflare:workers";
import * as Sentry from "@sentry/cloudflare";
import type { CompletionsEnv } from "@ingest/completions/routes.js";
import type { UploadFinishParams } from "@ingest/workflows/upload-finish.js";
import type { FetchParams } from "@ingest/workflows/fetch.js";
import type { PeaksParams } from "@ingest/workflows/peaks.js";
import type { MediaMeasureParams } from "@ingest/workflows/media-measure.js";
import { cloudflareBackgroundTasks } from "@ingest/platform/cloudflare/background-tasks.js";
import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";
import type { WebReaderEnv } from "@ingest/read-request-routes.js";
import type { JobsEnv } from "@ingest/jobs/routes.js";
import type { LongMediaRoutesEnv } from "@ingest/jobs/long-media-routes.js";
import { monitoringOptions, type MonitoringEnv, type MonitoringOptions } from "@ingest/error-monitoring.js";
import type { MediaEnv } from "@ingest/media-read.js";
import { route } from "@ingest/route.js";

export { ContainerProxy } from "@cloudflare/containers";
import { MediaContainer as MediaObject } from "@ingest/media-container.js";
import {
  MiniToolContainerStd1 as MiniToolObjectStd1,
  MiniToolContainerStd4 as MiniToolObjectStd4,
  MiniToolContainerGl as MiniToolObjectGl,
} from "@ingest/jobs/mini-tool-container.js";
import { LongMediaContainer as LongMediaObject } from "@ingest/jobs/long-media-container.js";
export { LongMediaJobTestObject } from "@ingest/jobs/long-media-container.js";
import { WebReaderContainer as WebReaderObject } from "@ingest/web-reader-container.js";
import { WebAnimationContainer as WebAnimationObject } from "@ingest/jobs/web-animation-container.js";
import { WebAnimationRenderContainer as WebAnimationRenderObject } from "@ingest/jobs/web-animation-render-container.js";
import { CompletionOutbox as OutboxObject } from "@ingest/completions/completion-outbox.js";
import { UploadFinishWorkflow as UploadFinishSteps } from "@ingest/workflows/upload-finish-workflow.js";
import { FetchWorkflow as FetchSteps } from "@ingest/workflows/fetch-workflow.js";
import { PeaksWorkflow as PeaksSteps } from "@ingest/workflows/peaks-workflow.js";
import { MediaMeasureWorkflow as MediaMeasureSteps } from "@ingest/platform/cloudflare/media-measure-workflow.js";

// A Durable Object and a Workflow run outside the fetch handler; this gives
// their code (an alarm, an RPC call, a step) the Sentry client that
// noteFailure reports through.
/**
 * A Durable Object class that reports through Sentry. Every object is handed
 * the Worker's whole env, whatever bindings its class declares. The
 * `@cloudflare/containers` base types its state as `DurableObjectState<{}>`
 * where Sentry's wrapper expects `DurableObjectState<unknown>`; both are the
 * same object at runtime, so the class passes through as its own type.
 * @param objectClass - The class.
 * @returns The class, instrumented.
 */
function monitored<C extends abstract new (...args: never[]) => object>(objectClass: C): C {
  type Plain = new (state: DurableObjectState, env: object) => DurableObject<object>;
  const options = (env: object): MonitoringOptions => monitoringOptions(env);
  return Sentry.instrumentDurableObjectWithSentry(options, objectClass as unknown as Plain) as unknown as C;
}
export const MediaContainer = monitored(MediaObject);
export const MiniToolContainerStd1 = monitored(MiniToolObjectStd1);
export const MiniToolContainerStd4 = monitored(MiniToolObjectStd4);
export const MiniToolContainerGl = monitored(MiniToolObjectGl);
export const LongMediaContainer = monitored(LongMediaObject);
export const WebReaderContainer = monitored(WebReaderObject);
export const WebAnimationContainer = monitored(WebAnimationObject);
export const WebAnimationRenderContainer = monitored(WebAnimationRenderObject);
export const CompletionOutbox = monitored(OutboxObject);
export const UploadFinishWorkflow = Sentry.instrumentWorkflowWithSentry((env: Env) => monitoringOptions(env), UploadFinishSteps);
export const FetchWorkflow = Sentry.instrumentWorkflowWithSentry((env: Env) => monitoringOptions(env), FetchSteps);
export const PeaksWorkflow = Sentry.instrumentWorkflowWithSentry((env: Env) => monitoringOptions(env), PeaksSteps);
export const MediaMeasureWorkflow = Sentry.instrumentWorkflowWithSentry((env: Env) => monitoringOptions(env), MediaMeasureSteps);

/** What wrangler binds into the Worker. */
export interface Env extends MediaEnv, MonitoringEnv, JobsEnv, LongMediaRoutesEnv, WebReaderEnv, CompletionsEnv {
  BUCKET: R2Bucket;
  /** Signs the ticket we verify, and authenticates what we send back. */
  INGEST_SHARED_SECRET: string;
  /** Comma-separated origins the browser may send parts from. */
  ALLOWED_ORIGINS: string;
  /** The up_ instances: finishing a browser upload. */
  UPLOAD_FINISH_WORKFLOW: Workflow<UploadFinishParams>;
  /** The ft_ instances: pulling a link into storage. */
  FETCH_WORKFLOW: Workflow<FetchParams>;
  /** The pk_ instances: reading an audio object's waveform. */
  PEAKS_WORKFLOW: Workflow<PeaksParams>;
  /** The md_ instances: reading a stored object's media again. */
  MEDIA_MEASURE_WORKFLOW: Workflow<MediaMeasureParams>;
}

/**
 * The settings this Worker cannot run without, each filled in by hand: the
 * vars and the bindings (bucket, Durable Objects, Workflows) from
 * `wrangler.toml` (copied from its template), and the secret
 * `INGEST_SHARED_SECRET` from `.dev.vars` locally and `wrangler secret put` on
 * a deployment.
 *
 * The binding is in here for the same reason the vars are: a binding whose
 * name was typed differently in `wrangler.toml` than the code expects arrives
 * as nothing at all, and reading it throws somewhere far from the file that
 * has the typo.
 */
const REQUIRED_SETTINGS = [
  "INGEST_SHARED_SECRET",
  "ALLOWED_ORIGINS",
  "BUCKET",
  "MEDIA",
  "MINI_TOOL_STD1",
  "MINI_TOOL_STD4",
  "LONG_MEDIA",
  "WEB_READER",
  "COMPLETIONS",
  "UPLOAD_FINISH_WORKFLOW",
  "FETCH_WORKFLOW",
  "PEAKS_WORKFLOW",
  "MEDIA_MEASURE_WORKFLOW",
] as const;

/**
 * Which required settings this deployment is missing.
 *
 * An empty string counts as missing: a name present with nothing after the
 * equals sign is the same mistake as a name that was never added, and reading
 * it as configured turns it into a puzzle further down.
 * @param env - The bound resources and configuration.
 * @returns The names of the settings that have no value.
 */
function missingSettings(env: Env): string[] {
  return REQUIRED_SETTINGS.filter((name) => !env[name]);
}

export default Sentry.withSentry((env: Env) => monitoringOptions(env), {
  /**
   * Serve one request on the Cloudflare platform.
   * @param request - The incoming request.
   * @param env - The bound resources and configuration.
   * @param _ctx - The request's execution context, which no route uses.
   * @returns The response.
   */
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    return route(request, {
      env,
      missingSettings: missingSettings(env),
      store: cloudflareObjectStore(env.BUCKET),
      outbox: cloudflareOutbox(env),
      tasks: cloudflareBackgroundTasks(env),
    });
  },
} satisfies ExportedHandler<Env>);
