// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * BullMQ stores a failed job's `err.message` as `failedReason` and its stack
 * in Redis, and the crash net (failed-job-cleanup) writes that text onto
 * nodes, task rows and the activity feed. Once it is text, a drizzle query's
 * parameters can no longer be found by value, so every job's error is
 * redacted while it is still an object, before BullMQ sees it (inner#2244).
 */

import { afterEach, describe, expect, it } from "vitest";
import type { Job } from "bullmq";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import { redactedProcessor } from "@core/infra/queue.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";

afterEach(() => {
  clearRegisteredSecrets();
});

describe("redactedProcessor", () => {
  it("rethrows the same error with no registered secret and no query parameters", async () => {
    registerSecret(KEY);
    const query = 'select * from "sessions" where "token" = $1';
    const err = Object.assign(new Error(`Failed query: ${query}\nparams: ${TOKEN} via ${KEY}`), { query, params: [`${TOKEN} via ${KEY}`] });
    const run = redactedProcessor(async () => {
      throw err;
    });
    const thrown = await run({} as Job, "token").catch((e: unknown) => e);
    expect(thrown).toBe(err);
    expect(err.message).not.toContain(TOKEN);
    expect(err.message).not.toContain(KEY);
    expect(err.stack ?? "").not.toContain(TOKEN);
    expect(err.message).toContain("Failed query:");
  });

  it("passes a job's result through", async () => {
    const run = redactedProcessor(async () => ({ ok: true }));
    await expect(run({} as Job, "token")).resolves.toEqual({ ok: true });
  });
});
