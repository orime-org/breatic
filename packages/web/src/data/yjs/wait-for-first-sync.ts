// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { HocuspocusProvider } from '@hocuspocus/provider';

import { readDocFacts, subscribeDocProvider } from '@web/data/yjs/collab-socket';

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
