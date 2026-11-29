// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The completion outbox (inner#2072 design 4.1, state table F1).
 *
 * One Durable Object class holds the completion messages this Worker's
 * sources write. The worker service pulls the shared instance
 * (`idFromName("completions")`); each server process pulls its own inbox
 * (`idFromName("completions:server:<process id>")`). Sources append through
 * RPC; our services lease, acknowledge and retry through the routes in
 * `routes.ts`, with the semantics of a Cloudflare Queues pull consumer: a
 * leased message stays out of other pulls until its visibility timeout, an
 * acknowledgement or retry counts only under the current lease, and a message
 * stays until it is acknowledged.
 *
 * A message nobody will pull any more (the inbox of a server process that has
 * exited) is deleted once it is older than the retention its source wrote it
 * with; an alarm does that without anyone calling in, and reports a message
 * the shared outbox lost that way.
 */

import { DurableObject } from "cloudflare:workers";

import type { LeasedCompletion } from "@shared/upload/completion.js";
import { SHARED_COMPLETION_OUTBOX } from "@shared/upload/completion-waiter.js";

import { noteFailure } from "@ingest/error-monitoring.js";

/** The bindings the outbox reads: its own namespace, to recognise the shared outbox. */
interface OutboxEnv {
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
}

/** One acknowledged lease, or a lease to put back after a delay. */
export interface CompletionAcks {
  acks: readonly { lease_id: string }[];
  retries: readonly { lease_id: string; delay_ms: number }[];
}

/** What a lease asks for. */
export interface CompletionLease {
  batchSize: number;
  visibilityTimeoutMs: number;
  waitMs: number;
}

/** A stored row as SQLite answers it. */
interface MessageRow extends Record<string, SqlStorageValue> {
  seq: number;
  body: string;
  created_at: number;
  attempts: number;
}

/**
 * The completion outbox Durable Object. Its storage is the object's SQLite
 * database: `messages(seq, dedupe_key UNIQUE, body, created_at, lease_id,
 * lease_until, attempts, expires_at)`.
 */
export class CompletionOutbox extends DurableObject<OutboxEnv> {
  /** Pulls waiting for a message; each is woken when one is appended. */
  private readonly waiters = new Set<() => void>();

  /**
   * Create the table on first use.
   * @param ctx - The object's state.
   * @param env - The Worker's bindings.
   */
  constructor(ctx: DurableObjectState, env: OutboxEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        dedupe_key TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        lease_id TEXT,
        lease_until INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER
      )`,
    );
  }

  /**
   * Append one message. A key whose message still stands keeps the first
   * one written, so a source that writes the same change again adds nothing.
   * @param dedupeKey - The source and its write sequence.
   * @param body - The message body.
   * @param retentionMs - How long the message is kept if nobody acknowledges
   *   it; without one it is kept until it is acknowledged.
   * @returns Nothing, once the message is stored.
   */
  async append(dedupeKey: string, body: unknown, retentionMs?: number): Promise<void> {
    const now = Date.now();
    const expiresAt = retentionMs === undefined ? null : now + retentionMs;
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (dedupe_key, body, created_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING",
      dedupeKey,
      JSON.stringify(body),
      now,
      expiresAt,
    );
    if (expiresAt !== null) await this.armAlarm();
    for (const wake of this.waiters) wake();
  }

  /**
   * Lease up to `batchSize` messages, holding an empty pull up to `waitMs`.
   * A held pull wakes when a message is appended or when a message already
   * stored becomes visible again (its lease or retry delay ran out).
   * @param lease - The batch size, visibility timeout and wait.
   * @returns The leased messages, oldest first.
   */
  async pull(lease: CompletionLease): Promise<LeasedCompletion[]> {
    const until = Date.now() + lease.waitMs;
    for (;;) {
      const leased = this.leaseNow(lease.batchSize, lease.visibilityTimeoutMs);
      const now = Date.now();
      if (leased.length > 0 || until <= now) return leased;
      const visibleAt = this.nextVisibleAt();
      await this.waitForAppend(Math.min(until, visibleAt ?? until) - now);
    }
  }

  /**
   * Acknowledge and retry under current leases; a lease that is no longer
   * current changes nothing.
   * @param request - The acknowledged and retried leases.
   * @returns How many leases were not current.
   */
  async ack(request: CompletionAcks): Promise<number> {
    const now = Date.now();
    let stale = 0;
    for (const { lease_id } of request.acks) {
      const removed = this.ctx.storage.sql.exec("DELETE FROM messages WHERE lease_id = ?", lease_id).rowsWritten;
      if (removed === 0) stale += 1;
    }
    for (const { lease_id, delay_ms } of request.retries) {
      const updated = this.ctx.storage.sql.exec(
        "UPDATE messages SET lease_id = NULL, lease_until = ? WHERE lease_id = ?",
        now + delay_ms,
        lease_id,
      ).rowsWritten;
      if (updated === 0) stale += 1;
    }
    return stale;
  }

  /**
   * Delete the messages past their own retention, then set the alarm for the
   * next one. A server inbox expiring is the normal end of a process that
   * exited; the shared outbox still holding a message at expiry means the
   * worker service never took it, which is reported with each message's kind
   * and object.
   * @returns Nothing.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    if (this.isSharedOutbox()) {
      const messages = this.ctx.storage.sql
        .exec<{ kind: string | null; objectId: string | null }>(
          "SELECT json_extract(body, '$.kind') AS kind, json_extract(body, '$.objectId') AS objectId FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? ORDER BY seq",
          now,
        )
        .toArray();
      if (messages.length > 0) noteFailure("ingest_completion_expired_unacked", { count: messages.length, messages });
    }
    this.ctx.storage.sql.exec("DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?", now);
    await this.armAlarm();
  }

  /**
   * Whether this object is the shared outbox the worker service pulls. The
   * object's own name is not readable inside it on every runtime, so its id is
   * compared with the shared outbox's.
   * @returns True for the shared outbox.
   */
  private isSharedOutbox(): boolean {
    return this.ctx.id.equals(this.env.COMPLETIONS.idFromName(SHARED_COMPLETION_OUTBOX));
  }

  /**
   * Point the alarm at the earliest retention still standing, or clear it.
   * @returns Nothing.
   */
  private async armAlarm(): Promise<void> {
    const next = this.ctx.storage.sql
      .exec<{ next: number | null }>("SELECT MIN(expires_at) AS next FROM messages WHERE expires_at IS NOT NULL")
      .one().next;
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  /**
   * Lease what is available now.
   * @param batchSize - At most this many.
   * @param visibilityTimeoutMs - How long they stay out of other pulls.
   * @returns The leased messages.
   */
  private leaseNow(batchSize: number, visibilityTimeoutMs: number): LeasedCompletion[] {
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec<MessageRow>(
        "SELECT seq, body, created_at, attempts FROM messages WHERE lease_until IS NULL OR lease_until <= ? ORDER BY seq LIMIT ?",
        now,
        batchSize,
      )
      .toArray();
    return rows.map((row) => {
      const leaseId = crypto.randomUUID();
      this.ctx.storage.sql.exec(
        "UPDATE messages SET lease_id = ?, lease_until = ?, attempts = attempts + 1 WHERE seq = ?",
        leaseId,
        now + visibilityTimeoutMs,
        row.seq,
      );
      return {
        lease_id: leaseId,
        id: String(row.seq),
        timestamp_ms: row.created_at,
        attempts: row.attempts + 1,
        body: JSON.parse(row.body) as unknown,
      };
    });
  }

  /**
   * When the earliest message held out of pulls becomes visible again.
   * @returns The instant, or null when no message is held out.
   */
  private nextVisibleAt(): number | null {
    return this.ctx.storage.sql
      .exec<{ next: number | null }>("SELECT MIN(lease_until) AS next FROM messages WHERE lease_until IS NOT NULL")
      .one().next;
  }

  /**
   * Wait for the next append, or until the time runs out.
   * @param ms - The most to wait.
   * @returns Nothing, once either happens.
   */
  private waitForAppend(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }
}
