// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent read requests one container object holds (inner#2072 design 4.5, F8):
 * one record per request id beside its waiter, a completion message when it
 * ends, a deadline that fails a read still running, and deletion once its
 * result's retention ends. MediaContainer and WebReaderContainer both keep
 * theirs through this.
 */

import type { CompletionWaiter } from "@breatic/shared";
import type { CompletionsEnv } from "@ingest/completions/routes.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";
import {
  ANNOUNCE_RETRY_SECONDS,
  announceChange,
  forgetAnnouncement,
  retryAnnouncement,
} from "@ingest/completions/source-announcer.js";
import {
  transitionReadRequest,
  type ReadRequestEvent,
  type ReadRequestHolder,
  type ReadRequestRecord,
  type ReadRequestTransition,
} from "@ingest/read-request-transition.js";

/** What every read start carries. */
export interface ReadStart {
  requestId: string;
  waiter: CompletionWaiter;
  deadlineAt: number;
  /** How long the result is kept after the read ends, and the message unacknowledged. */
  retentionMs?: number;
}

/** A record as it is stored, with where its message goes. */
interface StoredRead {
  record: ReadRequestRecord;
  waiter: CompletionWaiter | null;
  retentionMs?: number;
}

/** What the holder lends this: its scheduler and its container stop. */
export interface ReadHolderHooks {
  schedule(when: Date | number, method: string, payload: { requestId: string }): Promise<unknown>;
  stopContainer(): Promise<void>;
}

/** The message kind each holder writes. */
const KIND: Record<ReadRequestHolder, "media_read" | "page_read"> = { media: "media_read", page: "page_read" };

const PREFIX = "read:";

/** The status a message carries for an ended record. */
const STATUS: Partial<Record<ReadRequestRecord["state"], string>> = {
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
};

/**
 * One container object's read requests.
 */
export class ReadRequests {
  /**
   * @param ctx - The object's state.
   * @param env - The bindings.
   * @param holder - Which kind of object holds them.
   * @param hooks - The holder's scheduler and container stop.
   */
  constructor(
    private readonly ctx: DurableObjectState<unknown>,
    private readonly env: Pick<CompletionsEnv, "COMPLETIONS">,
    private readonly holder: ReadRequestHolder,
    private readonly hooks: ReadHolderHooks,
  ) {}

  /**
   * Take a start.
   * @param start - The request id, waiter, deadline and retention.
   * @returns The transition: `startContainer` among its effects when the read is to run.
   */
  async start(start: ReadStart): Promise<ReadRequestTransition> {
    return this.apply(start.requestId, { type: "start", requestId: start.requestId, deadlineAt: start.deadlineAt }, start);
  }

  /**
   * Take a cancel; one that comes before its request is kept until the deadline.
   * @param requestId - The request.
   * @param deadlineAt - Its deadline, for a cancel that comes first.
   * @returns The transition.
   */
  async cancel(requestId: string, deadlineAt: number): Promise<ReadRequestTransition> {
    return this.apply(requestId, { type: "cancel", requestId, deadlineAt });
  }

  /**
   * Apply an event to one request, store the result and carry out its effects.
   * @param requestId - The request.
   * @param event - What happened.
   * @param start - The start, when the event is one.
   * @returns The transition.
   */
  async apply(requestId: string, event: ReadRequestEvent, start?: ReadStart): Promise<ReadRequestTransition> {
    const key = `${PREFIX}${requestId}`;
    const stored = (await this.ctx.storage.get<StoredRead>(key)) ?? null;
    const next = transitionReadRequest(stored?.record ?? null, event, Date.now(), this.holder);
    if (next.refused) return next;
    const waiter = start?.waiter ?? stored?.waiter ?? null;
    const retentionMs = start?.retentionMs ?? stored?.retentionMs;
    if (next.record === null) {
      if (stored !== null) {
        await this.ctx.storage.delete(key);
        await forgetAnnouncement(this.ctx.storage, requestId);
      }
    } else {
      await this.ctx.storage.put(key, { record: next.record, waiter, ...(retentionMs !== undefined && { retentionMs }) });
    }
    if (next.record !== null && stored === null) {
      // A request, or a cancel kept until the request's deadline.
      await this.hooks.schedule(new Date(next.record.deadlineAt), "readDeadline", { requestId });
    }
    if (next.effects.includes("stopContainer")) await this.hooks.stopContainer();
    if (next.effects.includes("announce") && next.record !== null) {
      await this.announce(next.record, waiter, retentionMs);
      if (retentionMs !== undefined) {
        await this.hooks.schedule(new Date(Date.now() + retentionMs), "readRetention", { requestId });
      }
    }
    return next;
  }

  /**
   * One request's record.
   * @param requestId - The request.
   * @returns It, or null when none is held.
   */
  async result(requestId: string): Promise<ReadRequestRecord | null> {
    return (await this.ctx.storage.get<StoredRead>(`${PREFIX}${requestId}`))?.record ?? null;
  }

  /**
   * Fail every request a previous run of this object left running: nothing is
   * reading for them any more (design 4.5, the object restarting).
   * @returns Nothing.
   */
  async failInterrupted(): Promise<void> {
    const held = await this.ctx.storage.list<StoredRead>({ prefix: PREFIX });
    for (const [, stored] of held) {
      if (stored.record.state === "running") await this.apply(stored.record.requestId, { type: "restarted" });
    }
  }

  /**
   * Try a failed message write again.
   * @param requestId - The request.
   * @returns Nothing.
   */
  async retryAnnounce(requestId: string): Promise<void> {
    const settled = await retryAnnouncement(this.ctx.storage, cloudflareOutbox(this.env), { source: this.source(requestId), scope: requestId });
    if (!settled) await this.hooks.schedule(ANNOUNCE_RETRY_SECONDS * 1_000 + Date.now(), "readAnnounceRetry", { requestId });
  }

  /**
   * Write a request's message.
   * @param record - The ended request.
   * @param waiter - Who it is for.
   * @param retentionMs - How long the outbox keeps it.
   * @returns Nothing.
   */
  private async announce(record: ReadRequestRecord, waiter: CompletionWaiter | null, retentionMs: number | undefined): Promise<void> {
    if (waiter === null) return;
    const written = await announceChange(
      this.ctx.storage,
      cloudflareOutbox(this.env),
      { source: this.source(record.requestId), scope: record.requestId },
      {
        body: {
          kind: KIND[this.holder],
          waiter,
          objectId: record.requestId,
          source: this.source(record.requestId),
          status: STATUS[record.state] ?? "failed",
          ...(record.failure !== null && { reason: record.failure }),
        },
        ...(retentionMs !== undefined && { retentionMs }),
      },
    );
    if (!written) {
      await this.hooks.schedule(new Date(Date.now() + ANNOUNCE_RETRY_SECONDS * 1_000), "readAnnounceRetry", {
        requestId: record.requestId,
      });
    }
  }

  /**
   * The source id a request's messages carry: the object and the request.
   * @param requestId - The request.
   * @returns The source id.
   */
  private source(requestId: string): string {
    return `${this.ctx.id.toString()}:${requestId}`;
  }
}
