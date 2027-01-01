// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readCanvasOf } from '@web/spaces/canvas/canvas-node-fields';
import {
  type ChatAttachedChip,
  dialogueSideOf,
  dialogueSpeakers,
  dialogueText,
  isGenerationNodeType,
  isMediaAnnotationNodeType,
  MEDIA_ANNOTATION_THREADS_KEY,
  RETIRED_NODE_FIELDS,
  mentionPlainText,
  type ModelCatalog,
  poseSceneOf,
  storedParagraphWords,
  templateStyleEdited,
  type TemplateStyleIdentity,
  templateStyleOf,
  withCurrentModelNames,
  writtenMark,
} from '@breatic/shared';
import { bodyToPlainText } from '@breatic/shared/canvas/text-body';
import { catalogEntryOf } from '@breatic/shared/mini-tools';
import * as Y from 'yjs';

import type { CanvasEdge, CanvasNodeView } from '@web/data/yjs/canvas-space';
import { clipAttachmentName, hashOf } from '@web/lib/attachment-naming';
import type { ContentNodeView } from '@web/data/yjs/node-view';
import type { KeyPlan } from '@web/data/api/byok';
import { toAbsolutePosition } from '@web/spaces/canvas/group-geometry';
import { currentGeneration } from '@web/spaces/canvas/generate/current-generation';
import { deriveReferences } from '@web/spaces/canvas/generate/derive-references';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';
import { annotationsForAgent } from '@web/spaces/canvas/media-annotation/media-annotation-agent';
import { PROMPT_NOTE_LABEL_ATTR, PROMPT_NOTE_NODE } from '@web/features/prompt-note/prompt-note';
import {
  chipDisplayText,
  MENTION_KIND_ATTR,
} from '@web/spaces/canvas/generate/reference-mention';
import { MENTION_SOURCE_ID_ATTR } from '@web/features/reference-mention/mention-node';
import { SPEAKER_ATTR } from '@web/spaces/canvas/generate/dialogue-line';
import { MENTION_OPTIONAL_ATTR } from '@web/spaces/canvas/generate/optional-paragraph';
import type { TrayItem } from '@web/stores/chat-attachments';

/** The node kinds the chat can be handed; a group comes with its members. */
const ATTACHABLE = new Set<string>(['text', 'image', 'audio', 'video', 'annotation', 'group']);

/** What the pick reads beyond the canvas view (#2218). */
export interface NodeReaders {
  /** A node's stored data map, or null for a node that is gone. */
  dataOf: (nodeId: string) => Y.Map<unknown> | null;
  /** The model catalog, to resolve what each node would run right now. */
  catalog: ModelCatalog;
  /** The first voice of a model's list, which an audio node sends when nobody picked one. */
  firstVoiceOf: (model: string) => { id: string } | null | undefined;
  /** Whose key the Project's runs use, which decides whether a draft is one; undefined when it was not read. */
  keyPlan?: KeyPlan;
}

/** The name a chip is read as, from its source's id and the name stored on the chip; undefined for a chip that reads as nothing. */
type NameOf = (id: string, stored: string) => string | undefined;

/**
 * A reference mention read as the name its chip goes by, marked when it is of
 * an optional template input, and a note as its words in the form a template
 * writes it.
 * @param element - An element inside a prompt.
 * @param nameOf - The name a chip is read as.
 * @returns The text, or undefined for anything else and a chip that reads as nothing.
 */
function mentionText(element: Y.XmlElement, nameOf: NameOf): string | undefined {
  // A note is handed over too: the agent is given everything the node holds.
  if (element.nodeName === PROMPT_NOTE_NODE) return writtenMark({ kind: 'note', label: String(element.getAttribute(PROMPT_NOTE_LABEL_ATTR) ?? '') });
  const shown = chipDisplayText(element, String(element.getAttribute(MENTION_KIND_ATTR) ?? ''));
  if (shown === undefined) return undefined;
  const name = nameOf(String(element.getAttribute(MENTION_SOURCE_ID_ATTR) ?? ''), shown.slice(1));
  if (name === undefined) return undefined;
  const text = `@${name}`;
  // A mention of an optional template input says so: its paragraph is not sent while that node is empty (inner#1811).
  // Yjs types attributes as strings; the mark is stored as the boolean true.
  const optional: unknown = element.getAttribute(MENTION_OPTIONAL_ATTR);
  return optional === true ? `${text} (optional)` : text;
}

/**
 * A dialogue's prompt read out as the script it sends (inner#1825 design
 * 8.5): its notes as they are, then each line after its speaker's name.
 * @param fragment - The prompt.
 * @param speakers - The speakers, from speaker 1.
 * @param nameOf - The name a chip is read as.
 * @returns The words.
 */
function dialogueWords(fragment: Y.XmlFragment, speakers: readonly { speaker: string }[], nameOf: NameOf): string {
  // One line per block: neither a line nor a note holds a line break.
  const texts = bodyToPlainText(fragment, (element) => mentionText(element, nameOf)).split('\n');
  const notes: string[] = [];
  const lines: Array<{ speaker: number | null; text: string }> = [];
  fragment.toArray().forEach((block, at) => {
    const text = texts[at] ?? '';
    if (!(block instanceof Y.XmlElement) || block.nodeName !== 'paragraph') {
      notes.push(text);
      return;
    }
    const speaker = Number(block.getAttribute(SPEAKER_ATTR));
    lines.push({ speaker: Number.isInteger(speaker) ? speaker : null, text });
  });
  return [...notes, dialogueText(lines, speakers)].join('\n');
}

/**
 * Each mode's template style, read off its prompt's style paragraph
 * (inner#2196): a key of its own, so the prompts stay their words and a
 * canvas cut down by level of detail still hands the style over. Each is
 * the style's identity and whether it was edited, read from the paragraph's
 * words against the record's.
 * @param stored - The node's stored data.
 * @returns `templateStyles` by mode, or nothing for a node with no style paragraph.
 */
function templateStylesEntry(stored: Y.Map<unknown> | null | undefined): { templateStyles?: Record<string, TemplateStyleIdentity & { edited: boolean }> } {
  const prompts = stored?.get('prompts');
  if (!(prompts instanceof Y.Map)) return {};
  const styles: Record<string, TemplateStyleIdentity & { edited: boolean }> = {};
  prompts.forEach((fragment, mode) => {
    if (!(fragment instanceof Y.XmlFragment)) return;
    for (const block of fragment.toArray()) {
      const record = templateStyleOf(block);
      if (record !== null) {
        const { words: _words, ...identity } = record;
        styles[mode] = { ...identity, edited: templateStyleEdited(record, storedParagraphWords(block)) };
        return;
      }
    }
  });
  return Object.keys(styles).length === 0 ? {} : { templateStyles: styles };
}

/**
 * The node's prompts as plain data, its current mode's read as a dialogue
 * when it is on the dialogue side of its model.
 * @param node - The node.
 * @param stored - Its stored data map.
 * @param catalog - The model catalog.
 * @param nameOf - The name a chip is read as.
 * @returns The prompts, or undefined when the node keeps none.
 */
function promptsOf(node: CanvasNodeView, stored: Y.Map<unknown>, catalog: ModelCatalog, nameOf: NameOf): unknown {
  const prompts = stored.get('prompts');
  const words = plain(prompts, nameOf);
  const view = node.data as ContentNodeView;
  const model = view.model;
  const fragment = prompts instanceof Y.Map && view.mode !== undefined ? prompts.get(view.mode) : undefined;
  if (model === undefined || !(fragment instanceof Y.XmlFragment) || typeof words !== 'object' || words === null) return words;
  const entry = catalogEntryOf(catalog, model);
  const record = view.paramsByModel?.[model] ?? {};
  if (!dialogueSideOf(entry, record)) return words;
  return { ...words, [view.mode as string]: dialogueWords(fragment, dialogueSpeakers(entry, record), nameOf) };
}

/**
 * A stored value as plain data: fragments become their words, maps objects
 * and arrays arrays, all the way down.
 * @param value - A value from a node's data map.
 * @param nameOf - The name a chip is read as.
 * @returns Its plain form.
 */
function plain(value: unknown, nameOf: NameOf): unknown {
  if (value instanceof Y.XmlFragment) return bodyToPlainText(value, (element) => mentionText(element, nameOf));
  if (value instanceof Y.Map) {
    return Object.fromEntries([...value.entries()].map(([key, inner]) => [key, plain(inner, nameOf)]));
  }
  if (value instanceof Y.Array) return value.toArray().map((inner) => plain(inner, nameOf));
  return value;
}

/**
 * The ids a pick stands for: a group brings its members along.
 * @param nodes - Every node on the canvas.
 * @param picked - The ids that were picked, in order.
 * @returns Node ids, each once, in the order they were reached.
 */
function expand(nodes: readonly CanvasNodeView[], picked: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  /**
   * Keep an id the first time it is reached.
   * @param id - The node id.
   */
  const add = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const id of picked) {
    add(id);
    if (byId.get(id)?.type === 'group') {
      for (const n of nodes) if (n.parentId === id) add(n.id);
    }
  }
  return out;
}

/**
 * What a node is called on the card and in its preview.
 * @param type - The node's type.
 * @param data - The node's data, from the canvas or from a stored snapshot.
 * @param data.name - Its name, when it has one.
 * @param data.content - A note's words.
 * @returns Its name, or for a note its own words cut short, or its type.
 */
export function nodeNameOf(type: string, data: { name?: unknown; content?: unknown }): string {
  const named = typeof data.name === 'string' ? data.name.trim() : '';
  if (named) return named;
  if (type === 'annotation' && typeof data.content === 'string') {
    return clipAttachmentName(mentionPlainText(data.content).trim());
  }
  return type;
}

/**
 * A short, stable id for a set of node ids, whatever order they came in.
 * @param ids - The node ids.
 * @returns The same string for the same set.
 */
export function pickId(ids: readonly string[]): string {
  return `canvas-${ids.length}-${hashOf(ids)}`;
}

/** The picked nodes and the links between them, as the agent reads them. */
export type PickSnapshot = {
  nodes: Array<Record<string, unknown> & { id: string }>;
  edges: CanvasEdge[];
};

/**
 * The picked piece of the canvas as the agent reads it: the picked nodes as
 * they are -- each with where it sits, the group it is in and its data -- and
 * the links between them. The data is everything the node stores -- every
 * mode's prompt and lyrics and the video node's shots, whatever the model in
 * use takes -- with fragments as plain text, and a generating node also says
 * what it would run right now (#2218), so the agent can tell what is written
 * from what is in effect. A chip in its words reads as the name its source has
 * now, as a panel shows it once it syncs its chips; the name stored on the
 * chip is a copy, read only for a source with no name. A chip whose source is
 * not wired into the node reads as nothing: a panel takes it out, and a run
 * sends nothing for it. The names each node's chips were read as go with it,
 * as `mentions`.
 * @param graph - The canvas, read fresh.
 * @param graph.nodes - Every node on it.
 * @param graph.edges - Every link on it.
 * @param picked - The ids that were picked; a group brings its members.
 * @param readers - Reads what the view does not carry.
 * @param asRead - Names to read chips as in place of the ones now, by source
 *   id: an earlier read's `mentions`, to compare against that read.
 * @returns The snapshot, or null when nothing picked can be handed over.
 */
export function snapshotOfPick(
  graph: { nodes: readonly CanvasNodeView[]; edges: readonly CanvasEdge[] },
  picked: readonly string[],
  readers: NodeReaders,
  asRead: Readonly<Record<string, string>> = {},
): PickSnapshot | null {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  /**
   * Where a node sits on the canvas: a member's stored position is relative
   * to its group, which need not be in the pick.
   * @param node - The node.
   * @returns Its canvas position.
   */
  const canvasPosition = (node: CanvasNodeView): { x: number; y: number } => {
    const group = node.parentId ? byId.get(node.parentId) : undefined;
    return group ? toAbsolutePosition(node.position, group.position) : node.position;
  };
  const nodes = expand(graph.nodes, picked).flatMap((id) => {
    const node = byId.get(id);
    return node && ATTACHABLE.has(node.type) ? [node] : [];
  });
  if (nodes.length === 0) return null;
  const ids = new Set(nodes.map((n) => n.id));
  /**
   * One node as handed over.
   * @param node - The node.
   * @returns Its snapshot entry.
   */
  const entry = (node: CanvasNodeView): Record<string, unknown> & { id: string } => {
    const stored = readers.dataOf(node.id);
    const mentions: Record<string, string> = {};
    let wired: Set<string> | undefined;
    /**
     * The name a chip of this node is read as, noted down.
     * @param id - Its source.
     * @param label - The name stored on it.
     * @returns The name, or undefined when its source is not wired into this node.
     */
    const nameOf: NameOf = (id, label) => {
      wired ??= new Set(deriveReferences(node.id, graph.nodes, graph.edges, new Map()).map((row) => row.sourceNodeId));
      if (!wired.has(id)) return undefined;
      const now = (byId.get(id)?.data as { name?: unknown } | undefined)?.name;
      return (mentions[id] ??= asRead[id] ?? (typeof now === 'string' && now !== '' ? now : label));
    };
    // The stored data wins over the view, so a node saved on a retired model is
    // read under its replacement here too, as the view reads it (#1521).
    const data: Record<string, unknown> = withCurrentModelNames({
      ...(node.data as unknown as Record<string, unknown>),
      ...(stored ? (plain(stored, nameOf) as Record<string, unknown>) : {}),
      ...(stored?.has('prompts') === true ? { prompts: promptsOf(node, stored, readers.catalog, nameOf) } : {}),
      ...templateStylesEntry(stored),
    });
    // A retired feature's fields stay in old documents but are never sent to a model.
    for (const key of RETIRED_NODE_FIELDS) delete data[key];
    // A sticky's mentions go over as the "@name" a person reads, in its words and every reply (inner#2342).
    if (node.type === 'annotation') {
      if (typeof data.content === 'string') data.content = mentionPlainText(data.content);
      if (Array.isArray(data.replies)) {
        data.replies = data.replies.map((reply: unknown) => {
          const said = (reply as { content?: unknown } | null)?.content;
          return typeof said === 'string' ? { ...(reply as object), content: mentionPlainText(said) } : reply;
        });
      }
    }
    // A pose image's figures go over as the words sent with the picture; bone angles say nothing to the agent (inner#1827).
    const pose = poseSceneOf(data.pose);
    if (pose === undefined) delete data.pose;
    else data.pose = poseWords(pose, nodeNameOf(node.type, data));
    // A media node's threads go over as its annotations, read and marked
    // against the picture it shows now (inner#2222 design §4.2).
    if (isMediaAnnotationNodeType(node.type)) {
      const content = typeof data.content === 'string' ? data.content : undefined;
      data.annotations = annotationsForAgent(data[MEDIA_ANNOTATION_THREADS_KEY], { kind: node.type, content });
      delete data[MEDIA_ANNOTATION_THREADS_KEY];
    }
    const current = isGenerationNodeType(node.type)
      ? currentGeneration(
        node.type,
          node.data as ContentNodeView,
          readers.catalog,
          readers.firstVoiceOf,
          readers.keyPlan,
      )
      : null;
    return {
      id: node.id,
      type: node.type,
      position: canvasPosition(node),
      ...(node.parentId ? { parentId: node.parentId } : {}),
      data,
      ...(current ? { current } : {}),
      ...(Object.keys(mentions).length > 0 ? { mentions } : {}),
    };
  };
  return {
    nodes: nodes.map(entry),
    edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
  };
}

/**
 * The item handed to the chat when a piece of the canvas is added to the
 * agent. One press is one item, holding {@link snapshotOfPick}. Named after
 * the node or group when one was picked, and left unnamed for several, which
 * the card counts.
 * @param graph - The canvas, read fresh.
 * @param graph.nodes - Every node on it.
 * @param graph.edges - Every link on it.
 * @param picked - The ids that were picked.
 * @param readers - Reads what the view does not carry.
 * @param space - The canvas the nodes are on; its read record rides along for
 *   a proposal on them to be checked against (inner#2039). A pasted clipboard
 *   is on no canvas and carries none.
 * @param space.id - Its Space id.
 * @param space.name - Its name.
 * @returns The ready item, or null when nothing picked can be handed over.
 */
export function itemForPick(
  graph: { nodes: readonly CanvasNodeView[]; edges: readonly CanvasEdge[] },
  picked: readonly string[],
  readers: NodeReaders,
  space?: { id: string; name: string },
): TrayItem | null {
  const snapshot = snapshotOfPick(graph, picked, readers);
  if (snapshot === null) return null;
  const ids = new Set(snapshot.nodes.map((n) => n.id));
  const lead = picked.length === 1 ? graph.nodes.find((n) => n.id === picked[0]) : undefined;
  const name = lead && ids.has(lead.id) ? nodeNameOf(lead.type, lead.data) : '';
  const id = pickId([...ids]);
  const chip: ChatAttachedChip = { id, type: 'canvas', name, data_snapshot: space === undefined ? snapshot : { ...snapshot, read: readCanvasOf(snapshot.nodes, graph.edges, space) } };
  return { id, name, type: 'canvas', status: 'ready', chip };
}
