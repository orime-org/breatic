// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a Durable Object writes its completion messages (inner#2072 design 4.5,
 * state table F2). A state change is stored with its write sequence and its
 * message body under one storage key, apart from the object's record, before
 * the write is tried; a write that fails stays due and the object schedules a
 * retry, which rewrites the latest body under the same sequence so the outbox
 * keeps one copy. The third failed write of one message gives it up.
 *
 * Every platform: a source's state and the outbox never commit together. A
 * Durable Object keeps the announcement in its own storage; on another
 * platform a source keeps it beside its state in the same local transaction and writes it once
 * that commits, through `retryAnnouncement` (inner#2181 design 4.5).
 */

import {
  NOT_ANNOUNCED,
  completionDedupeKey,
  transitionAnnouncement,
  type AnnounceEvent,
  type AnnounceState,
} from "@ingest/completions/announcer.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import type { Outbox } from "@ingest/platform/types.js";
import { announce, type Announcement } from "@ingest/workflows/announce.js";

/** The storage an object announces from. */
export interface AnnounceStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

/** What one source keeps about its latest message. */
interface StoredAnnouncement {
  state: AnnounceState;
  body: Announcement["body"] | null;
  retentionMs?: number;
}

/** How long a failed write waits before it is tried again, in seconds. */
export const ANNOUNCE_RETRY_SECONDS = 5;

/**
 * The storage key a source's announcement lives under.
 * @param scope - Empty for a one-job object, the request id for a request of
 *   a many-request object.
 * @returns The key.
 */
function keyFor(scope: string): string {
  return scope === "" ? "announce" : `announce:${scope}`;
}

/**
 * Apply an event and carry out its write.
 * @param storage - The object's storage.
 * @param outbox - The outboxes the message goes to.
 * @param about - The source and the stored announcement key.
 * @param about.source - The source id the dedupe key names.
 * @param about.scope - The request id, or empty.
 * @param event - What happened.
 * @param fresh - The new body and retention, for a change.
 * @returns True when nothing is left due; false when the caller must schedule a retry.
 */
async function step(
  storage: AnnounceStorage,
  outbox: Outbox,
  about: { source: string; scope: string },
  event: AnnounceEvent,
  fresh?: { body: Announcement["body"]; retentionMs?: number },
): Promise<boolean> {
  const key = keyFor(about.scope);
  const stored = (await storage.get<StoredAnnouncement>(key)) ?? { state: NOT_ANNOUNCED, body: null };
  const next = transitionAnnouncement(stored.state, event);
  const record: StoredAnnouncement = fresh === undefined ? { ...stored, state: next.state } : { state: next.state, ...fresh };
  await storage.put(key, record);
  const write = next.effects.find((effect) => effect.type === "write");
  if (write === undefined || write.type !== "write" || record.body === null) return next.state.phase !== "due";
  let outcome: "written" | "writeFailed" = "written";
  try {
    await announce(outbox, {
      dedupeKey: completionDedupeKey(about.source, write.seq),
      body: record.body,
      ...(record.retentionMs !== undefined && { retentionMs: record.retentionMs }),
    });
  } catch (err) {
    noteFailure("ingest_completion_write_failed", { source: about.source, scope: about.scope, seq: write.seq }, err);
    outcome = "writeFailed";
  }
  // Another change may have been stored while the outbox call was out; the
  // outcome applies to what is stored now, whose sequence turns a stale one away.
  const current = (await storage.get<StoredAnnouncement>(key)) ?? record;
  const settled = transitionAnnouncement(current.state, { type: outcome, seq: write.seq });
  await storage.put(key, { ...current, state: settled.state });
  if (settled.effects.some((effect) => effect.type === "abandon")) {
    noteFailure("ingest_completion_write_abandoned", { source: about.source, scope: about.scope, seq: write.seq });
  }
  return settled.state.phase !== "due";
}

/**
 * Record a state change and write its message.
 * @param storage - The object's storage.
 * @param outbox - The outboxes the message goes to.
 * @param about - The source and the scope its announcement is kept under.
 * @param about.source - The source id.
 * @param about.scope - The request id, or empty.
 * @param message - The body and how long the outbox keeps it.
 * @param message.body - The message body.
 * @param message.retentionMs - The retention.
 * @returns True when written or given up; false when the caller must schedule a retry.
 */
export function announceChange(
  storage: AnnounceStorage,
  outbox: Outbox,
  about: { source: string; scope: string },
  message: { body: Announcement["body"]; retentionMs?: number },
): Promise<boolean> {
  return step(storage, outbox, about, { type: "changed" }, message);
}

/**
 * Try a due write again.
 * @param storage - The object's storage.
 * @param outbox - The outboxes the message goes to.
 * @param about - The source and the scope.
 * @param about.source - The source id.
 * @param about.scope - The request id, or empty.
 * @returns True when nothing is left due; false when the caller must schedule another retry.
 */
export function retryAnnouncement(
  storage: AnnounceStorage,
  outbox: Outbox,
  about: { source: string; scope: string },
): Promise<boolean> {
  return step(storage, outbox, about, { type: "retryDue" });
}

/**
 * Delete what a scope keeps about its announcement, once the work it announced
 * is itself deleted.
 * @param storage - The object's storage.
 * @param scope - The request id.
 * @returns Nothing, once it is deleted.
 */
export async function forgetAnnouncement(storage: Pick<DurableObjectStorage, "delete">, scope: string): Promise<void> {
  await storage.delete(keyFor(scope));
}
