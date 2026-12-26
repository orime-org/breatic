// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What local Agents changed in Spaces, as steps each can take back itself
 * (inner#2487, design 4.3). The page keeps one undo history per document, as
 * an open Space does, and every Agent on this computer writes through it: a
 * step is taken back only while it is still the last one there.
 */

import { parseDocName } from '@breatic/shared';
import type * as Y from 'yjs';

import { getCanvasUndoManager } from '@web/data/yjs/canvas-space';
import { runHistoryStep } from '@web/data/yjs/history-step';
import { ToolRefusal, type HeldDoc, type SpaceHold } from '@web/pages/agent-host/space-hold';
import { peekDocumentEditor } from '@web/spaces/document/document-editor-cache';

/** One step an Agent left. */
interface AgentStep {
  conversationId: string;
  /** The document it is in. */
  name: string;
  item: Y.UndoManager['undoStack'][number];
}

/** The steps left since the page was loaded, oldest first. */
const steps: AgentStep[] = [];
/** The last write waiting or running on each document. */
const lanes = new Map<string, Promise<unknown>>();

/**
 * The undo history of a document.
 * @param held - The document.
 * @returns Its manager, or undefined for a text document no editor is open on.
 */
function historyOf(held: HeldDoc): Y.UndoManager | undefined {
  return parseDocName(held.name)?.kind === 'canvas' ? getCanvasUndoManager(held.doc, held.name) : peekDocumentEditor(held.name, held.doc)?.undoManager;
}

/**
 * Run one write on a document after the ones before it, and note the step it leaves as the Agent's.
 * @param conversationId - The Agent.
 * @param held - The document.
 * @param write - The write.
 * @returns What it returned.
 * @throws {unknown} What it threw.
 */
export async function asAgentStep<T>(conversationId: string, held: HeldDoc, write: () => T | Promise<T>): Promise<T> {
  const before = lanes.get(held.name);
  const turn = (async () => {
    await before?.catch(() => undefined);
    const top = historyOf(held)?.undoStack.at(-1);
    const result = await write();
    const item = historyOf(held)?.undoStack.at(-1);
    if (item !== undefined && item !== top) steps.push({ conversationId, name: held.name, item });
    return result;
  })();
  lanes.set(held.name, turn);
  return turn;
}

/**
 * Take back the last thing an Agent changed.
 * @param conversationId - The Agent.
 * @param hold - The documents of its run.
 * @returns The document it was in.
 * @throws {ToolRefusal} When there is nothing to take back, or something came after it.
 */
export async function undoAgentStep(conversationId: string, hold: SpaceHold): Promise<string> {
  const step = steps.findLast((one) => one.conversationId === conversationId);
  if (step === undefined) {
    throw new ToolRefusal('There is nothing of yours to undo. Only changes to nodes, edges and document text made since the client was opened can be undone.');
  }
  const held = await hold.open(step.name);
  const history = historyOf(held);
  if (history?.undoStack.includes(step.item) !== true) {
    // It went with a write that was turned away, so the one before it is the last.
    steps.splice(steps.indexOf(step), 1);
    return undoAgentStep(conversationId, hold);
  }
  if (history.undoStack.at(-1) !== step.item) {
    throw new ToolRefusal('Another Agent of this user has changed that Space since, so your step cannot be undone by itself. Change it back instead.');
  }
  const undone = runHistoryStep(step.name, history, 'undo');
  if (!undone.ok) throw new ToolRefusal('The Space has no room for what undoing would bring back, so nothing changed.');
  steps.splice(steps.indexOf(step), 1);
  await hold.saved(held);
  return step.name;
}
