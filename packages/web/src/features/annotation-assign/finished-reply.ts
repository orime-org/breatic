// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing "My Agent has finished" on an assigned annotation (inner#2413
 * design 3.4 steps 4 and 5, 3.8). The assigner may be anywhere by then, so the
 * annotation's Space document is connected for the write and let go after it.
 */
import type { ChatAttachedChip } from '@breatic/shared';

import { acquireDocProvider, readDocFacts, releaseDocProvider, subscribeDocProvider } from '@web/data/yjs/collab-socket';
import { getDoc } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import { annotationDocName, assignedSnapshot, postAssignmentReply, replyableThread } from '@web/features/annotation-assign/assignment-reply';

/** Assignments this page has written, or skipped, a finished reply for. */
const handled = new Set<string>();

/**
 * Whether this page has written, or skipped, an assignment's finished reply.
 * @param messageId - The assigning message.
 * @returns True once it has.
 */
export function finishedHandled(messageId: string): boolean {
  return handled.has(messageId);
}

/**
 * Wait until a document has synced once, or its connection is refused.
 * @param name - The document.
 * @param provider - Its provider.
 * @param provider.on - Listen for an event.
 * @param provider.off - Stop listening.
 * @returns Whether it synced.
 */
function synced(name: string, provider: { on: (e: string, cb: () => void) => void; off: (e: string, cb: () => void) => void }): Promise<boolean> {
  return new Promise((resolve) => {
    /**
     * Settle once.
     * @param ok - Whether it synced.
     */
    const done = (ok: boolean): void => {
      provider.off('synced', onSynced);
      unsubscribe();
      resolve(ok);
    };
    /**
     * The handshake finished.
     * @returns Nothing.
     */
    const onSynced = (): void => done(true);
    /** Re-read the connection's facts. */
    const check = (): void => {
      const facts = readDocFacts(name);
      if (facts.hasEverSynced) done(true);
      else if (facts.authFailure !== null || facts.sessionEnded) done(false);
    };
    provider.on('synced', onSynced);
    const unsubscribe = subscribeDocProvider(name, check);
    check();
  });
}

/** One assignment found finished. */
export interface FinishedReply {
  projectId: string;
  conversationId: string;
  messageId: string;
  chip: ChatAttachedChip;
}

/**
 * Write one assignment's finished reply once on this page; an annotation that
 * is gone, locked or resolved is skipped without a word.
 * @param finished - The assignment.
 * @returns Once the reply landed, failed or was skipped.
 */
export async function writeFinishedReply(finished: FinishedReply): Promise<void> {
  const { projectId, conversationId, messageId, chip } = finished;
  const snapshot = assignedSnapshot(chip);
  if (snapshot === null || handled.has(messageId)) return;
  handled.add(messageId);
  const name = annotationDocName(projectId, snapshot);
  const doc = getDoc(name);
  const provider = acquireDocProvider(name, doc);
  let held = true;
  /** Let go of the document, once. */
  const release = (): void => {
    if (!held) return;
    held = false;
    releaseDocProvider(name, doc);
  };
  if (!(await synced(name, provider))) {
    release();
    return;
  }
  const thread = replyableThread(doc, snapshot.target);
  if (thread === null || !checkAdd(name, { notify: false }).ok) {
    release();
    return;
  }
  await new Promise<void>((resolve) => {
    postAssignmentReply({
      projectId,
      conversationId,
      messageId,
      snapshot,
      kind: 'finished',
      thread,
      quiet: true,
      onSettled: () => {
        release();
        resolve();
      },
    });
  });
}
