// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as Y from 'yjs';

/**
 * A second undo history of a document, beside the one its Space has: it goes
 * by the same rules and keeps only what happens while it is told to. It joins
 * whatever it keeps into one step until `stopCapturing` is called, and lives
 * as long as the document.
 * @param spaces - The history the Space has.
 * @param keeps - Whether what happens now is this history's.
 * @returns The history, empty.
 */
export function historyBeside(spaces: Y.UndoManager, keeps: () => boolean): Y.UndoManager {
  // Its own class, which a document's body brings its delete rule with.
  const History = spaces.constructor as typeof Y.UndoManager;
  const own: Y.UndoManager = new History(spaces.scope as Y.AbstractType<unknown>[], {
    trackedOrigins: new Set(spaces.trackedOrigins),
    deleteFilter: spaces.deleteFilter,
    keepRestoredRemoteChanges: spaces.keepRestoredRemoteChanges,
    afterStep: spaces.afterStep,
    captureTimeout: Number.POSITIVE_INFINITY,
    captureTransaction: (tr) => tr.origin === own || (keeps() && spaces.captureTransaction(tr)),
  });
  return own;
}
