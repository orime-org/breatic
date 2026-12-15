// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * H16: an asynchronous transaction on a SQLite Durable Object excludes and
 * rolls back as `transactionSync` does (inner#2181 design 4.4, DD 6.1 H16;
 * test spec LM-01, LM-02, and the LM-03 gate). Layer `mf`, a real Durable
 * Object: the long-media test object (`LONG_MEDIA`), whose constructor creates
 * the job tables.
 *
 * Design 4.4 runs the shared long-media store's transaction bodies through
 * `ctx.storage.transaction(async …)` over the synchronous `ctx.storage.sql`,
 * and leaves the Cloudflare long-media code alone until these two pass. Each
 * body here awaits a timer half way, the point a body over the asynchronous
 * store awaits its next statement.
 */

import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

/**
 * A fresh long-media object.
 * @param label - Tells the case's object apart.
 * @returns Its stub.
 */
function freshObject(label: string): DurableObjectStub {
  return env.LONG_MEDIA.get(env.LONG_MEDIA.idFromName(`h16-${label}-${crypto.randomUUID()}`));
}

const INSERT = "INSERT INTO long_media_cancelled_before_submit (job_id, cancelled_at) VALUES (?, ?)";
const SELECT = "SELECT job_id FROM long_media_cancelled_before_submit ORDER BY job_id";

/**
 * Wait real time.
 * @param ms - How long.
 * @returns Nothing, once it has passed.
 */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("H16: ctx.storage.transaction(async …) on a SQLite Durable Object", () => {
  it("LM-01: a second request's transaction body starts only after the first body has run to its end, and sees all of its writes", async () => {
    const stub = freshObject("exclusion");
    const order: string[] = [];
    const first = runInDurableObject(stub, async (_instance, state) => {
      await state.storage.transaction(async () => {
        order.push("A first statement");
        state.storage.sql.exec(INSERT, "a1", 1);
        await pause(300);
        state.storage.sql.exec(INSERT, "a2", 2);
        order.push("A last statement");
      });
      order.push("A committed");
    });
    // The second request arrives while the first body waits on its timer.
    await pause(50);
    const second = runInDurableObject(stub, async (_instance, state) => {
      order.push("B request");
      await state.storage.transaction(async () => {
        const seen = state.storage.sql.exec<{ job_id: string }>(SELECT).toArray().map((row) => row.job_id);
        order.push(`B first statement saw ${seen.join(",")}`);
      });
    });
    await Promise.all([first, second]);
    const bodyOfB = order.findIndex((step) => step.startsWith("B first statement"));
    expect(bodyOfB, JSON.stringify(order)).toBeGreaterThan(order.indexOf("A last statement"));
    expect(order[bodyOfB], JSON.stringify(order)).toBe("B first statement saw a1,a2");
  });

  it("LM-02: a body that writes two rows, awaits, then throws leaves neither row, and the caller gets the error", async () => {
    const stub = freshObject("rollback");
    const outcome = await runInDurableObject(stub, async (_instance, state) => {
      let thrown: unknown = null;
      try {
        await state.storage.transaction(async () => {
          state.storage.sql.exec(INSERT, "r1", 1);
          state.storage.sql.exec(INSERT, "r2", 2);
          await pause(20);
          throw new Error("H16 rollback probe");
        });
      } catch (err) {
        thrown = err;
      }
      const left = state.storage.sql.exec<{ job_id: string }>(SELECT).toArray().map((row) => row.job_id);
      return { message: thrown instanceof Error ? thrown.message : String(thrown), left };
    });
    expect(outcome).toEqual({ message: "H16 rollback probe", left: [] });
  });
});
