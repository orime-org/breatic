// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The documents one run of a local Agent works on (inner#2487): each is
 * connected the first time the run needs it and let go when the run ends,
 * since collab lets these connections write without a seat only while a run
 * goes on. The Project's own document also tells how uploads ended, so what
 * uploads holds it first.
 */

import type { HocuspocusProvider } from '@hocuspocus/provider';
import type * as Y from 'yjs';

import { hearUploadEndings } from '@web/data/upload/upload-status';
import { acquireDocProvider, releaseDocProvider } from '@web/data/yjs/collab-socket';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import { waitForFirstSync, waitForWriteAccess } from '@web/data/yjs/wait-for-first-sync';
import { waitForReceipt } from '@web/data/yjs/wait-for-receipt';

/** A tool cannot do what the program asked; its message is what the program is told. */
export class ToolRefusal extends Error {}

/** A document as a run holds it. */
export interface HeldDoc {
  name: string;
  doc: Y.Doc;
  provider: HocuspocusProvider;
}

/** The documents a run holds. */
export interface SpaceHold {
  /**
   * Have a document, connected and with its content.
   * @param name - Its name.
   * @param writes - Whether it is to be written; collab itself judges what is asked of it by message.
   * @throws {ToolRefusal} When it cannot be reached or not be written.
   */
  open(name: string, writes?: boolean): Promise<HeldDoc>;
  /**
   * Wait until what was written is saved, or the run is over.
   * @throws {ToolRefusal} When it was turned away.
   */
  saved(held: HeldDoc): Promise<void>;
  /** Let every document go. */
  release(): void;
}

/**
 * Hold the documents of a run.
 * @param projectId - The run's Project.
 * @param syncTimeoutMs - How long a document may take to arrive.
 * @returns The hold, empty.
 */
export function holdSpaces(projectId: string, syncTimeoutMs: number): SpaceHold {
  const held = new Map<string, HeldDoc>();
  let stopHearing: (() => void) | undefined;
  /**
   * Hold a document, once for the run.
   * @param name - Its name.
   * @returns It.
   */
  const hold = (name: string): HeldDoc => {
    const doc = getDoc(name);
    const known = held.get(name);
    // One rebuilt after a refusal is held anew.
    if (known?.doc === doc) return known;
    const next = { name, doc, provider: acquireDocProvider(name, doc) };
    held.set(name, next);
    if (name === docName.projectMeta(projectId)) {
      stopHearing?.();
      stopHearing = hearUploadEndings(next.provider);
    }
    return next;
  };
  return {
    open: async (name, writes = true) => {
      const one = hold(name);
      const arrived = await waitForFirstSync(name, one.provider, syncTimeoutMs);
      const access = arrived && writes ? await waitForWriteAccess(name, syncTimeoutMs) : 'granted';
      if (!arrived || access === 'unknown') {
        throw new ToolRefusal('That Space could not be opened, so nothing was done. Trying once more may work.');
      }
      if (access === 'denied') {
        throw new ToolRefusal('The user may only view this Project now, so nothing in it can be changed.');
      }
      return one;
    },
    saved: async ({ name, doc }) => {
      const receipt = await waitForReceipt(projectId, name, doc);
      // One only let go with its run keeps what was written, which the next connection sends.
      if (receipt === 'gone' && !(hasDoc(name) && getDoc(name) === doc)) {
        throw new ToolRefusal('That was turned away because the Space has no room for it, so nothing changed. Something in it has to be removed first.');
      }
    },
    release: () => {
      stopHearing?.();
      for (const { name, doc } of held.values()) releaseDocProvider(name, doc);
      held.clear();
    },
  };
}
