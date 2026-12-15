// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mini-tool container classes as the routes name them: the binding each
 * is reached through and the host its container reports to. Apart from the
 * Durable Object classes (`jobs/mini-tool-container.ts`), so the routes that
 * read these load without the Cloudflare runtime (inner#2181 design 3.1).
 */

import type { CompletionOutbox } from "@ingest/completions/completion-outbox.js";
import type { MiniToolContainerGl, MiniToolContainerStd1, MiniToolContainerStd4 } from "@ingest/jobs/mini-tool-container.js";
import type { PeaksParams } from "@ingest/workflows/peaks.js";

/** Where the container reports how its run went. */
export const JOB_REPORT_HOST = "jobs.local";

/** What these classes need bound. */
export interface MiniToolEnv {
  BUCKET: R2Bucket;
  MINI_TOOL_STD1: DurableObjectNamespace<MiniToolContainerStd1>;
  MINI_TOOL_STD4: DurableObjectNamespace<MiniToolContainerStd4>;
  /** The transition window class; optional, so a deployment without the GL image answers its jobs 503 (`src/jobs/routes.ts`). */
  MINI_TOOL_GL?: DurableObjectNamespace<MiniToolContainerGl>;
  /** Where a job's completion messages go (inner#2072). */
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
  /** Reads the waveform of an audio output. */
  PEAKS_WORKFLOW: Workflow<PeaksParams>;
}

/** The binding each class is reached through, by class name. */
export const CLASS_BINDINGS = {
  MiniToolContainerStd1: "MINI_TOOL_STD1",
  MiniToolContainerStd4: "MINI_TOOL_STD4",
  MiniToolContainerGl: "MINI_TOOL_GL",
} as const satisfies Record<string, keyof MiniToolEnv>;

/** A class name this Worker binds. */
export type MiniToolClass = keyof typeof CLASS_BINDINGS;

