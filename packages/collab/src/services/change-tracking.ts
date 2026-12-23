// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Noticing that a document changed, and forgetting it once it is gone (#40).
 *
 * WHY THIS LISTENS TO THE DOCUMENT RATHER THAN TO `onChange`.
 * The counter used to live in the server's config-level `onChange` hook.
 * `configure()` sorts the extensions by priority and then PUSHES the
 * config-level hooks onto the end of that array, so it ran behind every
 * extension — including the Redis one, which publishes each update to the
 * other instances. `hooks()` chains them with `.then`, so a publish that
 * rejects skips every hook behind it. The counter never moved, the document
 * read as clean, the timed loop skipped it and the unload gate let it go:
 * content a person had typed, gone, with nothing logged. Losing Redis is not
 * a reason to lose a paragraph.
 *
 * Moving further up the queue would only shorten the odds. The Yjs document's
 * own `update` event is where the library's `onChange` comes from in the first
 * place — `hocuspocus-server.esm.js:512` binds it, `:679` forwards it, `:1404`
 * fires the hooks — so listening to the document directly gets the same events
 * one step earlier, synchronously inside the transaction, with nothing in
 * between that can fail.
 *
 * The extension still needs a hook to reach the document, and the priority
 * below is what keeps that reach from being cut off the same way.
 */

import { isTransactionOrigin } from "@hocuspocus/server";
import type * as Y from "yjs";
import { isAssetMediaFill } from "@collab/services/asset-media.js";
import { forgetDocument, noteDocumentChange } from "@collab/services/store-tracker.js";

/**
 * The transaction origin of every upgrade a load makes to the stored format.
 * Such an upgrade is stored, and is nobody's edit.
 */
export const ON_LOAD_UPGRADE_ORIGIN = "on-load-upgrade";

/**
 * Runs before every other extension.
 *
 * Extensions default to 100 and the Redis one declares 1000, the highest of
 * any we ship. Being first is what makes this the one hook nothing can abort
 * ahead of — every other extension is behind it in every chain, so no
 * rejection of theirs can stop the listener from being attached.
 */
const BEFORE_EVERY_OTHER_EXTENSION = 10_000;

/** What hocuspocus hands the load hook. */
interface LoadedDocument {
  documentName: string;
  document: Y.Doc;
}

/** A Yjs `update` listener. */
type UpdateHandler = (update: Uint8Array, origin: unknown, doc: Y.Doc, transaction: Y.Transaction) => void;

/** The two lifecycle hooks the tracker needs. */
export interface ChangeTrackingExtension {
  /** Highest of any extension, so nothing can abort the chain ahead of us. */
  priority: number;
  /** Start watching a document that has finished loading. */
  afterLoadDocument(payload: LoadedDocument): Promise<void>;
  /** Stop watching, and drop the bookkeeping, once it has left memory. */
  afterUnloadDocument(payload: { documentName: string }): Promise<void>;
}

/**
 * Build the change-tracking extension.
 * @returns The hooks to register on the Hocuspocus server.
 */
export function createChangeTrackingExtension(): ChangeTrackingExtension {
  /** Live listeners, so each can be detached from the document it watches. */
  const watching = new Map<string, { document: Y.Doc; handler: UpdateHandler }>();

  /**
   * Detach the listener held for a document name, if there is one.
   * @param documentName - Full Yjs document name.
   */
  function stopWatching(documentName: string): void {
    const watched = watching.get(documentName);
    if (!watched) return;
    watched.document.off("update", watched.handler);
    watching.delete(documentName);
  }

  return {
    priority: BEFORE_EVERY_OTHER_EXTENSION,

    afterLoadDocument: async ({ documentName, document }): Promise<void> => {
      // AFTER rather than during loading. `onLoadDocument` is where
      // persistence applies the stored bytes, and a listener attached before
      // that would count the load as a change — so the first timed round
      // would write back exactly what it had just read. By the time this
      // runs, loading is done and no connection can have sent anything yet:
      // the library only publishes the document once `loadDocument` resolves.
      //
      // Detach whatever is here before attaching, rather than returning early
      // when something is. A load can fail AFTER this hook has run — the
      // library wraps only `onLoadDocument` in a try/catch, and an extension
      // behind us can still reject — and then the document never enters
      // `instance.documents`, so `afterUnloadDocument`, the only thing that
      // clears this map, never fires. An early return would read that leftover
      // as "already watching" and attach nothing to the document loaded next
      // under the same name: every edit in that session invisible, and lost
      // without a line in the log. Detaching first is idempotent for the
      // ordinary case and correct for this one.
      stopWatching(documentName);

      /**
       * Count one update against this document, whatever produced it. An
       * update another instance relayed is stored here too, and the instance
       * it was made on says whether it was an edit.
       * @param _update - The update.
       * @param origin - Its origin.
       * @param _doc - The document.
       * @param transaction - What it changed.
       */
      const handler: UpdateHandler = (_update, origin, _doc, transaction): void => {
        const relayed = isTransactionOrigin(origin) && origin.source === "redis";
        noteDocumentChange(documentName, relayed || origin === ON_LOAD_UPGRADE_ORIGIN || isAssetMediaFill(transaction) ? "system" : "edit");
      };
      document.on("update", handler);
      watching.set(documentName, { document, handler });
    },

    afterUnloadDocument: async ({ documentName }): Promise<void> => {
      // Only now are the counters safe to drop. hocuspocus re-checks
      // `shouldUnloadDocument` after `beforeUnloadDocument` returns and
      // abandons the unload when a connection arrived meanwhile, so clearing
      // any earlier would mark a live document holding unstored content as
      // clean and the timed loop would skip it from then on. This hook only
      // fires once the document has actually been destroyed.
      stopWatching(documentName);
      forgetDocument(documentName);
    },
  };
}
