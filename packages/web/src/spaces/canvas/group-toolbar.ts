// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pure decision logic for the canvas selection floating toolbar (the
 * `NodeToolbar` shown above a marquee selection). Given the current selection
 * and the membership shape of all nodes, it decides what the toolbar offers:
 * group a fresh selection, ungroup a selected group, or nothing.
 *
 * Kept free of React / ReactFlow so the rule is unit-tested in isolation; the
 * toolbar component maps its `CanvasNodeView`s to {@link NodeGroupInfo} and
 * renders the returned offer.
 */

/** Minimal per-node info the toolbar rule needs (a Group + each node's membership). */
export interface NodeGroupInfo {
  id: string;
  /** The node's type, which the selection plus also reads (inner#2216). */
  type: string;
  /** Whether this node is a `type='group'` Group container. */
  isGroup: boolean;
  /** Whether this node is an annotation, which no Group holds. */
  isNote?: boolean;
  /** The node's parent Group id, when it is already a member (group redesign). */
  parentId?: string;
  /** Whether the Group is locked — a locked Group cannot be ungrouped. */
  locked?: boolean;
}

/** What the floating toolbar offers for the current selection. */
export type GroupToolbar =
  | { kind: 'group' }
  | { kind: 'ungroup'; groupId: string }
  | { kind: 'none' };

/** The node facts {@link loneGroupOf} reads. */
export interface SelectedNode {
  id: string;
  type: string;
  parentId?: string;
}

/**
 * The Group a selection is, when it is one Group on its own: notes aside, the
 * Group and nothing but its own members. A marquee around a Group selects its
 * members too, and that is still the Group the user picked.
 * @param selectedIds - Ids of the selected nodes.
 * @param nodes - Every node on the canvas.
 * @returns The Group's id, or null.
 */
export function loneGroupOf(selectedIds: ReadonlyArray<string>, nodes: ReadonlyArray<SelectedNode>): string | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const picked = selectedIds
    .map((id) => byId.get(id))
    .filter((n): n is SelectedNode => n !== undefined && n.type !== 'annotation');
  const groups = picked.filter((n) => n.type === 'group');
  if (groups.length !== 1) return null;
  const [group] = groups;
  return picked.every((n) => n === group || n.parentId === group.id) ? group.id : null;
}

/**
 * Decide the floating-toolbar offer for a selection.
 *
 * - One Group on its own, notes and its own members aside → **ungroup** (with its id).
 * - Two or more selected nodes a Group may hold, all of them loose (not a
 *   group, not already a member of any group) → **group**. A note among them
 *   is ignored: it is selectable and no Group holds it. The all-loose guard keeps the
 *   no-nesting + only-loose-nodes invariants: a group node or an already-grouped node in
 *   the selection makes grouping unavailable.
 * - Anything else → **none**.
 * @param selectedIds - Ids of the currently selected nodes.
 * @param nodes - Group-membership info for every node on the canvas.
 * @returns The toolbar offer for this selection.
 */
export function computeGroupToolbar(
  selectedIds: ReadonlyArray<string>,
  nodes: ReadonlyArray<NodeGroupInfo>,
): GroupToolbar {
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const lone = loneGroupOf(selectedIds, nodes);
  // A locked group's structure is frozen — no ungroup offer.
  if (lone !== null) return byId.get(lone)?.locked ? { kind: 'none' } : { kind: 'ungroup', groupId: lone };

  if (selectedIds.length >= 2) {
    // All-loose guard (no-nesting + only-loose-nodes invariants): every selected
    // node must be a non-Group that is not already a member of any Group — read
    // from each node's own `parentId` (group redesign).
    const picked = selectedIds.map((id) => byId.get(id));
    // A note is selectable and ungroupable, so it is neither counted nor a
    // reason to withhold the offer: the Group forms around everything else and
    // the note stays where it is, which is what `planGroupCreation` does too.
    // Only notes are stepped over — a Group stays in and takes the offer away,
    // which is the no-nesting rule below.
    const holdable = picked.filter((n) => n != null && !n.isNote);
    const allLoose = holdable.every(
      (n) => n != null && !n.isGroup && n.parentId === undefined,
    );
    if (allLoose && holdable.length >= 2) return { kind: 'group' };
  }

  return { kind: 'none' };
}

/** The whole floating toolbar for a selection (inner#2226). */
export interface SelectionToolbar {
  /** Group a fresh selection, ungroup a selected Group, or neither. */
  group: GroupToolbar;
  /** Whether arrange, download and insert into Document are offered. */
  actions: boolean;
}

/**
 * Decide the floating toolbar for a selection: the group offer, plus arrange,
 * download and insert into Document for one Group or two or more nodes.
 * Notes are stepped over first, as {@link computeGroupToolbar} does.
 * @param selectedIds - Ids of the currently selected nodes.
 * @param nodes - Group-membership info for every node on the canvas.
 * @returns What the toolbar offers.
 */
export function computeSelectionToolbar(
  selectedIds: ReadonlyArray<string>,
  nodes: ReadonlyArray<NodeGroupInfo>,
): SelectionToolbar {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const picked = selectedIds
    .map((id) => byId.get(id))
    .filter((n): n is NodeGroupInfo => n !== undefined && n.isNote !== true);
  const actions = picked.length >= 2 || (picked.length === 1 && picked[0].isGroup);
  return { group: computeGroupToolbar(selectedIds, nodes), actions };
}

/**
 * Whether Tidy up has anything to arrange: two nodes or Groups standing on the
 * canvas itself that are neither notes nor locked (inner#1858).
 * @param nodes - Group-membership info for every node on the canvas.
 * @returns True when it does.
 */
export function canTidyUp(nodes: ReadonlyArray<NodeGroupInfo>): boolean {
  return nodes.filter((node) => node.parentId === undefined && node.isNote !== true && node.locked !== true).length >= 2;
}
