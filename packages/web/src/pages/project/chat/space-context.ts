// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a message tells the Agent about the user's Spaces (inner#1413,
 * inner#2258), and how a Space's content is packed when the Agent reads it.
 *
 * A message carries no Space content. At the press, synchronously and from
 * what this tab already holds: the project's Spaces with the current one
 * first, which one is current, on a current canvas the nodes selected on it
 * by id, name and type, and on a current Timeline this tab has open the
 * playhead and the selected clip. Nothing is created and nothing is asked
 * for. Then, once the limits are read from the server, cut to them. The Agent
 * reads content itself (`space-request-read.ts`); a document and a canvas are
 * packed by the functions here, a document to its start and a canvas by level
 * of detail, and a Timeline by `timeline-read.ts`.
 */

import { isGenerationNodeType, SELECTED_NODE_NAME_MAX, spacesNewestFirst, t } from '@breatic/shared';
import { readTimelineContent } from '@breatic/shared/space-content';
import type { ChatCanvasDetail, ChatDocumentBlock, ChatSelectedNode, ChatSpace, ChatSpaceContext, ModelCatalog, ReadCanvas } from '@breatic/shared';
import type * as Y from 'yjs';

import { readEdges, readNodes, type CanvasEdge } from '@web/data/yjs/canvas-space';
import { readDocFacts } from '@web/data/yjs/collab-socket';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import { arrangeTimelineClips } from '@web/data/yjs/timeline-arrangement';
import { peekTimelineEditSession } from '@web/data/yjs/timeline-edit-session';
import type { KeyPlan } from '@web/data/api/byok';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { peekSceneSession } from '@web/data/yjs/scene-session';
import { snapshotOfPick, type PickSnapshot } from '@web/spaces/canvas/attach-nodes';
import { readCanvasOf } from '@web/spaces/canvas/canvas-node-fields';
import { modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import { pickReaders } from '@web/spaces/canvas/pick-for-agent';
import type { FirstVoiceOf } from '@web/spaces/canvas/generate/node-task-request';
import { cutEnd, fitCanvas, fitNodeOf } from '@web/pages/project/chat/canvas-fit';
import type { FitInput } from '@web/pages/project/chat/canvas-fit';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { timelineClipKind } from '@web/spaces/timeline/timeline-clip-name';
import { secondsOf, timelineClipNameOf } from '@web/pages/project/chat/timeline-read';
import type { ReadBlock } from '@web/spaces/document/document-blocks-read';

/** The user's Spaces as read at the press, before they are cut. */
export interface ReadSpaces {
  /** Every Space in the project, the current one first and the rest newest first. */
  spaces: ChatSpace[];
  /** The Space whose tab is active, if any. */
  currentId?: string;
  /** The nodes selected on the current Space when it is a canvas this tab holds synced. */
  selected?: ChatSelectedNode[];
  /** The objects selected in the current Space when it is a 3D Space this tab has open (inner#2488). */
  selectedObjects?: NonNullable<ChatSpaceContext['selected_objects']>;
  /** Where the user is on the current Space when it is a Timeline this tab has open (inner#1451). */
  timelineView?: NonNullable<ChatSpaceContext['timeline_view']>;
}

/** Where the read starts from. */
export interface SpaceContextSource {
  projectId: string;
  /** The Space whose tab is active, if any. */
  activeSpace: ProjectSpace | undefined;
  /** Every Space in the project. */
  spaces: readonly ProjectSpace[];
}

/** The limits the server reads, from `GET /chat/stream-config`. */
export interface SpaceContextLimits {
  spaceListMaxItems: number;
  selectedNodesMaxItems: number;
}

/**
 * A Space as the list names it.
 * @param space - The Space.
 * @returns Its id, name and kind.
 */
function listed(space: ProjectSpace): ChatSpace {
  return { id: space.id, name: space.name, kind: space.type };
}

/**
 * Whether this tab holds a document and has heard from the server about it.
 * Asked before anything reads it, so a closed Space gets no new document.
 * @param name - The document name.
 * @returns True when its content is the synced content.
 */
export function holdsSynced(name: string): boolean {
  return hasDoc(name) && readDocFacts(name).hasEverSynced;
}

/**
 * The nodes the user has selected on a canvas, as its own render buffer
 * holds them; a selected group brings its members.
 * @param spaceId - The canvas.
 * @param nodes - Every node on it.
 * @returns The ids.
 */
function selectedOn(spaceId: string, nodes: ReadonlyArray<{ id: string; parentId?: string }>): Set<string> {
  const ids = new Set(canvasGraphs.of(spaceId).getState().flowNodes.filter((n) => n.selected === true).map((n) => n.id));
  for (const n of nodes) if (n.parentId !== undefined && ids.has(n.parentId)) ids.add(n.id);
  return ids;
}

/** A canvas read: what is fitted for the Agent, and every link on the canvas, for the read record. */
export interface CanvasRead extends FitInput {
  links: readonly CanvasEdge[];
}

/**
 * A synced canvas's nodes and the links between them, each node with the run
 * settings of the model it would run and whether the user selected it, as a
 * read of Spaces the Agent asked for gives it.
 * @param doc - The canvas document, synced.
 * @param spaceId - The canvas, whose render buffer says what is selected.
 * @param catalog - The model catalog.
 * @param firstVoiceOf - Reads each model's first voice.
 * @param picked - Only these nodes, and a group's members with it; every node when absent.
 * @param keyPlan - Whose key the Project's runs use.
 * @returns The canvas and every link on it, empty when none of the nodes can be handed over.
 */
export function readCanvas(
  doc: Y.Doc,
  spaceId: string,
  catalog: ModelCatalog,
  firstVoiceOf: FirstVoiceOf,
  picked?: readonly string[],
  keyPlan?: KeyPlan,
): CanvasRead {
  const nodes = readNodes(doc);
  const links = readEdges(doc);
  const snapshot = snapshotOfPick(
    { nodes, edges: links },
    picked ?? nodes.map((n) => n.id),
    pickReaders(catalog, doc, firstVoiceOf, keyPlan),
  );
  if (snapshot === null) return { nodes: [], edges: [], links: [] };
  const selected = selectedOn(spaceId, nodes);
  return {
    nodes: snapshot.nodes.map((entry) => {
      const kind = typeof entry.type === 'string' ? entry.type : '';
      const model = (entry.current as { model?: unknown } | undefined)?.model;
      const descriptors = isGenerationNodeType(kind)
        ? modelsForModality(catalog, kind).find((m) => m.name === model)?.params
        : undefined;
      return fitNodeOf(entry, descriptors, selected.has(entry.id));
    }),
    edges: snapshot.edges,
    links,
  };
}

/** A canvas as it goes to the Agent: its content, its length before fitting, and how far it was cut. */
export interface FittedCanvas {
  content: string;
  total_chars: number;
  detail: ChatCanvasDetail;
}

/**
 * A canvas fitted to the limit by level of detail, and the read record the
 * server keeps beside it (inner#2039): each node's fields whole, and how the
 * fit handed it to the model.
 * @param canvas - The canvas.
 * @param max - The limit.
 * @param space - The canvas's Space.
 * @param space.id - Its id.
 * @param space.name - Its name.
 * @returns What goes, and the record.
 */
export function fitCanvasContent(canvas: CanvasRead, max: number, space: { id: string; name: string }): FittedCanvas & { canvas: ReadCanvas } {
  const fitted = fitCanvas(canvas, max);
  const record = {
    canvas: readCanvasOf(
      canvas.nodes.map((n) => n.whole as PickSnapshot['nodes'][number]),
      canvas.links,
      space,
      (id) => fitted.fits.get(id) ?? { partial: true, cut: [] },
    ),
  };
  // A canvas with nothing on it goes as empty, as an empty document does.
  if (canvas.nodes.length === 0) return { content: '', total_chars: 0, detail: fitted.detail, ...record };
  // Past the limit only once every node went unlisted, which the detail says:
  // the canvas goes as empty, saying how long it was.
  return { content: fitted.text.length > max ? '' : fitted.text, total_chars: fitted.total, detail: fitted.detail, ...record };
}

/** Content kept, and how long it was before it was cut. */
interface ClippedSpaceContent {
  text: string;
  total: number;
}

/**
 * Keep the first `max` UTF-16 code units of a text -- the unit the server's
 * limit check counts in.
 *
 * A cut that falls between the two halves of a surrogate pair keeps one fewer,
 * so the text never ends on half a character: some model providers refuse a
 * request carrying a lone surrogate.
 * @param text - The text.
 * @param max - How many code units may go.
 * @returns The text kept and its length before the cut.
 */
function clipSpaceContent(text: string, max: number): ClippedSpaceContent {
  if (text.length <= max) return { text, total: text.length };
  return { text: text.slice(0, cutEnd(text, max)), total: text.length };
}

/** A document as it goes: its content and the blocks the content shows. */
export interface ClippedDocument {
  content: string;
  total: number;
  blocks: ChatDocumentBlock[];
}

/**
 * A document's blocks as one text, each behind the `<!-- b:N -->` marker that
 * numbers it, cut to the limit. The block the limit falls in goes cut and
 * marked partial, and none after it go; a block whose marker the cut would
 * split goes not at all.
 * @param blocks - The blocks.
 * @param max - The limit.
 * @param first - The number the first of them has in the whole document, so a
 *   part of it keeps the numbers the whole would show.
 * @returns The content, its length before the cut, and the blocks it shows.
 */
export function clipDocument(blocks: readonly ReadBlock[], max: number, first = 1): ClippedDocument {
  const pieces = blocks.map((b, i) => `${i === 0 ? '' : '\n\n'}<!-- b:${String(first + i)} -->\n${b.markdown}`);
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
  let content = '';
  const shown: ChatDocumentBlock[] = [];
  for (const [i, piece] of pieces.entries()) {
    const { id, type, text, lossy } = blocks[i];
    if (content.length + piece.length <= max) {
      content += piece;
      shown.push({ id, type, text, lossy, partial: false });
      continue;
    }
    const kept = clipSpaceContent(piece, max - content.length).text;
    if (kept.length >= piece.length - blocks[i].markdown.length) {
      content += kept;
      shown.push({ id, type, text: '', lossy, partial: true });
    }
    break;
  }
  return { content, total, blocks: shown };
}

/**
 * The nodes selected on a canvas this tab holds synced, by id, name and
 * type; a selected group brings its members.
 * @param projectId - The project.
 * @param space - The canvas.
 * @returns The nodes, or none while the canvas has not synced here.
 */
function selectedNodesOn(projectId: string, space: ProjectSpace): ChatSelectedNode[] {
  const name = docName.canvasSpace(projectId, space.id);
  if (!holdsSynced(name)) return [];
  const nodes = readNodes(getDoc(name));
  const selected = selectedOn(space.id, nodes);
  return nodes
    .filter((n) => selected.has(n.id))
    .map((n) => {
      const named = (n.data as { name?: unknown }).name;
      return { id: n.id, name: typeof named === 'string' ? named : '', type: String(n.type) };
    });
}

/**
 * The objects selected in a 3D Space this tab has open (inner#2488), by id and name.
 * @param projectId - The project.
 * @param space - The 3D Space.
 * @returns The objects, in the order they were selected.
 */
function selectedObjectsOn(projectId: string, space: ProjectSpace): NonNullable<ReadSpaces['selectedObjects']> {
  const session = peekSceneSession(docName.threeDSpace(projectId, space.id));
  if (session === undefined) return [];
  const { objects, selectedIds } = session.getSnapshot();
  return selectedIds.flatMap((id) => objects.filter((one) => one.id === id).map(({ name }) => ({ id, name })));
}

/**
 * Where the user is on a Timeline this tab has open (inner#1451): the playhead its edit session holds, and the
 * selected clip at the length it plays, named as its track names it.
 * @param projectId - The project.
 * @param space - The Timeline.
 * @returns The view, or none while this tab has no edit session for it or its content cannot be read.
 * @throws {never} Never.
 */
function timelineViewOn(projectId: string, space: ProjectSpace): ReadSpaces['timelineView'] {
  const name = docName.timelineSpace(projectId, space.id);
  const session = peekTimelineEditSession(name);
  if (session === undefined || !hasDoc(name)) return undefined;
  let document;
  try {
    document = readTimelineContent(getDoc(name)).document;
  } catch {
    // Content this page cannot read (not set up yet, or from a newer release) has no playhead to tell; the Space
    // is still named as current.
    return undefined;
  }
  const fps = document.settings.fps;
  const view = { playhead_seconds: secondsOf(session.playhead(), fps) };
  const id = session.getSnapshot().selectedClipId;
  const web = session.webResolution();
  const clip = id === null ? undefined : arrangeTimelineClips(document, web)[id] ?? document.clips[id];
  if (clip === undefined) return view;
  return {
    ...view,
    selected_clip: {
      id: clip.id, name: timelineClipNameOf(clip, document, web, t).slice(0, SELECTED_NODE_NAME_MAX), kind: timelineClipKind(clip),
      seconds: [secondsOf(clip.startFrame, fps), secondsOf(clip.startFrame + clip.durationFrames, fps)],
    },
  };
}

/**
 * The user's Spaces as they stand at the press. Synchronous, and reads only
 * what this tab holds.
 * @param source - Where the read starts from.
 * @returns The Spaces, which one is current, and what is selected on it.
 */
export function readSpaceContext(source: SpaceContextSource): ReadSpaces {
  const current = source.activeSpace;
  const others = spacesNewestFirst(source.spaces).filter((s) => s.id !== current?.id).map(listed);
  if (current === undefined) return { spaces: others };
  const spaces = [listed(current), ...others];
  if (current.type === 'timeline') {
    const timelineView = timelineViewOn(source.projectId, current);
    return { spaces, currentId: current.id, ...(timelineView === undefined ? {} : { timelineView }) };
  }
  if (current.type === '3d') return { spaces, currentId: current.id, selectedObjects: selectedObjectsOn(source.projectId, current) };
  if (current.type !== 'canvas') return { spaces, currentId: current.id };
  return { spaces, currentId: current.id, selected: selectedNodesOn(source.projectId, current) };
}

/**
 * The read Spaces cut to the limits the server reads: the current Space and
 * the newest others up to the list's limit, and the first selected nodes up
 * to theirs, each with how many there were.
 * @param read - What was read at the press.
 * @param limits - The limits.
 * @returns What goes beside the message.
 */
export function clipSpaceContext(read: ReadSpaces, limits: SpaceContextLimits): ChatSpaceContext {
  const out: ChatSpaceContext = {
    spaces: read.spaces.slice(0, limits.spaceListMaxItems),
    spaces_total: read.spaces.length,
    ...(read.currentId === undefined ? {} : { current_space_id: read.currentId }),
    ...(read.timelineView === undefined ? {} : { timeline_view: read.timelineView }),
  };
  const objects = read.selectedObjects ?? [];
  if (objects.length > 0) return { ...out, selected_objects: objects.slice(0, limits.selectedNodesMaxItems), selected_objects_total: objects.length };
  const selected = read.selected ?? [];
  if (selected.length === 0) return out;
  return { ...out, selected_nodes: selected.slice(0, limits.selectedNodesMaxItems), selected_nodes_total: selected.length };
}
