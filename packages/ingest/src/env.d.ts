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

declare global {
  namespace Cloudflare {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- giving Env our shape is the whole declaration; it adds nothing of its own
    interface Env extends IngestEnv {}
  }
}
