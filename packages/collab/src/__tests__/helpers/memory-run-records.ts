// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Core's run-once records kept in memory, for collab cases that run without Redis (inner#2291 design 4.7).
 *
 * Holds the record rules core's Redis scripts hold, minus the lease clock: the first claim of a caller's request id
 * runs, a repeat while it runs is told so, a repeat after it finished gets the stored answer, and the same id with
 * other content is a mismatch. The real records are pinned against Redis in
 * `packages/server/src/middleware/__tests__/run-once-records.integration.test.ts`.
 */

import { randomUUID } from "node:crypto";
import type { RunClaim, RunContext, RunRecords } from "@breatic/core";

/** One kept record. */
type Kept =
  | { state: "running"; fingerprint: string; owner: string }
  | { state: "done"; fingerprint: string; answer: Record<string, unknown> };

/** The records, and every claim made of them. */
export interface MemoryRunRecords extends RunRecords {
  /** Each claim's context, in order. */
  readonly claims: RunContext[];
}

/**
 * Fresh, empty records.
 * @returns The records.
 */
export function memoryRunRecords(): MemoryRunRecords {
  const kept = new Map<string, Kept>();
  const claims: RunContext[] = [];
  /**
   * The record's key.
   * @param ctx - Who and which request.
   * @returns The key.
   */
  const keyOf = (ctx: RunContext): string => `${ctx.userId}:${ctx.scope}:${ctx.key}`;
  return {
    claims,
    claim: async (ctx: RunContext, fingerprint: string): Promise<RunClaim> => {
      claims.push(ctx);
      const record = kept.get(keyOf(ctx));
      if (record === undefined) {
        const owner = randomUUID();
        kept.set(keyOf(ctx), { state: "running", fingerprint, owner });
        return { state: "claimed", owner };
      }
      if (record.fingerprint !== fingerprint) return { state: "mismatch" };
      return record.state === "running" ? { state: "running" } : { state: "done", answer: record.answer };
    },
    keepLease: () => ({ stop: async (): Promise<void> => undefined }),
    finish: async (ctx: RunContext, owner: string, fingerprint: string, answer: Record<string, unknown>): Promise<boolean> => {
      const record = kept.get(keyOf(ctx));
      if (record?.state === "running" && record.owner === owner) kept.set(keyOf(ctx), { state: "done", fingerprint, answer });
      return true;
    },
  };
}
