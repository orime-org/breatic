// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `Outbox` contract (inner#2181 design 4.5; inner#2072 design 5.2, state
 * table F1; test spec section 4, rows marked `契约`). One case per F1 cell
 * that can happen; the cells F1 marks impossible get no case (OB-26). Run on
 * Cloudflare against the `CompletionOutbox` Durable Object through the
 * Worker's `POST /completions/pull` and `/completions/ack`
 * (`outbox.cloudflare.test.ts`); every other platform's outbox runs the same
 * cases. It imports only the platform interface's types, so it loads in
 * workerd and on Node alike.
 *
 * The clock is the test's: `setNow` freezes the instant every comparison the
 * outbox makes reads (Cloudflare: `Date.now()` in the object; elsewhere: the
 * clock the outbox is handed), so lease, retry and retention boundaries are
 * read to the millisecond. Cases that wait on a held pull run on the real
 * clock.
 */

import { describe, expect, it } from "vitest";

import type { LeasedCompletion } from "@shared/upload/completion.js";

/** What one implementation's run hands the suite. */
export interface OutboxHarness {
  /** Append through the source side (`Outbox.append`). */
  append(outbox: string, dedupeKey: string, body: unknown, retentionMs?: number): Promise<void>;
  /** Lease through the pull side. */
  pull(outbox: string, lease: { batchSize: number; visibilityTimeoutMs: number; waitMs: number }): Promise<LeasedCompletion[]>;
  /**
   * Acknowledge and retry; answers how many of the leases were not current
   * (the `completion_stale_lease` count). The Cloudflare harness also checks
   * the route answered 200 `{ok: true}`.
   */
  ack(outbox: string, acks: string[], retries?: { lease_id: string; delay_ms: number }[]): Promise<number>;
  /** Freeze the outbox's clock at an instant, or null to let it run. */
  setNow(epochMs: number | null): Promise<void>;
  /** What the outbox's clock reads. */
  now(): Promise<number>;
  /** Run the retention clean-up (Cloudflare: the object's alarm; elsewhere the platform's own sweep, design 4.9). */
  sweep(outbox: string): Promise<void>;
  /** The `ingest_completion_expired_unacked` reports since the case started. */
  expiredReports(): { count: number; messages: { kind: string | null; objectId: string | null }[] }[];
  /** The shared outbox's name (`completions`). */
  sharedOutbox: string;
  /** Whether no other test writes the shared outbox while this suite runs, so counts are exact. */
  sharedOutboxIsExclusive: boolean;
  /** Whether elapsed-time bounds may be asserted (Node clock only; packages/ingest/AGENTS.md#tests). */
  timesHeldPulls: boolean;
}

/**
 * A completion body as a source writes it.
 * @param n - Tells bodies apart.
 * @returns The body.
 */
export function bodyOf(n: number): Record<string, unknown> {
  return {
    kind: "mini_tool",
    waiter: { queue: "tasks", jobId: `job-${n}` },
    objectId: `task:${n}`,
    source: `MiniToolContainerStd1:j${n}`,
    status: "done",
  };
}

/**
 * Wait real time.
 * @param ms - How long.
 * @returns Nothing.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A lease that leaves a message out of other pulls for the case's length. */
const LONG = { batchSize: 10, visibilityTimeoutMs: 30_000, waitMs: 0 };

/**
 * Run the contract against one implementation.
 * @param platform - Names the implementation in the case titles.
 * @param make - Builds the harness; called once per case, and the case ends with the clock released.
 * @returns Nothing; registers the cases.
 */
export function outboxContract(platform: string, make: () => Promise<OutboxHarness>): void {
  /**
   * A server-process inbox no other case uses.
   * @returns Its name.
   */
  const freshInbox = (): string => `completions:server:${crypto.randomUUID()}`;

  /**
   * Run a case with a harness, releasing the clock afterwards.
   * @param body - The case.
   * @returns A test function.
   */
  const withHarness = (body: (h: OutboxHarness) => Promise<void>) => async (): Promise<void> => {
    const harness = await make();
    try {
      await body(harness);
    } finally {
      await harness.setNow(null);
    }
  };

  describe(`Outbox contract on ${platform}`, () => {
    describe("absent", () => {
      it("OB-01: append makes one pending message; the next pull leases it with attempts 1, the body unchanged and a sequence id", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "7:MiniToolContainerStd1:j1", bodyOf(1));
        const [message, ...rest] = await h.pull(inbox, LONG);
        expect(rest).toEqual([]);
        expect(message?.attempts).toBe(1);
        expect(message?.body).toEqual(bodyOf(1));
        expect(message?.id).toMatch(/^\d+$/);
        expect(message?.lease_id.length).toBeGreaterThan(0);
      }));

      it("OB-02: ack under a lease never handed out is ignored and counted stale", withHarness(async (h) => {
        const inbox = freshInbox();
        await expect(h.ack(inbox, [crypto.randomUUID()])).resolves.toBe(1);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-03: retry under a lease never handed out is ignored and counted stale", withHarness(async (h) => {
        const inbox = freshInbox();
        await expect(h.ack(inbox, [], [{ lease_id: crypto.randomUUID(), delay_ms: 0 }])).resolves.toBe(1);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));
    });

    describe("pending", () => {
      it("OB-04: append under the same dedupe key keeps the one message and its first body", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "1:src-a", bodyOf(1));
        await h.append(inbox, "1:src-a", bodyOf(99));
        expect((await h.pull(inbox, LONG)).map((m) => m.body)).toEqual([bodyOf(1)]);
      }));

      it("OB-05: pull leases it under a new lease id with attempts 1, and the message is then out of pulls", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [leased] = await h.pull(inbox, LONG);
        expect(leased?.attempts).toBe(1);
        expect(typeof leased?.lease_id).toBe("string");
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-06: a lease that expired and was not handed out again still settles the message (CompletionOutbox.ack, design 4.5)", withHarness(async (h) => {
        // Test spec OB-06 expects stale = 1 here. Design 4.5 has every other
        // platform acknowledge "by the current lease_id" exactly as
        // `CompletionOutbox.ack` does, and that code keeps a lease id on
        // its row until the row is leased again, so an expired lease that
        // nobody replaced is still current. This case pins that behaviour on
        // both branches; the conflict with the test spec is reported to the
        // spec owner.
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [expired] = await h.pull(inbox, LONG);
        await h.setNow(t0 + 30_000);
        await expect(h.ack(inbox, [expired!.lease_id])).resolves.toBe(0);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-07: past its retention the clean-up deletes it, and the shared outbox reports it with count and kind/objectId", withHarness(async (h) => {
        const run = crypto.randomUUID();
        const key = `1:src-${run}`;
        const body = { ...bodyOf(1), objectId: `task:${run}` };
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(h.sharedOutbox, key, body, 60_000);
        await h.setNow(t0 + 60_000);
        await h.sweep(h.sharedOutbox);
        const reported = h.expiredReports();
        const named = reported.flatMap((r) => r.messages);
        expect(named).toContainEqual({ kind: "mini_tool", objectId: `task:${run}` });
        if (h.sharedOutboxIsExclusive) expect(reported).toEqual([{ count: 1, messages: [{ kind: "mini_tool", objectId: `task:${run}` }] }]);
        // Deleted: a pull no longer finds it, and the key can be taken again.
        const leased = await h.pull(h.sharedOutbox, { batchSize: 100, visibilityTimeoutMs: 1, waitMs: 0 });
        expect(leased.map((m) => (m.body as { objectId?: string }).objectId)).not.toContain(`task:${run}`);
      }));

      it("OB-07: a server inbox's message past its retention is deleted without a report", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1), 60_000);
        await h.setNow(t0 + 60_000);
        await h.sweep(inbox);
        expect(h.expiredReports()).toEqual([]);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-08: one millisecond before its retention ends it is kept", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1), 60_000);
        await h.setNow(t0 + 59_999);
        await h.sweep(inbox);
        expect((await h.pull(inbox, LONG)).map((m) => m.body)).toEqual([bodyOf(1)]);
      }));
    });

    describe("leased", () => {
      it("OB-09: append under the same key adds nothing and keeps the lease", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [leased] = await h.pull(inbox, LONG);
        await h.append(inbox, "1:src-a", bodyOf(2));
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
        await h.setNow(t0 + 30_000);
        const again = await h.pull(inbox, LONG);
        expect(again).toHaveLength(1);
        expect(again[0]?.id).toBe(leased?.id);
        expect(again[0]?.body).toEqual(bodyOf(1));
      }));

      it("OB-10: another pull does not hand it out while its lease stands", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        await h.pull(inbox, LONG);
        await h.setNow(t0 + 29_999);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-11: ack under the current lease removes it, not stale", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [leased] = await h.pull(inbox, LONG);
        await expect(h.ack(inbox, [leased!.lease_id])).resolves.toBe(0);
        await h.setNow(t0 + 60_000);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
      }));

      it("OB-12: retry under the current lease with 5000 ms: hidden at +4999, leased again at +5000 with attempts 2", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [leased] = await h.pull(inbox, LONG);
        await expect(h.ack(inbox, [], [{ lease_id: leased!.lease_id, delay_ms: 5_000 }])).resolves.toBe(0);
        await h.setNow(t0 + 4_999);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
        await h.setNow(t0 + 5_000);
        const [again] = await h.pull(inbox, LONG);
        expect(again?.id).toBe(leased?.id);
        expect(again?.attempts).toBe(2);
      }));

      it("OB-13: ack under an old lease after the message was leased again is stale and the new lease keeps it", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [old] = await h.pull(inbox, LONG);
        await h.setNow(t0 + 30_000);
        const [current] = await h.pull(inbox, LONG);
        expect(current?.lease_id).not.toBe(old?.lease_id);
        await expect(h.ack(inbox, [old!.lease_id])).resolves.toBe(1);
        await expect(h.pull(inbox, LONG)).resolves.toEqual([]);
        await expect(h.ack(inbox, [current!.lease_id])).resolves.toBe(0);
      }));

      it("OB-14: once its lease runs out a pull hands it back under a new lease with attempts + 1", withHarness(async (h) => {
        const inbox = freshInbox();
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [first] = await h.pull(inbox, LONG);
        await h.setNow(t0 + 30_000);
        const [second] = await h.pull(inbox, LONG);
        expect(second?.id).toBe(first?.id);
        expect(second?.lease_id).not.toBe(first?.lease_id);
        expect(second?.attempts).toBe((first?.attempts ?? 0) + 1);
      }));

      it("OB-15: past its retention a leased message is deleted too, and the shared outbox reports it", withHarness(async (h) => {
        const run = crypto.randomUUID();
        const body = { ...bodyOf(2), objectId: `task:${run}` };
        const t0 = await h.now();
        await h.setNow(t0);
        await h.append(h.sharedOutbox, `1:src-${run}`, body, 60_000);
        // Lease it far past its retention.
        let leasedOurs = false;
        for (const message of await h.pull(h.sharedOutbox, { batchSize: 100, visibilityTimeoutMs: 3_600_000, waitMs: 0 })) {
          if ((message.body as { objectId?: string }).objectId === `task:${run}`) leasedOurs = true;
        }
        expect(leasedOurs).toBe(true);
        await h.setNow(t0 + 60_000);
        await h.sweep(h.sharedOutbox);
        expect(h.expiredReports().flatMap((r) => r.messages)).toContainEqual({ kind: "mini_tool", objectId: `task:${run}` });
        await h.append(h.sharedOutbox, `1:src-${run}`, body, 60_000);
        const after = await h.pull(h.sharedOutbox, { batchSize: 100, visibilityTimeoutMs: 1, waitMs: 0 });
        // The key was free again: the row it held is gone.
        expect(after.filter((m) => (m.body as { objectId?: string }).objectId === `task:${run}`)).toHaveLength(1);
      }));
    });

    describe("gone", () => {
      it("OB-16: append under the key of an acknowledged message adds a new pending message", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "1:src-a", bodyOf(1));
        const [first] = await h.pull(inbox, LONG);
        await h.ack(inbox, [first!.lease_id]);
        await h.append(inbox, "1:src-a", bodyOf(1));
        expect((await h.pull(inbox, LONG)).map((m) => m.body)).toEqual([bodyOf(1)]);
      }));

      it("OB-17: ack or retry under the acknowledged lease is stale and changes nothing", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "1:src-a", bodyOf(1));
        await h.append(inbox, "2:src-a", bodyOf(2));
        const leased = await h.pull(inbox, { ...LONG, batchSize: 1 });
        await h.ack(inbox, [leased[0]!.lease_id]);
        await expect(h.ack(inbox, [leased[0]!.lease_id])).resolves.toBe(1);
        await expect(h.ack(inbox, [], [{ lease_id: leased[0]!.lease_id, delay_ms: 0 }])).resolves.toBe(1);
        expect((await h.pull(inbox, LONG)).map((m) => m.body)).toEqual([bodyOf(2)]);
      }));
    });

    describe("held pulls (real clock)", () => {
      /**
       * Where elapsed time may not be asserted, a held pull is raced against
       * five seconds instead: a pull only its own wait would end loses.
       * @param h - The harness.
       * @param waiting - The held pull.
       * @returns The bodies, or "still holding".
       */
      const answerOf = async (h: OutboxHarness, waiting: Promise<LeasedCompletion[]>): Promise<unknown[] | "still holding"> => {
        const answer = await (h.timesHeldPulls ? waiting : Promise.race([waiting, sleep(5_000).then(() => "still holding" as const)]));
        return answer === "still holding" ? answer : answer.map((m) => m.body);
      };

      it("OB-21: an empty pull held 2000 ms answers with a message appended at 500 ms, without waiting out its time", withHarness(async (h) => {
        const inbox = freshInbox();
        const started = Date.now();
        const waiting = h.pull(inbox, { batchSize: 10, visibilityTimeoutMs: 30_000, waitMs: h.timesHeldPulls ? 2_000 : 20_000 });
        await sleep(500);
        await h.append(inbox, "1:src-a", bodyOf(1));
        await expect(answerOf(h, waiting)).resolves.toEqual([bodyOf(1)]);
        if (h.timesHeldPulls) expect(Date.now() - started).toBeLessThan(1_000);
      }));

      it("OB-22: an empty pull held 1000 ms with nothing written answers no messages after about that time", withHarness(async (h) => {
        const inbox = freshInbox();
        const started = Date.now();
        await expect(h.pull(inbox, { batchSize: 10, visibilityTimeoutMs: 30_000, waitMs: 1_000 })).resolves.toEqual([]);
        if (h.timesHeldPulls) {
          const held = Date.now() - started;
          expect(held).toBeGreaterThanOrEqual(950);
          expect(held).toBeLessThan(2_000);
        }
      }));

      it("OB-23: a pull held 2000 ms answers with a message whose lease runs out at 300 ms, without waiting out its time", withHarness(async (h) => {
        const inbox = freshInbox();
        await h.append(inbox, "1:src-a", bodyOf(1));
        await h.pull(inbox, { batchSize: 10, visibilityTimeoutMs: 300, waitMs: 0 });
        const started = Date.now();
        const waiting = h.pull(inbox, { batchSize: 10, visibilityTimeoutMs: 30_000, waitMs: h.timesHeldPulls ? 2_000 : 20_000 });
        await expect(answerOf(h, waiting)).resolves.toEqual([bodyOf(1)]);
        if (h.timesHeldPulls) expect(Date.now() - started).toBeLessThan(1_500);
      }));
    });
  });
}
