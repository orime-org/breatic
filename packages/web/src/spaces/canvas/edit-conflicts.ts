// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The check a proposal on nodes already on the canvas runs when the user
 * presses it (inner#2039), as a document proposal checks its block at the
 * press (`spaces/document/document-proposal-landing.ts`): a node the proposal
 * names must still be there as it was read, and a node it changes, runs again
 * or removes must still be one the user may change. What it finds is said,
 * and nothing is written.
 */

import type { CanvasProposal, ProposalBefore } from '@breatic/shared';

import type { CanvasEdge, CanvasNodeView } from '@web/data/yjs/canvas-space';
import { snapshotOfPick, type NodeReaders } from '@web/spaces/canvas/attach-nodes';
import { nodeFieldsOf, type NodeFields } from '@web/spaces/canvas/canvas-node-fields';
import { handlingNodeIds, lockedNodeIds } from '@web/spaces/canvas/group-membership';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';

/** Why a node stops the press: gone, another type, locked, deleting a running node, on another model, or changed since it was read. */
export type EditConflictReason = 'gone' | 'type' | 'locked' | 'running' | 'model' | 'changed';

/** A node that stops the press, and why. */
export interface EditConflict {
  nodeId: string;
  /** The node as the card names it. */
  name: string;
  reason: EditConflictReason;
}

/** The canvas as the press finds it. */
export interface CanvasNow {
  graph: { nodes: readonly CanvasNodeView[]; edges: readonly CanvasEdge[] };
  readers: NodeReaders;
}

/**
 * A value as JSON with every object's keys in one order: a record stored in a
 * jsonb column comes back with its keys reordered.
 * @param value - The value.
 * @returns The text.
 */
function canonical(value: unknown): string {
  return JSON.stringify(value ?? null, (_, held: unknown) =>
    held !== null && typeof held === 'object' && !Array.isArray(held)
      ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : held);
}

/**
 * Two read values as one, compared as the plain data they are.
 * @param a - One.
 * @param b - The other.
 * @returns True when they hold the same.
 */
function same(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/**
 * Whether a node still reads what the proposal changes it from: its mode and
 * model, then every other field listed, a param by param.
 * @param before - What the Agent read.
 * @param now - What the node reads now.
 * @returns The reason it no longer does, or null.
 */
function driftOf(before: ProposalBefore, now: NodeFields): EditConflictReason | null {
  const was = before.generation;
  const is = now.generation;
  if (was !== undefined && ((was.mode !== undefined && was.mode !== is?.mode) || (was.model !== undefined && was.model !== is?.model))) return 'model';
  if (before.name !== undefined && before.name !== now.name) return 'changed';
  if (before.content !== undefined && before.content !== now.content) return 'changed';
  if (before.text !== undefined && before.text !== (now.text ?? '')) return 'changed';
  if (was === undefined) return null;
  const params = was.params ?? {};
  if (Object.entries(params).some(([key, value]) => !same(value, is?.params[key]))) return 'changed';
  if (Object.entries(was.slots ?? {}).some(([key, value]) => !same(value, is?.slots?.[key]))) return 'changed';
  // Each field recorded, against the node now read the same way: a field it no longer holds reads empty, and
  // shots sent to a clip on Single shot replace the shots it keeps aside.
  const recorded: Array<[unknown, unknown]> = [
    [was.prompt, is?.prompt ?? ''],
    [was.lines, is?.lines ?? []],
    [was.shots, is?.shots ?? is?.heldShots ?? []],
    [was.multiShot, is?.multiShot ?? false],
    [was.outputCount, is?.outputCount ?? null],
  ];
  if (recorded.some(([read, now]) => read !== undefined && !same(read, now))) return 'changed';
  /**
   * Whether words recorded by mode (a mode the proposal writes into, lyrics it replaces) changed since.
   * @param key - The per-mode field.
   * @returns True when one did.
   */
  const byMode = (key: 'promptsByMode' | 'lyricsByMode'): boolean =>
    Object.entries(was[key] ?? {}).some(([mode, words]) => words !== (is?.[key]?.[mode] ?? ''));
  return byMode('promptsByMode') || byMode('lyricsByMode') ? 'changed' : null;
}

/**
 * Every node of a proposal that stops its press, once each, in the
 * proposal's order. A node the proposal only refers to stops it only by being
 * gone or another type: an edge from a locked node is not held by the lock.
 * An edge to remove that is already gone is already done.
 * @param proposal - The proposal.
 * @param canvas - The canvas now.
 * @returns The conflicts; none when the press may land.
 */
export function editConflicts(proposal: CanvasProposal, canvas: CanvasNow): EditConflict[] {
  const byId = new Map(canvas.graph.nodes.map((node) => [node.id, node]));
  const frozen = lockedNodeIds(canvas.graph.nodes);
  const running = handlingNodeIds(canvas.graph.nodes);
  return proposal.nodes.flatMap((node): EditConflict[] => {
    const id = node.existing;
    if (id === undefined) return [];
    const name = node.before?.name ?? node.name;
    /**
     * This node, stopping the press for a reason.
     * @param reason - Why.
     * @returns The conflict, as a list of one.
     */
    const stops = (reason: EditConflictReason): EditConflict[] => [{ nodeId: id, name, reason }];
    const view = byId.get(id);
    if (view === undefined) return stops('gone');
    if (view.type !== node.type) return stops('type');
    const acts = node.before !== undefined || node.rerun === true || node.remove === true;
    if (!acts) return [];
    // A removal is held by a locked group too; a change follows the node's own lock (Group lock scope).
    const locked = node.remove === true ? frozen.has(id) : evaluateNodeGate({ locked: (view.data as { locked?: unknown }).locked === true }) !== null;
    if (locked) return stops('locked');
    if (node.remove === true && running.has(id)) return stops('running');
    if (node.before === undefined) return [];
    const entry = snapshotOfPick(canvas.graph, [id], canvas.readers)?.nodes.find((one) => one.id === id);
    if (entry === undefined) return stops('gone');
    const drift = driftOf(node.before, nodeFieldsOf(entry));
    return drift === null ? [] : stops(drift);
  });
}
