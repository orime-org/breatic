// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tell the test runtime what this Worker's bindings are.
 *
 * `cloudflare:test` hands tests an `env` typed as `Cloudflare.Env`, which is
 * empty until something declares its shape. Declaring it as our own `Env` is
 * what makes a test that passes `env` to the handler compile — and what makes
 * a binding renamed in wrangler.toml without a matching change here fail at
 * type-check rather than at run time.
 */

import type { Env as IngestEnv } from "@ingest/index.js";
import type { PresentationStateTestObject } from "@ingest/__tests__/helpers/presentation-state-object.js";
import type { PlanWriteTestObject } from "@ingest/jobs/__tests__/helpers/plan-write-object.js";

declare global {
  namespace Cloudflare {
    interface Env extends IngestEnv {
      /** The presentation store under test (`__tests__/helpers/presentation-state-object.ts`). */
      PRESENTATION_STATE_TEST: DurableObjectNamespace<PresentationStateTestObject>;
      /** A planned mini-tool job's write claims under test (`jobs/__tests__/helpers/plan-write-object.ts`). */
      PLAN_WRITE_TEST: DurableObjectNamespace<PlanWriteTestObject>;
    }
  }
}
