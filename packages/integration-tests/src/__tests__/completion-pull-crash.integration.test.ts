// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A worker that dies between registering an upload and acknowledging its
 * completion message registers it once (inner#2072 design 4.1, 4.2 "直接登记类",
 * 5.2 F1, 5.6 F5, 5.10 F9; acceptance 6, 7, 9; verification row 9).
 *
 * The worker service's pull loop leases an `upload_finished` message from the
 * shared outbox and registers it through `settleMeasuredUpload`. If the
 * process is killed after the registration but before the acknowledgement,
 * the outbox hands the same message out again once the lease runs out
 * (`attempts + 1`); the restarted loop registers by storage key, finds the
 * grant already registered, and acknowledges. Exactly one asset row and one
 * consumed grant, however many times the process dies before acknowledging.
 */

import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import fc from "fast-check";
import postgres from "postgres";
import { initCore, loadLocales } from "@breatic/core";
import { uploadGrantService } from "@breatic/domain";
import { startCompletionPullLoop } from "@worker/completions/pull-loop.js";
import { routeCompletion } from "@worker/completions/route-completion.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/** Longer than any lease the loop asks for, so one clock jump expires it. */
const LEASE_EXPIRY_MS = 24 * 3_600_000;

/** One stored message of the in-memory outbox. */
interface Stored {
  id: string;
  body: unknown;
  attempts: number;
  leaseId: string | null;
  leaseUntil: number;
}

/**
 * An in-memory `CompletionOutbox` with the F1 lease rules: a pull leases
 * pending messages and bumps `attempts`; only the current lease id
 * acknowledges; an expired lease makes the message pending again.
 */
class FakeOutbox {
  readonly stored: Stored[] = [];
  now = 1_800_000_000_000;

  /**
   * Append one message.
   * @param body - The message body.
   */
  append(body: unknown): void {
    this.stored.push({ id: crypto.randomUUID(), body, attempts: 0, leaseId: null, leaseUntil: 0 });
  }

  /**
   * Lease pending messages.
   * @param request - The pull request.
   * @param request.batch_size - How many at most.
   * @param request.visibility_timeout_ms - The lease length.
   * @returns The leased entries.
   */
  pull(request: { batch_size: number; visibility_timeout_ms: number }): { messages: Array<{ lease_id: string; id: string; timestamp_ms: number; attempts: number; body: unknown }> } {
    const free = this.stored.filter((m) => m.leaseId === null || m.leaseUntil <= this.now).slice(0, request.batch_size);
    return {
      messages: free.map((m) => {
        m.leaseId = crypto.randomUUID();
        m.leaseUntil = this.now + request.visibility_timeout_ms;
        m.attempts += 1;
        return { lease_id: m.leaseId, id: m.id, timestamp_ms: this.now, attempts: m.attempts, body: m.body };
      }),
    };
  }

  /**
   * Acknowledge by current lease id; stale ids are ignored.
   * @param request - The ack request.
   * @param request.acks - The leases to acknowledge.
   */
  ack(request: { acks: Array<{ lease_id: string }> }): void {
    for (const { lease_id } of request.acks) {
      const index = this.stored.findIndex((m) => m.leaseId === lease_id && m.leaseUntil > this.now);
      if (index >= 0) this.stored.splice(index, 1);
    }
  }
}

/**
 * Run one worker process's pull loop against the outbox until it has handled
 * one batch, then stop it. A killed process's acknowledgement never reaches
 * the outbox.
 * @param outbox - The outbox.
 * @param killedBeforeAck - Whether this process dies before its ack lands.
 * @returns Once the batch has been handled and the loop has stopped.
 */
async function runProcess(outbox: FakeOutbox, killedBeforeAck: boolean): Promise<void> {
  const ack = vi.fn(async (request: { acks: Array<{ lease_id: string }> }) => {
    if (!killedBeforeAck) outbox.ack(request);
  });
  const client = {
    pull: async (request: { outbox: string; batch_size: number; visibility_timeout_ms: number }, signal?: AbortSignal) => {
      expect(request.outbox).toBe("completions");
      const answer = outbox.pull(request);
      if (answer.messages.length > 0) return answer;
      // A long poll with nothing to hand out: hang until the loop is stopped.
      return new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    },
    ack,
  };
  const loop = startCompletionPullLoop({
    client,
    route: (body: unknown) => routeCompletion(body, { getJob: async () => undefined, enqueueSettlement: async () => undefined }),
  });
  await vi.waitFor(() => expect(ack).toHaveBeenCalledTimes(1), { timeout: 30_000 });
  await loop.stop();
}

let seq = 0;

/**
 * A user, studio and project, and an open upload grant in it.
 * @returns The grant's storage key.
 */
async function openGrant(): Promise<string> {
  seq += 1;
  const tag = `${Date.now()}-${seq}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`cpc-${tag}@example.com`}, true) RETURNING id`;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${user!.id}, ${`cpc-s-${tag}`}, 'personal', 'Personal') RETURNING id`;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')`;
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studio!.id}, ${user!.id}, 'P', ${`cpc-p-${tag}`}) RETURNING id`;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${project!.id}, ${user!.id}, 'owner', null)`;
  const { key } = await uploadGrantService.issueUploadGrant({
    projectId: project!.id,
    actingUserId: user!.id,
    declaredSize: 4096,
    taskType: "image",
    ext: ".png",
    expiresAt: new Date(Date.now() + 3_600_000),
    context: { filename: "shot.png" },
  });
  return key;
}

/**
 * The upload-finished message up_ writes for a stored object.
 * @param storageKey - The object.
 * @param sha256 - Its hash.
 * @returns The message body.
 */
function uploadFinished(storageKey: string, sha256: string): Record<string, unknown> {
  return {
    kind: "upload_finished",
    objectId: storageKey,
    source: `up_${"0".repeat(40)}`,
    status: "done",
    report: {
      storageKey,
      sha256,
      sizeBytes: 4096,
      contentType: "image/png",
      width: 64,
      height: 64,
      durationSeconds: null,
      cover: null,
      upright: null,
    },
  };
}

/**
 * How many asset rows and consumed grants the upload left.
 * @param storageKey - The upload.
 * @param sha256 - Its hash.
 * @returns The counts.
 */
async function registrations(storageKey: string, sha256: string): Promise<{ assets: number; consumed: boolean }> {
  const assets = await sql<{ n: string }[]>`SELECT count(*) AS n FROM studio_assets WHERE content_hash = ${sha256}`;
  const grant = await sql<{ consumed: boolean }[]>`SELECT consumed_at IS NOT NULL AS consumed FROM upload_grants WHERE storage_key = ${storageKey}`;
  return { assets: Number(assets[0]!.n), consumed: grant[0]?.consumed ?? false };
}

describe("a worker killed after registering and before acknowledging", () => {
  it("registers the upload once when the restarted loop gets the same message again", async () => {
    const outbox = new FakeOutbox();
    const key = await openGrant();
    const sha = crypto.randomBytes(32).toString("hex");
    outbox.append(uploadFinished(key, sha));

    await runProcess(outbox, true);
    expect(await registrations(key, sha)).toEqual({ assets: 1, consumed: true });
    expect(outbox.stored).toHaveLength(1);

    outbox.now += LEASE_EXPIRY_MS;
    await runProcess(outbox, false);

    expect(await registrations(key, sha)).toEqual({ assets: 1, consumed: true });
    expect(outbox.stored).toHaveLength(0);
  });

  it("registers exactly once for any number of deaths before the acknowledgement (property)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 3 }), async (deaths) => {
        const outbox = new FakeOutbox();
        const key = await openGrant();
        const sha = crypto.randomBytes(32).toString("hex");
        outbox.append(uploadFinished(key, sha));

        for (let i = 0; i < deaths; i += 1) {
          await runProcess(outbox, true);
          outbox.now += LEASE_EXPIRY_MS;
        }
        await runProcess(outbox, false);

        expect(await registrations(key, sha)).toEqual({ assets: 1, consumed: true });
        expect(outbox.stored).toHaveLength(0);
      }),
      { numRuns: 6 },
    );
  });
});
