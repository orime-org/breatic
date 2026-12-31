// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as Y from 'yjs';

import { hasDocUnsyncedEdits, subscribeProjectSync } from '@web/data/yjs/collab-socket';

/**
 * Wait until collab confirmed every write to this document, or it is gone.
 * Like an open canvas, it waits as long as it takes; the leave guard holds meanwhile.
 * @param projectId - The project.
 * @param name - The document.
 * @param doc - The document this caller acquired.
 * @returns Confirmed or gone.
 */
export function waitForReceipt(projectId: string, name: string, doc: Y.Doc): Promise<'confirmed' | 'gone'> {
  return new Promise((resolve) => {
    /**
     * Re-read on every change of the project's sync state.
     * @returns Whether it settled.
     */
    const check = (): boolean => {
      const state = hasDocUnsyncedEdits(name, doc);
      if (state === 'pending') return false;
      unsubscribe();
      resolve(state);
      return true;
    };
    const unsubscribe = subscribeProjectSync(projectId, () => { check(); });
    check();
  });
}
