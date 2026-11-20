// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What becomes of a focus crop's placeholder in the rail (breatic#1532 design
 * 4.6a, state table F12).
 *
 * The backend writes the crop into its node's pool once the upload registers;
 * the page only keeps a placeholder until the shared document shows the crop.
 * Whether it worked is read from that document, and only once this Space's
 * document is open and synced, the way Excalidraw reads a collaborative write
 * back from the shared scene. A stored upload whose node is gone, or whose
 * pool is full without it (collab's own refusal), is said and its asset
 * reported; a Space whose document is not open drops the placeholder quietly.
 */

import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MAX_FOCUS_ENTRIES, validFocusImages } from '@breatic/shared';

import { readDocProvider } from '@web/data/yjs/collab-socket';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';

/** Whether this Space's document is open in this tab, and synced. */
export type FocusDocState = 'closed' | 'syncing' | 'synced';

/** What the page does with the placeholder now. */
export type FocusCropOutcome = 'landed' | 'wait' | 'discarded' | 'pool-full' | 'dropped';

/** What the decision reads. */
export interface FocusCropFacts {
  /** Whether the upload is stored (the status query answered completed, or the ticket found it held). */
  stored: boolean;
  /** The Space document's state. */
  doc: FocusDocState;
  /** The panel node's data as the document holds it, or null when the node is gone. */
  node: { focusImages?: unknown } | null;
  /** The crop's id. */
  focusId: string;
}

/**
 * Decide what the placeholder of one crop does.
 * @param facts - The upload, the document and the node.
 * @returns The outcome.
 */
export function focusCropOutcome(facts: FocusCropFacts): FocusCropOutcome {
  const { stored, doc, node, focusId } = facts;
  if (doc !== 'synced') return stored && doc === 'closed' ? 'dropped' : 'wait';
  const pool = validFocusImages(node?.focusImages);
  if (pool.some((entry) => entry.id === focusId)) return 'landed';
  if (!stored) return 'wait';
  if (node === null) return 'discarded';
  return pool.length >= MAX_FOCUS_ENTRIES ? 'pool-full' : 'wait';
}

/** One crop the page is waiting to see land. */
export interface FocusCropTarget {
  projectId: string;
  spaceId: string;
  /** The panel node whose pool the crop lands in. */
  nodeId: string;
  focusId: string;
}

/** The handle on one watched crop. */
export interface FocusCropWatch {
  /** The upload is stored: decide on what the document shows. */
  stored: () => void;
  /** Stop watching; nothing is decided any more. */
  stop: () => void;
}

/**
 * Watch this Space's document for one crop, deciding again on every change,
 * on a (re)sync and when the document is closed, until the outcome is no
 * longer `wait`.
 * @param target - The crop and where it lands.
 * @param settle - Told the outcome once, when it is decided.
 * @returns The handle.
 */
export function watchFocusCrop(
  target: FocusCropTarget,
  settle: (outcome: Exclude<FocusCropOutcome, 'wait'>) => void,
): FocusCropWatch {
  const name = docName.canvasSpace(target.projectId, target.spaceId);
  let stored = false;
  let closed = !hasDoc(name);
  let done = false;
  const doc = closed ? null : getDoc(name);
  const provider = closed ? null : readDocProvider(name);

  /** Stop listening to the document and its provider. */
  const detach = (): void => {
    doc?.off('update', decide);
    doc?.off('destroy', onDestroy);
    provider?.off('synced', decide);
  };

  /** Decide on the current facts, settling once the answer is not `wait`. */
  function decide(): void {
    if (done) return;
    const state: FocusDocState = closed || doc === null ? 'closed' : provider?.synced === true ? 'synced' : 'syncing';
    const data = state === 'closed' ? null : doc!.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(target.nodeId)?.get('data');
    const raw = data instanceof Y.Map ? data.get('focusImages') : undefined;
    const node = data instanceof Y.Map ? { focusImages: raw instanceof Y.Array ? raw.toArray() : raw } : null;
    const outcome = focusCropOutcome({ stored, doc: state, node, focusId: target.focusId });
    if (outcome === 'wait') return;
    done = true;
    detach();
    settle(outcome);
  }

  /** The document was closed. */
  function onDestroy(): void {
    closed = true;
    decide();
  }

  doc?.on('update', decide);
  doc?.on('destroy', onDestroy);
  provider?.on('synced', decide);
  decide();
  return {
    stored: (): void => {
      stored = true;
      decide();
    },
    stop: (): void => {
      done = true;
      detach();
    },
  };
}
