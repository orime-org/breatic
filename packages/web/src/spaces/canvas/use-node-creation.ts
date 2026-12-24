// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import * as Y from 'yjs';

import {
  CANVAS_NODES_KEY,
  currentModelName,
  newId,
  OUTPUT_COUNT_TASK_TYPES,
  PANEL_EDITOR_PARAM,
  promptPlainText,
  proposalMarkSegments,
  runsOnRun,
  slotEdgesInto,
  STAND_IN_ON,
  standInOf,
  type CanvasProposal,
  type ModelCatalog,
} from '@breatic/shared';


import {
  addEdge,
  addNode,
  createCanvasRollback,
  createGroup,
  expandGroup,
  getLyricsFragment,
  getPromptFragment,
  ensureTextBody,
  CANVAS_ROLLED_BACK,
  readCanvasGraph,
  readNodePlacements,
  removeElements,
  restoreNodeMedia,
  runCanvasUndoBatch,
  setGroupBackground,
  setNodeMode,
  setNodeModel,
  setNodeName,
  setNodeOutputCount,
  setNodeParent,
  setNodeShots,
  setNodeLandedBy,
  setNodeTemplateNode,
  writeSnapshotNodes,
  type CanvasNodeView,
  type SnapshotNode,
} from '@web/data/yjs/canvas-space';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import {
  checkAdd,
  writeSpaceDoc,
  type SpaceRefusal,
} from '@web/data/yjs/space-write';
import { setStoryboardShots } from '@web/data/yjs/node-storyboard';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';
import { catalogEntryOf } from '@breatic/shared/mini-tools';
import { outputCountOf } from '@web/spaces/canvas/generate/output-count';
import { writeProposalSlots } from '@web/spaces/canvas/generate/proposal-fills';
import { computeDeletedAssetEntries, type AssetNodeLike } from '@web/spaces/canvas/canvas-upload';
import { assetsApi } from '@web/data/api/assets';
import type { ContentNodeView } from '@web/data/yjs/node-view';
import { withStandInOn } from '@web/spaces/canvas/generate/stand-in';
import {
  proposalMentionOf,
  writeDialogueLines,
  writeProposalPrompt,
  type MentionOf,
  type ProposalMention,
} from '@web/spaces/canvas/generate/proposal-prompt';
import {
  ROW_GAP_PX,
  planFlowLayout,
  shiftRightPastOccupied,
  withTaskCounts,
  type Spot,
} from '@web/spaces/canvas/lib/place-flow';
import {
  cloneForPaste,
  stepPastOccupied,
  textToNode,
  type ClipboardPayload,
  type CloneOptions,
} from '@web/spaces/canvas/node-clipboard';
import { collectAddresses, fillMissingMedia, historyItems, replaceAddresses } from '@web/spaces/canvas/paste-addresses';
import {
  centerToTopLeft,
  createEmptyNode,
  createGroupNode,
  type CreatableNodeType,
} from '@web/spaces/canvas/node-factory';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import {
  EMPTY_NODE_SIZE,
  groupRectForMembers,
  planGroupGrowth,
  toRelativePosition,
  type Rect,
} from '@web/spaces/canvas/group-geometry';
import { useCurrentUserStore } from '@web/stores/current-user';
import { canvasApi } from '@web/data/api/canvas';
import { ApiException } from '@web/data/api/types';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { ingestRefusalToastKey } from '@web/spaces/canvas/upload-failure';

/** A node an upload just created: its id and the top-left it was written at. */
export interface CreatedUploadNode {
  id: string;
  position: { x: number; y: number };
}

/** Options for {@link NodeCreation.pastePayload}. */
export interface PastePayloadOptions extends CloneOptions {
  /** Runs inside the paste's undo step, after the clones are written. */
  afterWrite?: (clones: ReadonlyArray<SnapshotNode>, idMap: ReadonlyMap<string, string>) => void;
}

export interface NodeCreation {
  /**
   * Create an empty node of `type` CENTRED on a canvas point and return its id.
   * The caller (canvas) supplies the drop point (viewport centre for the
   * library, cursor for right-click / drag-drop); the node is placed centred on
   * it (top-left = point − {@link EMPTY_NODE_SIZE}/2).
   */
  createNodeAt: (
    type: CreatableNodeType,
    position: { x: number; y: number },
  ) => string;
  /**
   * Create a media node for an in-flight upload, CENTRED on the drop point.
   * What it ends up holding arrives from the server once the upload's task
   * settles (#186 §3.4); the caller writes nothing onto it.
   *
   * Reports the top-left it wrote alongside the id, so a batch that becomes a
   * Group frames itself around where its members actually are.
   */
  createUploadNodeAt: (
    type: CreatableNodeType,
    position: { x: number; y: number },
  ) => CreatedUploadNode;
  /**
   * Paste plain text as a new text node CENTRED on a point, stepped past any
   * node already on that spot; returns its id. The pasted text becomes the
   * node's content.
   */
  pasteTextAt: (text: string, position: { x: number; y: number }) => string;
  /**
   * Paste or duplicate a clipboard payload (inner#1349): clone it shifted by
   * `offset`, register what it names in this Studio and write each copy's
   * history (the request is skipped only when there is no address to register
   * and no history to write), then write the clones and edges in one undo
   * step, stepped past nodes already where they land — the step is read at
   * write time, so two pastes made before either answered do not stack.
   * Resolves to the new node ids, or null when the registration request fails
   * (a toast says so, with the server's reason when it gave one), the Space
   * went away first, or the Space cannot take an add (inner#1790: asked
   * before the server is and again at the write; the size cap says why).
   */
  pastePayload: (
    payload: ClipboardPayload,
    offset: { dx: number; dy: number },
    options?: PastePayloadOptions,
  ) => Promise<string[] | null>;
  /**
   * How far a paste whose nodes would land at `corners` (their top-lefts, in
   * flow coordinates) steps down and right past the nodes already on this
   * Space. Every paste goes through it (inner#1235 A20).
   */
  stepPaste: (corners: ReadonlyArray<{ x: number; y: number }>) => { dx: number; dy: number };
  /**
   * Place a whole proposed flow around a point, wired and configured.
   * One press is ONE undo entry: a half-placed flow -- nodes without their
   * wires, or a generation node still on whatever mode it defaults to -- is
   * worse than no flow at all. The flow is aimed at `start` and moved right
   * past `occupied` until it covers none of it (inner#1443). With `existing`,
   * the proposal is a template landing around nodes already on the canvas
   * (inner#1345): those indices are written over rather than placed, and the
   * new nodes line up on the anchor (the lowest existing index) where the
   * flow puts them, or, when they join the group a reused instance node sits
   * in, on that node, over whatever is there (inner#1846). They join the
   * anchor's unlocked group, else the unlocked group a reused node of this template sits in,
   * else two or more of them make a group of their own under
   * `proposal.groupName`. `order` stacks each column in the template's own
   * order, so a node put back takes the cell its template gives it. If a
   * write fails part way, everything this press wrote is taken back, out of
   * undo history, and the error is rethrown. The whole flow is one `add` for
   * the size cap (inner#1790): when it does not fit nothing is written and the
   * refusal is returned, with its toast unless `notify` is false (an Agent
   * proposal reports it through its card instead). `card` is the Agent's card
   * that places it, by its tool call.
   * @throws {Error} When a write fails part way; nothing is left on the canvas
   *   or in undo history.
   */
  placeProposalAt: (
    proposal: CanvasProposal,
    start: Spot,
    occupied: readonly Rect[],
    existing?: ReadonlyMap<number, ExistingNode>,
    order?: readonly number[],
    notify?: boolean,
    card?: string,
  ) => PlacedProposal | SpaceRefusal;
}

/** A proposal index that stands for a node already on the canvas. */
export interface ExistingNode {
  nodeId: string;
  /** How a ref to it is written: as its reference row names it. */
  mention: ProposalMention;
  /** Its params by model, written whole when the proposal sets its mode and model. */
  paramsByModel?: Record<string, Record<string, unknown>>;
  /** True for a node of the template instance being applied, reused from an earlier apply. */
  instance?: boolean;
}

/** Where a proposal's new nodes go, and the group they join or make. */
interface Arrangement {
  /** Each index's top-left and size; meaningful for new nodes only. */
  spots: Rect[];
  /** Where a proposal placed on its own landed: its group's rect, or the one node's. */
  bounds?: Rect;
  /** Where a new group goes, for two or more new nodes that join no group already there. */
  aimedGroup: Rect | null;
  /** The unlocked group already on the canvas the new nodes join. */
  joinGroup?: { id: string; rect: Rect };
}

/**
 * Where a proposal's new nodes go. On its own, the flow is aimed at `start`
 * and moved right past `occupied`. Around nodes already there, it is lined up
 * on the anchor's real position, or on a reused instance node's when the new
 * nodes join that node's group, even where that covers other nodes: they work
 * on the same thing.
 * @param projectId - Owning project id.
 * @param spaceId - Canvas space id.
 * @param proposal - The proposal.
 * @param start - Where a proposal placed on its own is aimed.
 * @param occupied - What a proposal placed on its own must not cover.
 * @param existing - The indices already on the canvas.
 * @param order - Each index's rank within its column, as {@link planFlowLayout} takes it.
 * @param removed - The indices of nodes already there that the press deletes; nothing lines up on them.
 * @returns The arrangement.
 * @throws {never} Never.
 */
function arrangeProposal(
  projectId: string,
  spaceId: string,
  proposal: CanvasProposal,
  start: Spot,
  occupied: readonly Rect[],
  existing: ReadonlyMap<number, ExistingNode>,
  order?: readonly number[],
  removed: ReadonlySet<number> = new Set(),
): Arrangement {
  if (existing.size === 0) {
    const aimed = planFlowLayout(proposal, start, order);
    // Two or more nodes land as one group, so the group's rect is what has
    // to be clear; a single node needs only its own.
    const aimedGroup = aimed.length > 1 ? groupRectForMembers(aimed) : null;
    const footprint = aimedGroup ?? aimed[0];
    // The new nodes will hang their own task counts off their corners, so
    // the spot keeps that much clear too: the group's frame, and each node
    // with its counts, as nodes already there are counted.
    const searched = groupRectForMembers([...(aimedGroup ? [aimedGroup] : []), ...aimed.map(withTaskCounts)], 0);
    const dx = searched ? shiftRightPastOccupied(searched, occupied, ROW_GAP_PX) : 0;
    return {
      spots: aimed.map((spot) => ({ ...spot, x: spot.x + dx })),
      ...(footprint ? { bounds: { ...footprint, x: footprint.x + dx } } : {}),
      aimedGroup: aimedGroup && { ...aimedGroup, x: aimedGroup.x + dx },
    };
  }
  const graph = readCanvasGraph(projectId, spaceId);
  const views = new Map(graph.nodes.map((node) => [node.id, node]));
  // The edges already on the canvas between the nodes the proposal reuses
  // decide their columns too, so a new node feeding a reused one lands left
  // of it. Laid out only: the canvas has them already.
  const indexOf = new Map([...existing].map(([index, node]) => [node.nodeId, index]));
  const wired = graph.edges.flatMap((edge) => {
    const fromIndex = indexOf.get(edge.source);
    const toIndex = indexOf.get(edge.target);
    return fromIndex === undefined || toIndex === undefined ? [] : [{ fromIndex, toIndex }];
  });
  const aimed = planFlowLayout({ ...proposal, edges: [...proposal.edges, ...wired] }, { x: 0, y: 0 }, order);
  const staying = [...existing.keys()].filter((index) => !removed.has(index));
  const anchorIndex = Math.min(...(staying.length > 0 ? staying : [...existing.keys()]));
  const anchorId = existing.get(anchorIndex)?.nodeId;
  const placements = readNodePlacements(projectId, spaceId);
  /**
   * The unlocked group a node sits in.
   * @param nodeId - The node.
   * @returns The group's id and rect, or undefined when it sits in none or in a locked one.
   */
  const unlockedGroupOf = (nodeId: string | undefined): { id: string; rect: Rect } | undefined => {
    const parentId = nodeId === undefined ? undefined : views.get(nodeId)?.parentId;
    const group = parentId === undefined ? undefined : placements.find((p) => p.id === parentId);
    const groupView = group === undefined ? undefined : views.get(group.id);
    if (!group || groupView?.type !== 'group' || groupView.data.locked === true) return undefined;
    return { id: group.id, rect: { x: group.x, y: group.y, width: group.width ?? 0, height: group.height ?? 0 } };
  };
  // The anchor's own group first. An anchor in no unlocked group lends the new
  // nodes the group this template's reused nodes sit in, which a first apply
  // made, so the instance stays one piece the user drags as one. A
  // reference the user wired in keeps its own group to itself.
  const joinGroup = unlockedGroupOf(anchorId)
    ?? [...existing.values()].filter((node) => node.instance === true).map((node) => unlockedGroupOf(node.nodeId)).find((group) => group !== undefined);
  // When a reused node of this instance sits in the group the new nodes join,
  // the flow lines up on it, so a node put back lands in its place in the
  // instance wherever the user has since moved the anchor.
  const alignIndex = (joinGroup
    && [...existing].find(([index, node]) => index !== anchorIndex && node.instance === true && unlockedGroupOf(node.nodeId)?.id === joinGroup.id)?.[0])
    ?? anchorIndex;
  const alignAt = placements.find((p) => p.id === existing.get(alignIndex)?.nodeId) ?? start;
  const cell = aimed[alignIndex] ?? { x: 0, y: 0 };
  const lined = aimed.map((spot) => ({ ...spot, x: spot.x + alignAt.x - cell.x, y: spot.y + alignAt.y - cell.y }));
  const added = lined.filter((_, i) => !existing.has(i));
  const aimedGroup = joinGroup === undefined && added.length > 1 ? groupRectForMembers(added) : null;
  return {
    spots: lined,
    aimedGroup,
    ...(joinGroup ? { joinGroup } : {}),
  };
}

/**
 * Whether a node holds nothing yet and nothing is fetching or generating into it.
 * @param view - The node.
 * @returns Whether it stands empty.
 */
export function standsEmpty(view: CanvasNodeView | undefined): boolean {
  if (!view || view.type === 'group' || view.type === 'annotation') return false;
  return (view.data as { content?: unknown }).content === undefined && (view.data.taskCounts?.running ?? 0) === 0;
}

/**
 * Hands every template resource node this press placed, or found still empty
 * with nothing fetching into it, to the ingest Worker -- after the batch,
 * never inside it, so a refused fetch cannot take the batch back.
 * @param projectId - Owning project id.
 * @param spaceId - Canvas space id.
 * @param proposal - The proposal placed.
 * @param nodeIds - The node at each index.
 * @param fresh - Whether each index was placed by this press.
 * @param refused - Says a refused fetch, by message key.
 * @throws {never} Never; a refusal is said through `refused`.
 */
function fetchTemplateResources(
  projectId: string,
  spaceId: string,
  proposal: CanvasProposal,
  nodeIds: readonly string[],
  fresh: readonly boolean[],
  refused: (key: string) => void,
): void {
  const views = readCanvasGraph(projectId, spaceId).nodes;
  proposal.nodes.forEach((node, i) => {
    const id = nodeIds[i];
    if (node.resource === undefined || !id) return;
    if (!fresh[i] && !standsEmpty(views.find((n) => n.id === id))) return;
    canvasApi
      .ingestUrl({ template_resource: node.resource, project_id: projectId, space_id: spaceId, node_id: id })
      .catch((err: unknown) => {
        refused(ingestRefusalToastKey(err instanceof ApiException ? err.status : undefined));
      });
  });
}

/** What a placed proposal left on the canvas. */
export interface PlacedProposal {
  /** Each node's id, new or already there, in the proposal's own order. */
  nodeIds: string[];
  /** The group this press made for the new nodes, when it made one; unset when they joined a group already there. */
  groupId?: string;
  /** Where a proposal placed on its own landed: its group's rect, or the one node's; unset when any of its nodes was already there. */
  bounds?: Rect;
  /** Each node's rect as laid out, in the proposal's own order; a node already on the canvas is not moved, and its entry is where the layout would put it. */
  rects: Rect[];
}

/**
 * The mode, model and per-model params placing a proposal node writes on it: a new node and one the proposal
 * generates on, never a source node or one it only refers to. A node already on the canvas keeps its records for
 * other models.
 * @param node - The proposal node.
 * @param settled - The canvas node it lands on, when it is already there.
 * @param catalog - The model catalog, once loaded, for a dialogue's switch.
 * @returns What placement writes, or undefined when it writes none of them.
 */
export function landedGeneration(
  node: CanvasProposal['nodes'][number],
  settled: ExistingNode | undefined,
  catalog: ModelCatalog | undefined,
): { mode: string; model: string; paramsByModel: Record<string, Record<string, unknown>> } | undefined {
  if (!node.mode || !node.model || (settled !== undefined && node.role !== 'generate')) return undefined;
  const paramsByModel = settled?.paramsByModel ?? {
    [node.model]: withStandInOn(catalog && catalogEntryOf(catalog, node.model), node.params ?? {}),
  };
  return { mode: node.mode, model: node.model, paramsByModel };
}

/**
 * The canvas nodes an Agent proposal names with `existing` (inner#2039), each
 * as the landing takes it: mentioned by the card's name where the card acts on
 * it and by its name on the canvas where the card only refers to it, and, where
 * the proposal sets a model, with that model's record laid under the proposed
 * params and its records for other models kept.
 * @param proposal - The proposal.
 * @param views - The canvas's nodes.
 * @param catalog - The model catalog, once loaded, for a dialogue's switch.
 * @returns Each named node still on the canvas, by index.
 */
export function namedExisting(proposal: CanvasProposal, views: readonly CanvasNodeView[], catalog: ModelCatalog | undefined): Map<number, ExistingNode> {
  const byId = new Map(views.map((view) => [view.id, view]));
  return new Map(proposal.nodes.flatMap((node, i): Array<[number, ExistingNode]> => {
    const view = node.existing === undefined ? undefined : byId.get(node.existing);
    if (view === undefined) return [];
    const data = view.data as ContentNodeView;
    const records: Record<string, Record<string, unknown>> = { ...(data.paramsByModel ?? {}) };
    // The params as the check judged them: on the same model laid over its record, on another model on their own, as a
    // new node's are (a model's old record was never read, so it was never checked or priced). The speakers proposed
    // say which side a dialogue model is on: its switch is on with complete speakers and off without.
    const entry = catalog && catalogEntryOf(catalog, node.model ?? '');
    const proposed = withStandInOn(entry, node.params ?? {});
    const speakers = standInOf(entry)?.name;
    const { [STAND_IN_ON]: side, ...record } = records[node.model ?? ''] ?? {};
    const held = side === undefined || (speakers !== undefined && speakers in proposed) ? record : { ...record, [STAND_IN_ON]: side };
    // The model the node was read on, which the press check has just found it still runs: its stored model field can be
    // empty (a node never moved off its default model), and its params live under the model it runs.
    const sameModel = node.model === (node.before?.generation?.model ?? data.model);
    const paramsByModel = node.model === undefined ? undefined : { ...records, [node.model]: sameModel ? { ...held, ...proposed } : proposed };
    // A node the card acts on is @'d by the name it ends with, as the card shows it; one only referenced keeps its own.
    const label = node.before !== undefined ? node.name : typeof data.name === 'string' && data.name !== '' ? data.name : node.name;
    return [[i, { nodeId: view.id, mention: { sourceNodeId: view.id, label, kind: node.type }, ...(paramsByModel === undefined ? {} : { paramsByModel }) }]];
  }));
}

/**
 * A proposal with every node's model under its current name.
 * @param proposal - The proposal as the Agent sent it.
 * @returns The proposal, the same object when no node names a retired model.
 */
export function withCurrentProposalModels(proposal: CanvasProposal): CanvasProposal {
  if (!proposal.nodes.some((node) => node.model !== undefined && currentModelName(node.model) !== node.model)) return proposal;
  return { ...proposal, nodes: proposal.nodes.map((node) => (node.model === undefined ? node : { ...node, model: currentModelName(node.model) })) };
}

/**
 * Whether a card's Run would generate on a model that has left the catalog (inner#2478). A run falls back to its mode's
 * first model, which the card never named and whose prompt may be empty. A node the card has already landed is judged
 * by the model it holds now, as the run reads it.
 * @param proposal - The card's group.
 * @param catalog - The model catalog.
 * @param nodes - The nodes on the canvas.
 * @param landed - The card's nodes already on the canvas from an earlier press, by index.
 * @returns True when a node it would generate names such a model.
 * @throws {never} Never.
 */
export function runsModelGone(proposal: CanvasProposal, catalog: ModelCatalog, nodes: readonly CanvasNodeView[], landed: ReadonlyMap<number, { nodeId: string }>): boolean {
  return proposal.nodes.some((node, i) => {
    if (!runsOnRun(node)) return false;
    const held = landed.get(i);
    const model = held === undefined ? node.model : (nodes.find((one) => one.id === held.nodeId)?.data as { model?: string } | undefined)?.model;
    return model !== undefined && catalogEntryOf(catalog, currentModelName(model)) === undefined;
  });
}

/**
 * Canvas node-creation core — composes the empty-node factory with the
 * frontend-owned Yjs `addNode` write. Kept as a hook (not inline in the
 * canvas) so the create path stays unit-testable without mounting ReactFlow:
 * the `createdBy` is read here from the current-user store, the only piece
 * the pure factory cannot supply.
 * @param projectId - Owning project id.
 * @param spaceId - Canvas space id.
 * @param catalog - The model catalog, once loaded; a proposed node's params are read against its model's entry.
 * @returns The `createNodeAt` action bound to this project / space.
 */
export function useNodeCreation(
  projectId: string,
  spaceId: string,
  catalog?: ModelCatalog,
): NodeCreation {
  const userId = useCurrentUserStore((s) => s.user?.id) ?? '';
  const t = useTranslation();
  // Every create drop centres the new node on the given point (its top-left =
  // point − EMPTY_NODE_SIZE/2) so it appears centred where the user dropped it,
  // not offset to the bottom-right. Consistent across the library (viewport
  // centre), right-click create, drag-drop, and text paste.
  const createNodeAt = React.useCallback(
    (type: CreatableNodeType, position: { x: number; y: number }): string => {
      const node = createEmptyNode(
        type,
        centerToTopLeft(position, EMPTY_NODE_SIZE),
        userId,
      );
      addNode(projectId, spaceId, node);
      return node.id;
    },
    [projectId, spaceId, userId],
  );
  const createUploadNodeAt = React.useCallback(
    (
      type: CreatableNodeType,
      position: { x: number; y: number },
    ): CreatedUploadNode => {
      const topLeft = centerToTopLeft(position, EMPTY_NODE_SIZE);
      const node = createEmptyNode(type, topLeft, userId);
      addNode(projectId, spaceId, node);
      return { id: node.id, position: topLeft };
    },
    [projectId, spaceId, userId],
  );
  // Every paste steps past the nodes already on its spot, so it shows
  // (inner#1235 A20). The spot is read from the document, so a paste made a
  // moment ago counts before it has rendered.
  const stepPaste = React.useCallback(
    (corners: ReadonlyArray<{ x: number; y: number }>): { dx: number; dy: number } =>
      stepPastOccupied(corners, readNodePlacements(projectId, spaceId)),
    [projectId, spaceId],
  );
  const pasteTextAt = React.useCallback(
    (text: string, position: { x: number; y: number }): string => {
      const topLeft = centerToTopLeft(position, EMPTY_NODE_SIZE);
      const step = stepPaste([topLeft]);
      const node = textToNode(
        text,
        { x: topLeft.x + step.dx, y: topLeft.y + step.dy },
        userId,
      );
      addNode(projectId, spaceId, node);
      return node.id;
    },
    [projectId, spaceId, userId, stepPaste],
  );
  const pastePayload = React.useCallback(
    async (
      payload: ClipboardPayload,
      offset: { dx: number; dy: number },
      options: PastePayloadOptions = {},
    ): Promise<string[] | null> => {
      const cloned = cloneForPaste(payload, userId, offset, { ...options, targetProjectId: projectId });
      const name = docName.canvasSpace(projectId, spaceId);
      // Asked before the server is, so a paste into a Space that cannot take
      // an add costs no request (inner#1790).
      if (!checkAdd(name).ok) return null;
      // An external clone carries no address yet (cloneForPaste drops it), so
      // it adds nothing here; its fetch into storage follows the write.
      const addresses = collectAddresses(cloned.nodes);
      const history = historyItems(cloned.nodes);
      let nodes: SnapshotNode[] = cloned.nodes;
      if (addresses.urls.length > 0 || addresses.pairs.length > 0 || history.length > 0) {
        try {
          const { map, media } = await canvasApi.paste({
            project_id: projectId,
            urls: addresses.urls,
            pairs: addresses.pairs,
            history,
          });
          nodes = fillMissingMedia(replaceAddresses(nodes, new Map(Object.entries(map))), media);
        } catch (err) {
          toast.error(err instanceof ApiException && err.fromServer ? err.message : t('canvas.paste.failed'));
          return null;
        }
      }
      // A paste waits on the server; a Space closed meanwhile is not written.
      if (!hasDoc(name)) return null;
      const doc = getDoc(name);
      const nodesMap = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
      const placed = stepClones(
        nodes,
        cloned.idMap,
        options.externalParentAbs ?? new Map(),
        (id) => liveGroup(nodesMap, id),
        stepPaste,
      );
      // The Space can fill while the server answers; the write is judged again.
      const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'add' }, () => {
        writeSnapshotNodes(doc, placed, cloned.edges);
        options.afterWrite?.(placed, cloned.idMap);
      });
      if (!written.ok) return null;
      for (const source of payload.nodes) {
        const target = cloned.idMap.get(source.id);
        const url = source.data.content;
        if (source.external !== true || typeof url !== 'string' || target === undefined) continue;
        canvasApi
          .ingestUrl({ url, project_id: projectId, space_id: spaceId, node_id: target })
          .catch((err: unknown) => {
            toast.error(t(ingestRefusalToastKey(err instanceof ApiException ? err.status : undefined)));
          });
      }
      return placed.map((node) => node.id);
    },
    [projectId, spaceId, userId, t, stepPaste],
  );
  const placeProposalAt = React.useCallback(
    (
      asked: CanvasProposal,
      start: Spot,
      occupied: readonly Rect[],
      given: ReadonlyMap<number, ExistingNode> = new Map(),
      order?: readonly number[],
      notify = true,
      card?: string,
    ): PlacedProposal | SpaceRefusal => {
      // A proposal kept in the chat history may name a model since retired; it
      // lands on the replacement, whose entry decides the dialogue side (#1521).
      const proposal = withCurrentProposalModels(asked);
      // The Agent's proposal names the canvas nodes it acts on itself (inner#2039).
      const live = readCanvasGraph(projectId, spaceId);
      const named = namedExisting(proposal, live.nodes, catalog);
      const existing = new Map([...given, ...named]);
      const removed = new Set(proposal.nodes.flatMap((node, i) => (node.remove === true && named.has(i) ? [i] : [])));
      const fresh = proposal.nodes.map((_, i) => !existing.has(i));
      const arrangement = arrangeProposal(projectId, spaceId, proposal, start, occupied, existing, order, removed);
      const { spots, bounds, aimedGroup, joinGroup } = arrangement;
      const nodeIds: string[] = proposal.nodes.map((_, i) => existing.get(i)?.nodeId ?? '');
      const gone = new Set([...removed].map((i) => nodeIds[i] ?? ''));
      let groupId: string | undefined;
      // Takes back everything this press writes when a write fails part way.
      // The failed transaction is marked so the canvas undo manager skips it,
      // and the rollback's own undo is an origin that manager does not track,
      // so the user's undo history holds no trace of either.
      const rollback = createCanvasRollback(projectId, spaceId);
      // The whole flow is one add, judged before anything is written; the
      // prompts, lyrics and shots written inside it are part of it.
      let written: ReturnType<typeof runCanvasUndoBatch>;
      try {
        // A press that changes or removes nodes already there is more than an addition.
        written = runCanvasUndoBatch(projectId, spaceId, { kind: named.size > 0 ? 'compound' : 'add', notify }, (tr) => {
          try {
            proposal.nodes.forEach((node, i) => {
              if (removed.has(i)) return;
              const settled = existing.get(i);
              if (settled === undefined) {
                const at = spots[i] ?? { x: start.x, y: start.y };
                // `createNodeAt` centres what it is given on the standard
                // footprint, so the arrangement's top-left is handed over as
                // that centre -- otherwise every node lands half a footprint up
                // and to the left of where the group was measured around it.
                const id = createNodeAt(node.type, {
                  x: at.x + EMPTY_NODE_SIZE.width / 2,
                  y: at.y + EMPTY_NODE_SIZE.height / 2,
                });
                nodeIds[i] = id;
                setNodeName(projectId, spaceId, id, node.name);
                // The user's material, with the numbers its registration
                // holds, the same write a restored result goes through
                // (inner#1315). The tool answers with both or neither.
                if (node.material !== undefined && node.materialMedia !== undefined) {
                  restoreNodeMedia(projectId, spaceId, id, { content: node.material, media: node.materialMedia });
                }
              }
              const id = nodeIds[i];
              // A node already there takes a new name only when the proposal renames it.
              if (named.has(i) && node.before !== undefined && node.before.name !== node.name) setNodeName(projectId, spaceId, id, node.name);
              // Mode and model go together in one write, so a collaborator never
              // sees the proposed mode paired with whatever model the node
              // defaulted to. A source node carries neither. A node already on
              // the canvas keeps its records for other models.
              const generation = landedGeneration(node, settled, catalog);
              if (generation !== undefined) {
                setNodeMode(projectId, spaceId, id, generation.mode, generation.model, generation.paramsByModel);
                // And record it as a choice: written only as a mode switch it
                // is forgotten the moment they look at another mode and come back.
                setNodeModel(projectId, spaceId, id, generation.mode, generation.model, generation.paramsByModel);
              }
              // The count a picture, video, music or sound-effect generation asks for, in the same step (inner#2037); a
              // count the panel does not offer lands as the model's first count (inner#2370), and a speech model makes
              // one result. The model's own
              // modality decides, the node's type while the catalog has not loaded.
              const entry = catalog && node.model ? catalogEntryOf(catalog, node.model) : undefined;
              const modality = entry?.modality ?? node.type;
              if (node.role === 'generate' && OUTPUT_COUNT_TASK_TYPES.includes(modality) && node.outputCount !== undefined) {
                setNodeOutputCount(projectId, spaceId, id, outputCountOf(node, entry?.outputs_per_run));
              }
            });
            // Two or more new nodes are one piece of work, and a group is how
            // the canvas says so. Built from the arrangement's own rects: the
            // nodes were written a moment ago and the render buffer has not
            // seen them yet. Only the new nodes become members: an anchor or
            // a reused node already on the canvas stays where it is.
            if (aimedGroup) {
              const id = newId();
              groupId = id;
              createGroup(
                projectId,
                spaceId,
                createGroupNode(id, { x: aimedGroup.x, y: aimedGroup.y }, aimedGroup.width, aimedGroup.height, userId),
                nodeIds.flatMap((member, i) =>
                  fresh[i] ? [{ id: member, position: toRelativePosition(spots[i] ?? aimedGroup, aimedGroup) }] : [],
                ),
              );
              if (proposal.groupName) setNodeName(projectId, spaceId, id, proposal.groupName);
              setGroupBackground(projectId, spaceId, id, groupBackgroundFor(Math.random()));
            }
            // Stamped in the proposal's order, strictly increasing, so the
            // reference rail -- which lists a node's edges by when they were
            // drawn -- reads them as the proposal lists them.
            let stamp = Date.now() - 1;
            // Every node a fills reads from is wired to the node it fills, so the
            // canvas shows what feeds what (inner#1446); the edge changes no request.
            const fillEdges = proposal.nodes.flatMap((node, i) =>
              Object.values(node.fills ?? {}).flat().map((from) => ({ fromIndex: from, toIndex: i })));
            const drawn = new Set(live.edges.map((edge) => `${edge.source}->${edge.target}`));
            [...proposal.edges, ...fillEdges].forEach((edge) => {
              const source = nodeIds[edge.fromIndex];
              const target = nodeIds[edge.toIndex];
              // Indices that point nowhere are refused before a card is ever
              // drawn (`checkProposal`); skipping rather than throwing keeps the
              // rest of the flow from being rolled back by one bad wire.
              if (source && target && !drawn.has(`${source}->${target}`)) {
                drawn.add(`${source}->${target}`);
                stamp += 1;
                addEdge(projectId, spaceId, { id: `${source}->${target}`, source, target, createdAt: stamp });
              }
            });
            proposal.nodes.forEach((node, i) => {
              const tag = node.templateNode;
              const id = nodeIds[i];
              if (tag === undefined || !fresh[i] || !id) return;
              const anchor = tag.anchor === undefined ? undefined : nodeIds[tag.anchor];
              setNodeTemplateNode(projectId, spaceId, id, {
                template: tag.template,
                key: tag.key,
                ...(anchor === undefined || anchor === '' ? {} : { anchor }),
                ...(tag.input ? { input: true as const } : {}),
              });
            });
            // Words last, once every node and edge is in place: a ref lands as
            // a mention of the node placed for it (inner#1315), and of a node
            // already there as its reference row names it.
            const placedMention = proposalMentionOf(proposal, nodeIds);
            /**
             * What a ref at an index mentions.
             * @param index - The proposal index.
             * @returns The mention, or undefined when nothing is there.
             */
            const mentionOf: MentionOf = (index) => existing.get(index)?.mention ?? placedMention(index);
            // A node already on the canvas fills a slot with what it holds there.
            const sources = proposal.nodes.map((node, i) => {
              const view = named.has(i) ? live.nodes.find((one) => one.id === nodeIds[i]) : undefined;
              const data = view?.data as { content?: unknown; coverUrl?: unknown; duration?: unknown } | undefined;
              return typeof data?.content === 'string' && data.content !== ''
                ? {
                  ...node,
                  material: data.content,
                  materialMedia: {
                    coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : null,
                    width: null,
                    height: null,
                    duration: typeof data.duration === 'number' ? data.duration : null,
                    mimeType: null,
                    size: null,
                  },
                }
                : node;
            });
            proposal.nodes.forEach((node, i) => {
              const id = nodeIds[i];
              if (!id || removed.has(i)) return;
              // A written node's words are its body, not a prompt: nothing generates there, and the body is what
              // the user reads and edits. One a template lands on keeps its own.
              if (node.role === 'written') {
                const body = node.prompt && (fresh[i] || named.has(i)) ? ensureTextBody(projectId, spaceId, id) : null;
                if (body && node.prompt) writePlainTextIntoBody(body, promptPlainText(node.prompt));
                return;
              }
              // A node already there that does not generate keeps what it holds.
              if (!fresh[i] && node.role !== 'generate') return;
              // A reused generation takes its fills too: a template input already
              // holding material lands in its slot this way (inner#1825 §4.1).
              // A template landing on a node keeps what the user picked into its slots.
              const into = named.has(i) ? slotEdgesInto(proposal.edges, i).map((edge) => edge.into) : [];
              writeProposalSlots(projectId, spaceId, id, node, sources, into);
              const mode = node.mode;
              if (!mode) return;
              // Words sent into a song model's lyrics box are @'d there, the way
              // the user would @ them, and nowhere else.
              const lyrics = proposal.edges.filter((edge) => edge.toIndex === i && edge.into === PANEL_EDITOR_PARAM);
              const lyricsBox = lyrics.length > 0 ? getLyricsFragment(projectId, spaceId, id, mode) : null;
              // One line each, the way a user @'ing them by hand would: two
              // mentions on one line send their words run together.
              const lyricsLines = lyrics.flatMap((edge, k) =>
                k === 0 ? [{ ref: edge.fromIndex }] : [{ text: '\n' }, { ref: edge.fromIndex }],
              );
              if (lyricsBox) writeProposalPrompt(lyricsBox, lyricsLines, mentionOf);
              // A video proposal carrying shots is on Multi-shot, one without on Single shot (inner#2192); a
              // node already there changes only when the proposal gives it words, shots or one prompt.
              if (node.type === 'video' && (fresh[i] || node.shots !== undefined || node.prompt !== undefined)) setNodeShots(projectId, spaceId, id, node.shots !== undefined);
              // A model drawing no prompt box shows nothing written there; the
              // card lists its marks instead.
              if (node.takesPrompt === false) return;
              // The main prompt goes into the proposal's own mode (#2218), then
              // each shot.
              const fragment = getPromptFragment(projectId, spaceId, id, mode);
              if (fragment && node.prompt) writeProposalPrompt(fragment, node.prompt, mentionOf);
              if (fragment && node.lines) writeDialogueLines(fragment, node.lines, mentionOf);
              if (node.shots) {
                const shotFragments = setStoryboardShots(projectId, spaceId, id, node.shots.map((shot) => shot.duration));
                node.shots.forEach((shot, k) => {
                  const target = shotFragments[k];
                  if (target) writeProposalPrompt(target, shot.prompt, mentionOf);
                });
              }
            });
            // A card that changes nodes already here marks what it landed on, so pressed again it finds it.
            if (card !== undefined && named.size > 0) {
              proposal.nodes.forEach((node, at) => {
                const id = nodeIds[at];
                if (id && !removed.has(at) && (fresh[at] || node.before !== undefined)) setNodeLandedBy(projectId, spaceId, id, { card, at });
              });
            }
            // Edges and nodes the proposal deletes go last, a deleted node with
            // every edge it has, as the canvas's own delete takes them (inner#2039).
            const unwired = new Set(live.edges.filter((edge) => gone.has(edge.source) || gone.has(edge.target)).map((edge) => edge.id));
            for (const { fromIndex, toIndex } of proposal.removeEdges ?? []) {
              const edge = live.edges.find((one) => one.source === nodeIds[fromIndex] && one.target === nodeIds[toIndex]);
              if (edge) unwired.add(edge.id);
            }
            if (gone.size > 0 || unwired.size > 0) removeElements(projectId, spaceId, [...gone], [...unwired]);
            // The new nodes join that group last, and its frame grows
            // to keep its padding around them.
            if (joinGroup) {
              const added = proposal.nodes.flatMap((_, i) => (fresh[i] && spots[i] ? [{ id: nodeIds[i], rect: spots[i] }] : []));
              for (const { id, rect } of added) {
                setNodeParent(projectId, spaceId, id, joinGroup.id, { x: rect.x - joinGroup.rect.x, y: rect.y - joinGroup.rect.y });
              }
              for (const growth of planGroupGrowth([{ groupId: joinGroup.id, rect: joinGroup.rect, memberRects: added.map((one) => one.rect) }])) {
                expandGroup(projectId, spaceId, growth.groupId, growth.position, growth.width, growth.height);
              }
            }
          } catch (error) {
            tr.meta.set(CANVAS_ROLLED_BACK, true);
            throw error;
          }
        });
      } catch (error) {
        // The rollback takes back this client's own writes of this tick, which
        // the gate already let in: it must never be refused half way, so it
        // goes as a removal, which every state but a rebuild admits.
        writeSpaceDoc(docName.canvasSpace(projectId, spaceId), { kind: 'remove' }, () => {
          rollback.undo();
        });
        throw error;
      } finally {
        rollback.destroy();
      }
      if (!written.ok) return written;
      // The deletion ran, so what the removed nodes held is reported as deleted (inner#1790), silently, as the canvas does.
      const deleted = live.nodes.filter((view) => gone.has(view.id));
      /**
       * A node as the deleted-asset report reads it.
       * @param view - The node.
       * @returns Its id, type and data.
       */
      const assetLike = (view: CanvasNodeView): AssetNodeLike => ({ id: view.id, type: view.type, data: view.data as AssetNodeLike['data'] });
      const entries = deleted.length === 0 ? [] : computeDeletedAssetEntries(deleted.map(assetLike), live.nodes.map(assetLike), spaceId);
      if (entries.length > 0) void assetsApi.reportDeleted({ projectId, entries }).catch(() => undefined);
      fetchTemplateResources(projectId, spaceId, proposal, nodeIds, fresh, (key) => toast.error(t(key)));
      // Words in braces are the user's to write. Saying so is all: what
      // they leave as it is goes out as it is (inner#977). A proposal's
      // references land as mentions and its notes show in the box, so only
      // braces are left to point at (inner#1315). Where no prompt box is drawn
      // nothing was written, and the card is where the marks are.
      const toFill = proposal.nodes.some(
        (node) => node.takesPrompt !== false && proposalMarkSegments(node).some((segment) => segment.slot?.kind === 'tweak'),
      );
      if (toFill) toast.info(t('canvas.generatePanel.editProposalMarks'));
      return {
        nodeIds,
        ...(groupId === undefined ? {} : { groupId }),
        ...(bounds === undefined ? {} : { bounds }),
        rects: proposal.nodes.map((_, i) => spots[i] ?? { x: start.x, y: start.y, ...EMPTY_NODE_SIZE }),
      };
    },
    [projectId, spaceId, createNodeAt, userId, t, catalog],
  );
  return {
    createNodeAt,
    createUploadNodeAt,
    pasteTextAt,
    pastePayload,
    stepPaste,
    placeProposalAt,
  };
}

/** An existing Group as it is in the document when a paste writes. */
interface LiveGroup {
  position: { x: number; y: number };
  locked: boolean;
}

/**
 * Settle a paste's clones where they land, at write time. A lone member
 * rejoins its existing Group only while that Group is in the document and
 * unlocked, measured where the Group is now; otherwise the copy goes to the
 * top level at the canvas position it had inside the Group. Then every clone
 * is measured where it is painted (inner#1235 A20), so a member of a cloned
 * Group landing on a taken spot steps the batch too; only the nodes that sit
 * on the canvas by themselves move — top-level clones and lone members
 * rejoining an existing Group — and members of a cloned Group follow it.
 * @param clones - The clones.
 * @param idMap - Source id → clone id.
 * @param externalParentAbs - Where each existing Group was when the copy was made.
 * @param groupNow - An existing Group as the document holds it now, or undefined once it is gone.
 * @param stepPaste - How far a batch at these corners steps.
 * @returns The clones at their final positions.
 */
function stepClones(
  clones: ReadonlyArray<SnapshotNode>,
  idMap: ReadonlyMap<string, string>,
  externalParentAbs: ReadonlyMap<string, { x: number; y: number }>,
  groupNow: (id: string) => LiveGroup | undefined,
  stepPaste: (corners: ReadonlyArray<{ x: number; y: number }>) => { dx: number; dy: number },
): ReadonlyArray<SnapshotNode> {
  const fresh = new Set(idMap.values());
  const nodes = clones.map((node): SnapshotNode => {
    if (node.parentId === undefined || fresh.has(node.parentId)) return node;
    const group = groupNow(node.parentId);
    if (group !== undefined && !group.locked) return node;
    // A clone keeps an existing Group's id only when that Group is in externalParentAbs.
    const parent = group?.position ?? externalParentAbs.get(node.parentId)!;
    const { parentId: _left, ...rest } = node;
    return { ...rest, position: { x: parent.x + node.position.x, y: parent.y + node.position.y } };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  /**
   * Whether a clone sits on the canvas by itself rather than inside a cloned Group.
   * @param node - The clone.
   * @returns True for a top-level clone or a member of an existing Group.
   */
  const moves = (node: SnapshotNode): boolean => node.parentId === undefined || !fresh.has(node.parentId);
  const corners = nodes.map((node) => {
    if (node.parentId === undefined) return node.position;
    const parent = byId.get(node.parentId)?.position ?? groupNow(node.parentId)?.position;
    return parent === undefined ? node.position : { x: parent.x + node.position.x, y: parent.y + node.position.y };
  });
  const step = stepPaste(corners);
  if (step.dx === 0 && step.dy === 0) return nodes;
  return nodes.map((node) =>
    moves(node) ? { ...node, position: { x: node.position.x + step.dx, y: node.position.y + step.dy } } : node,
  );
}

/**
 * An existing Group as the document holds it now.
 * @param nodesMap - The canvas `nodesMap`.
 * @param id - The Group's id.
 * @returns Its position and lock, or undefined when it is gone.
 */
function liveGroup(nodesMap: Y.Map<Y.Map<unknown>>, id: string): LiveGroup | undefined {
  const group = nodesMap.get(id);
  if (!(group instanceof Y.Map)) return undefined;
  const data = group.get('data');
  return {
    position: group.get('position') as { x: number; y: number },
    locked: data instanceof Y.Map && data.get('locked') === true,
  };
}
