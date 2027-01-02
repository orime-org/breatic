// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { HocuspocusProvider } from '@hocuspocus/provider';

import { readDocConnection, readDocFacts, subscribeDocProvider, type WriteAccess } from '@web/data/yjs/collab-socket';

/**
 * Wait until an acquired document's content has arrived once, for a write made
 * where its Space may not be open.
 * @param name - The document.
 * @param provider - Its provider, held by the caller.
 * @param timeoutMs - How long to wait; as long as it takes when left out.
 * @returns Whether it arrived; false when the connection was refused, or the time ran out.
 * @throws {never} Never.
 */
export function waitForFirstSync(name: string, provider: HocuspocusProvider, timeoutMs?: number): Promise<boolean> {
  return new Promise((resolve) => {
    /**
     * Settle once, whichever comes first.
     * @param arrived - Whether the content is there.
     */
    const done = (arrived: boolean): void => {
      clearTimeout(timer);
      provider.off('synced', onSynced);
      unsubscribe();
      resolve(arrived);
    };
    /**
     * The handshake finished.
     * @returns Nothing.
     */
    const onSynced = (): void => done(true);
    /** Re-read what is known of the connection. */
    const check = (): void => {
      const facts = readDocFacts(name);
      if (facts.hasEverSynced) done(true);
      else if (facts.authFailure !== null || facts.sessionEnded) done(false);
    };
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => done(false), timeoutMs);
    provider.on('synced', onSynced);
    const unsubscribe = subscribeDocProvider(name, check);
    check();
  });
}

/**
 * Wait until collab has said whether an acquired document may be written: a
 * connection that is coming back has not said yet.
 * @param name - The document, held by the caller.
 * @param timeoutMs - How long to wait.
 * @returns What it said, or `unknown` when the time ran out.
 * @throws {never} Never.
 */
export function waitForWriteAccess(name: string, timeoutMs: number): Promise<WriteAccess> {
  return new Promise((resolve) => {
    /**
     * Settle on what is known now.
     * @param access - It.
     */
    const done = (access: WriteAccess): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve(access);
    };
    /** Re-read what is known of the connection. */
    const check = (): void => {
      const access = readDocConnection(name)?.writeAccess ?? 'unknown';
      if (access !== 'unknown') done(access);
    };
    const timer = setTimeout(() => done('unknown'), timeoutMs);
    const unsubscribe = subscribeDocProvider(name, check);
    check();
  });
}
