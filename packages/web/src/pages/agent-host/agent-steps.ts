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
 * Run one write on a document after the ones before it, and note the step it
 * leaves as the Agent's, unless the Space turns the write away.
 * @param conversationId - The Agent.
 * @param held - The document.
 * @param write - The write.
 * @param hold - The documents of its run, to wait until the write is kept; left out for one that collab makes itself.
 * @returns What it returned.
 * @throws {unknown} What it threw.
 * @throws {ToolRefusal} When the Space turned the write away.
 */
export async function asAgentStep<T>(conversationId: string, held: HeldDoc, write: () => T | Promise<T>, hold?: SpaceHold): Promise<T> {
  const before = lanes.get(held.name);
  let step: AgentStep | undefined;
  const turn = (async () => {
    await before?.catch(() => undefined);
    const top = historyOf(held)?.undoStack.at(-1);
    const result = await write();
    const item = historyOf(held)?.undoStack.at(-1);
    if (item !== undefined && item !== top) steps.push((step = { conversationId, name: held.name, item }));
    return result;
  })();
  lanes.set(held.name, turn);
  const result = await turn;
  try {
    await hold?.saved(held);
  } catch (err) {
    const at = steps.findIndex((one) => one === step);
    // Taken back meanwhile, it is gone already.
    if (at !== -1) steps.splice(at, 1);
    throw err;
  }
  return result;
}

/**
 * Take back the last thing an Agent changed.
 * @param conversationId - The Agent.
 * @param hold - The documents of its run.
 * @param signal - Stops it before anything is changed.
 * @returns The document it was in.
 * @throws {ToolRefusal} When there is nothing to take back, something came after it, nothing of it is left, or the Space no longer has its history; no older step is taken back in its place.
 */
export async function undoAgentStep(conversationId: string, hold: SpaceHold, signal: AbortSignal): Promise<string> {
  const step = steps.findLast((one) => one.conversationId === conversationId);
  if (step === undefined) {
    throw new ToolRefusal('There is nothing of yours to undo. Only changes to nodes, edges and document text made since the client was opened can be undone.');
  }
  const held = await hold.open(step.name);
  signal.throwIfAborted();
  const history = historyOf(held);
  if (history?.undoStack.includes(step.item) !== true) {
    throw new ToolRefusal(`Your last change, in Space ${parseDocName(step.name)?.spaceId ?? ''}, can no longer be undone by itself, so nothing changed. Read that Space and change it back instead.`);
  }
  if (history.undoStack.at(-1) !== step.item) {
    throw new ToolRefusal('Another Agent of this user has changed that Space since, so your step cannot be undone by itself. Change it back instead.');
  }
  // yjs passes over a step nothing is left of and takes back the one before it, so it is given this one alone.
  const older = history.undoStack.splice(0, history.undoStack.length - 1);
  const taken = history.redoStack.length;
  let undone;
  try {
    undone = runHistoryStep(step.name, history, 'undo');
  } finally {
    history.undoStack.unshift(...older);
  }
  if (!undone.ok) throw new ToolRefusal('The Space has no room for what undoing would bring back, so nothing changed.');
  const at = steps.indexOf(step);
  steps.splice(at, 1);
  if (history.redoStack.length === taken) {
    throw new ToolRefusal(`What you last changed in Space ${parseDocName(step.name)?.spaceId ?? ''} has been removed or changed since, so nothing was left to undo and nothing changed. Undoing again takes back the change before it.`);
  }
  try {
    await hold.saved(held);
  } catch (err) {
    // What it changed is there again.
    steps.splice(at, 0, step);
    throw err;
  }
  return step.name;
}
