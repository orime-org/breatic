// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The completion messages of a long-media job (inner#2072 design 4.5): the probe
 * accepted or failed, each segment measured, oversize, fatal or transient,
 * the container stopped, and the job's end. The job store changes in many
 * places, so the object compares a fingerprint of the job after every store
 * call and writes a message whenever it moved; the waiting task (or Agent
 * turn) wakes and runs one round of its own, reading the job as it stands.
 */

import type { CompletionWaiter } from "@breatic/shared";
import type { CompletionsEnv } from "@ingest/completions/routes.js";
import { announceChange, retryAnnouncement, type AnnounceStorage } from "@ingest/completions/source-announcer.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";

/** Where a job's messages go, as its submitter named it. */
export interface LongMediaDelivery {
  waiter: CompletionWaiter;
  /** How long the outbox keeps a message unacknowledged. */
  retentionMs?: number;
}

/** What a message is computed from. */
export interface LongMediaFacts {
  jobId: string;
  phase: string;
  activeContainer: boolean;
  /** Changes whenever anything the waiter acts on changes. */
  fingerprint: string;
  delivery: LongMediaDelivery | null;
}

/** The last state a message was written for. */
interface LastAnnounced {
  fingerprint: string;
  activeContainer: boolean;
}

const LAST = "announce:last";
const TERMINAL = new Set(["done", "failed", "cancelled", "expired"]);

/**
 * Writes a long-media job's messages. Calls are serialized, so two changes in
 * quick succession compare against each other in order.
 */
export class LongMediaAnnouncer {
  private chain: Promise<void> = Promise.resolve();

  /**
   * @param ctx - The object's state.
   * @param env - The bindings.
   * @param source - The source id messages carry (the object's id).
   * @param facts - Reads the job as it stands, or null without one.
   * @param scheduleRetry - Schedules {@link LongMediaAnnouncer.retry} after a failed write.
   */
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Pick<CompletionsEnv, "COMPLETIONS">,
    private readonly source: string,
    private readonly facts: () => Promise<LongMediaFacts | null>,
    private readonly scheduleRetry: () => Promise<void>,
  ) {}

  /**
   * Compare the job with what was last written, after a store call. The
   * store is asynchronous, so the caller waits for the comparison and its
   * write: otherwise the object answers, takes the next request and moves on
   * before this change's message is stored.
   * @returns Once the comparison and any write are done; never rejects.
   */
  poke(): Promise<void> {
    this.chain = this.chain.then(() => this.flush()).catch((err: unknown) => {
      noteFailure("ingest_long_media_announce_failed", { source: this.source }, err);
    });
    this.ctx.waitUntil(this.chain);
    return this.chain;
  }

  /**
   * Try a failed write again.
   * @returns Nothing.
   */
  async retry(): Promise<void> {
    const settled = await retryAnnouncement(this.storage(), cloudflareOutbox(this.env), { source: this.source, scope: "" });
    if (!settled) await this.scheduleRetry();
  }

  /**
   * Write a message when the job moved since the last one.
   * @returns Nothing.
   */
  private async flush(): Promise<void> {
    const facts = await this.facts();
    if (facts === null || facts.delivery === null) return;
    const last = await this.ctx.storage.get<LastAnnounced>(LAST);
    if (last?.fingerprint === facts.fingerprint) return;
    await this.ctx.storage.put(LAST, { fingerprint: facts.fingerprint, activeContainer: facts.activeContainer });
    const status = TERMINAL.has(facts.phase)
      ? facts.phase
      : last?.activeContainer === true && !facts.activeContainer
        ? "stopped"
        : "progress";
    const written = await announceChange(
      this.storage(),
      cloudflareOutbox(this.env),
      { source: this.source, scope: "" },
      {
        body: {
          kind: "long_media",
          waiter: facts.delivery.waiter,
          objectId: facts.jobId,
          source: this.source,
          status,
        },
        ...(facts.delivery.retentionMs !== undefined && { retentionMs: facts.delivery.retentionMs }),
      },
    );
    if (!written) await this.scheduleRetry();
  }

  /**
   * The object's storage as the announcer uses it.
   * @returns It.
   */
  private storage(): AnnounceStorage {
    return this.ctx.storage;
  }
}

/**
 * Call `after` once each call on `store` returns, so every change through it
 * is compared; an asynchronous call settles only once `after` has.
 * @param store - The job store.
 * @param after - What to run after a call.
 * @returns The store, wrapped.
 */
export function announcingStore<T extends object>(store: T, after: () => void | Promise<void>): T {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        const result: unknown = (value as (...a: unknown[]) => unknown).apply(target, args);
        if (result instanceof Promise) {
          return result.finally(after);
        }
        void after();
        return result;
      };
    },
  });
}
