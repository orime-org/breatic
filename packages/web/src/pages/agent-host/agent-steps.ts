// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What local Agents changed in Spaces, as steps each can take back itself
 * (inner#2487, design 4.3). Every Agent has an undo history of its own in
 * each document it writes, beside the one an open Space has, so what another
 * Agent does there is never on it.
 */

import { parseDocName } from '@breatic/shared';
import type * as Y from 'yjs';

import { getCanvasUndoManager } from '@web/data/yjs/canvas-space';
import { createDocScopedCache } from '@web/data/yjs/doc-scoped-cache';
import { historyBeside } from '@web/data/yjs/history-beside';
import { onCopy, runHistoryStep } from '@web/data/yjs/history-step';
import { createSceneHistory } from '@web/data/yjs/scene-document';
import { ToolRefusal, type HeldDoc, type SpaceHold } from '@web/pages/agent-host/space-hold';
import { changedSince, entriesOf, lockedSince, notAsBefore, placesOf, type StepPlaces } from '@web/pages/agent-host/step-places';
import { peekDocumentEditor } from '@web/spaces/document/document-editor-cache';

/** One step an Agent left. */
interface AgentStep {
  conversationId: string;
  /** The document it is in. */
  name: string;
  item: Y.UndoManager['undoStack'][number];
  /** What it changed, as it left it. */
  places: StepPlaces;
  /** It has been taken back, which the Space may still turn away. */
  undone?: true;
}

/** The steps left since the page was loaded, oldest first. */
const steps: AgentStep[] = [];
/** The last write waiting or running on each document. */
const lanes = new Map<string, Promise<unknown>>();
/** Whose write is running on each document. */
const writing = new Map<string, string>();
/** Each Agent's history, by the Space's own. */
const histories = new WeakMap<Y.UndoManager, Map<string, Y.UndoManager>>();
/** The origin of what local Agents write in 3D scenes, whose own history tracks one window's commands alone. */
export const AGENT_SCENE_ORIGIN = Symbol('local Agent scene step');
/** The history of every scene an Agent wrote, which each Agent's own goes beside. */
const sceneHistories = createDocScopedCache((doc) => createSceneHistory(doc, AGENT_SCENE_ORIGIN), (history) => history.destroy());

/**
 * The undo history a Space has.
 * @param held - Its document.
 * @returns Its manager, or undefined for a text document no editor is open on.
 */
function spaceHistoryOf(held: HeldDoc): Y.UndoManager | undefined {
  switch (parseDocName(held.name)?.kind) {
    case 'canvas': return getCanvasUndoManager(held.doc, held.name);
    case '3d': return sceneHistories.get(held.doc, held.name);
    default: return peekDocumentEditor(held.name, held.doc)?.undoManager;
  }
}

/**
 * An Agent's undo history of a document.
 * @param held - The document.
 * @param conversationId - The Agent.
 * @returns Its manager, or undefined for a text document no editor is open on.
 */
function historyOf(held: HeldDoc, conversationId: string): Y.UndoManager | undefined {
  const spaces = spaceHistoryOf(held);
  if (spaces === undefined) return undefined;
  const known = histories.get(spaces) ?? new Map<string, Y.UndoManager>();
  histories.set(spaces, known);
  const own = known.get(conversationId) ?? historyBeside(spaces, () => writing.get(held.name) === conversationId);
  known.set(conversationId, own);
  return own;
}

/**
 * Forget a step.
 * @param step - The step.
 */
function forget(step: AgentStep): void {
  const at = steps.indexOf(step);
  if (at !== -1) steps.splice(at, 1);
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
  const { name } = held;
  const before = lanes.get(name);
  let left: AgentStep[] = [];
  const turn = (async () => {
    await before?.catch(() => undefined);
    const history = historyOf(held, conversationId);
    // What the write does is one step, apart from the one before it.
    history?.stopCapturing();
    const known = new Set(history?.undoStack);
    const entries = entriesOf(held.doc);
    writing.set(name, conversationId);
    try {
      return await write();
    } finally {
      writing.delete(name);
      left = (history?.undoStack ?? []).filter((item) => !known.has(item)).map((item) => ({ conversationId, name, item, places: placesOf(held.doc, item, entries) }));
      steps.push(...left);
    }
  })();
  lanes.set(name, turn);
  const result = await turn;
  try {
    await hold?.saved(held);
  } catch (err) {
    left.forEach(forget);
    throw err;
  }
  return result;
}

/**
 * The last step an Agent left that is not taken back.
 * @param conversationId - The Agent.
 * @returns The step.
 * @throws {ToolRefusal} When there is none.
 */
function lastStepOf(conversationId: string): AgentStep {
  const step = steps.findLast((one) => one.conversationId === conversationId && one.undone === undefined);
  if (step === undefined) {
    throw new ToolRefusal('There is nothing of yours to undo. Only changes to nodes, edges, document text and 3D scenes made since the client was opened can be undone.');
  }
  return step;
}

/**
 * Take back the last thing an Agent changed.
 * @param conversationId - The Agent.
 * @param hold - The documents of its run.
 * @param signal - Stops it before anything is changed.
 * @returns The document it was in.
 * @throws {ToolRefusal} When there is nothing to take back, nothing of it is left, somebody has changed what it changed, or the Space no longer has its history; no older step is taken back in its place.
 */
export async function undoAgentStep(conversationId: string, hold: SpaceHold, signal: AbortSignal): Promise<string> {
  let step: AgentStep;
  let held: HeldDoc;
  // While its Space opens, a call beside this one may take the step back, or a write leave a newer one.
  do {
    step = lastStepOf(conversationId);
    held = await hold.open(step.name);
    signal.throwIfAborted();
  } while (step !== lastStepOf(conversationId));
  const { item, name } = step;
  const spaceId = parseDocName(name)?.spaceId ?? '';
  const history = historyOf(held, conversationId);
  if (history?.undoStack.includes(item) !== true) {
    throw new ToolRefusal(`Your last change, in Space ${spaceId}, can no longer be undone by itself, so nothing changed. Read that Space and change it back instead.`);
  }
  const others = changedSince(held.doc, item, step.places);
  if (others.length > 0) {
    forget(step);
    throw new ToolRefusal(`Somebody has changed what you last changed in Space ${spaceId} (${others.join(', ')}) since, and undoing would write over that, so nothing changed. Read it again and change back only what is yours. Undoing again takes back the change before it.`);
  }
  const locked = lockedSince(held.doc, step.places);
  if (locked.length > 0) {
    throw new ToolRefusal(`Somebody has locked ${locked.join(', ')} in Space ${spaceId} since, and only the user unlocks it, so nothing changed. Undoing again once it is unlocked takes this change back.`);
  }
  // yjs passes over a step nothing is left of and takes back the one before it, so it is given this one alone.
  const rest = history.undoStack.filter((one) => one !== item);
  const taken = history.redoStack.length;
  history.undoStack = [item];
  try {
    const amiss = onCopy(history, 'undo', (copy) => notAsBefore(held.doc, copy, step.places));
    if (Array.isArray(amiss) && amiss.length > 0) {
      forget(step);
      throw new ToolRefusal(`Your last change, in Space ${spaceId}, cannot be undone whole because of what somebody did since (${amiss.join(', ')}), so nothing changed. Read it again and change it back instead. Undoing again takes back the change before it.`);
    }
    if (!runHistoryStep(name, history, 'undo').ok) throw new ToolRefusal('The Space has no room for what undoing would bring back, so nothing changed.');
  } finally {
    history.undoStack = [...rest, ...history.undoStack];
  }
  if (history.redoStack.length === taken) {
    forget(step);
    throw new ToolRefusal(`What you last changed in Space ${spaceId} has been removed or changed since, so nothing was left to undo and nothing changed. Undoing again takes back the change before it.`);
  }
  step.undone = true;
  try {
    await hold.saved(held);
  } catch (err) {
    // What it changed is there again.
    delete step.undone;
    throw err;
  }
  forget(step);
  return name;
}
