// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a paste sends to the server and how its answer is written back
 * (inner#1349, design 5.4 and 5.10).
 *
 * Every string anywhere in a copy that names an object in our storage is sent,
 * so a field added to nodes later is registered and rewritten without anyone
 * listing it. A video and its cover travel as a pair — any object holding a
 * stored `content` with a stored `coverUrl` (the node, a result) or a stored
 * `url` with a stored `cover` (a slot) — because the server registers the
 * cover with the video it belongs to.
 */

import { isStoredObjectUrl, nodeMediaEntries, type NodeMediaFields, type PasteHistoryItem, type PastePair } from '@breatic/shared';

import type { SnapshotNode } from '@web/data/yjs/canvas-space';
import { validResultCells } from '@web/data/yjs/node-view';

/** The addresses one paste sends. */
export interface PasteAddresses {
  /** Addresses that are not one half of a pair, each once. */
  urls: string[];
  /** Video and cover pairs, each once. */
  pairs: PastePair[];
}

/** Node types whose `content` is a media address. */
const MEDIA_TYPES = new Set(['image', 'video', 'audio']);

/**
 * The keys of a media address and its cover in one record: a slot's, and a
 * node's or a result's.
 */
const PAIR_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['url', 'cover'],
  ['content', 'coverUrl'],
];

/**
 * Whether a value is a plain record.
 * @param value - Any value.
 * @returns True for a non-null, non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Collect the storage addresses of a set of copies.
 * @param nodes - The copies.
 * @returns Standalone addresses and video/cover pairs.
 */
export function collectAddresses(nodes: ReadonlyArray<SnapshotNode>): PasteAddresses {
  const urls = new Set<string>();
  const pairs = new Map<string, PastePair>();
  /**
   * Record a pair once.
   * @param url - The media address.
   * @param cover - Its cover.
   */
  const pair = (url: string, cover: string): void => {
    pairs.set(`${url}\n${cover}`, { url, cover });
  };
  /**
   * Walk a value, collecting addresses.
   * @param value - Any snapshot value.
   */
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (isStoredObjectUrl(value)) urls.add(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!isRecord(value)) return;
    const keys = PAIR_KEYS.find(([media, cover]) => {
      const url = value[media];
      const poster = value[cover];
      return typeof url === 'string' && typeof poster === 'string' && isStoredObjectUrl(url) && isStoredObjectUrl(poster);
    });
    if (keys !== undefined) pair(value[keys[0]] as string, value[keys[1]] as string);
    for (const [key, entry] of Object.entries(value)) {
      if (keys?.includes(key)) continue;
      walk(entry);
    }
  };
  for (const node of nodes) walk(node.data);
  return { urls: [...urls], pairs: [...pairs.values()] };
}

/**
 * Rewrite every mapped address in a set of copies. An address mapped to
 * `null` (a cover that could not be registered) is removed from a field and
 * cleared in an element attribute.
 * @param nodes - The copies.
 * @param map - Old address → new address, or null.
 * @returns The rewritten copies.
 */
export function replaceAddresses(
  nodes: ReadonlyArray<SnapshotNode>,
  map: ReadonlyMap<string, string | null>,
): SnapshotNode[] {
  /**
   * Rewrite a value.
   * @param value - Any snapshot value.
   * @param keepNull - Whether a field mapped to null stays as null (element attributes).
   * @returns The rewritten value; `undefined` drops a field.
   */
  const walk = (value: unknown, keepNull: boolean): unknown => {
    if (typeof value === 'string') {
      if (!map.has(value)) return value;
      const next = map.get(value) ?? null;
      return next === null && !keepNull ? undefined : next;
    }
    if (Array.isArray(value)) return value.map((entry) => walk(entry, keepNull));
    if (!isRecord(value)) return value;
    // An element's attributes keep a cleared address as null; the editor
    // reads a missing attribute and a null one the same way.
    const inElement = typeof value.el === 'string';
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const next = walk(entry, keepNull || (inElement && key === 'attrs'));
      if (next !== undefined) out[key] = next;
    }
    return out;
  };
  return nodes.map((node) => ({ ...node, data: walk(node.data, false) as Record<string, unknown> }));
}

/**
 * Give each copy the media fields it lacks from what the target Studio's
 * ledger holds for its content (inner#1537): a document block carries only
 * the address. A field the copy already has is its own and stays.
 * @param nodes - The copies, their addresses already mapped.
 * @param media - The target Studio's ledger, by address.
 * @returns The copies with the missing fields filled.
 */
export function fillMissingMedia(
  nodes: ReadonlyArray<SnapshotNode>,
  media: Readonly<Record<string, NodeMediaFields>>,
): SnapshotNode[] {
  return nodes.map((node) => {
    const held = typeof node.data.content === 'string' ? media[node.data.content] : undefined;
    if (held === undefined) return node;
    const data = { ...node.data };
    for (const [key, value] of nodeMediaEntries(held)) {
      if (value !== null && !(key in data)) data[key] = value;
    }
    return { ...node, data };
  });
}

/**
 * The words of a text body tree, one line per block.
 * @param body - The body tag from a snapshot.
 * @returns Its plain text.
 */
export function bodyText(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.children)) return '';
  /**
   * The text inside one element.
   * @param node - A tree node.
   * @returns Its text.
   */
  const inner = (node: unknown): string => {
    if (!isRecord(node)) return '';
    if (Array.isArray(node.text)) {
      return node.text.map((op) => (isRecord(op) && typeof op.insert === 'string' ? op.insert : '')).join('');
    }
    return Array.isArray(node.children) ? node.children.map(inner).join('') : '';
  };
  return body.children.map(inner).join('\n');
}

/**
 * A media history item described by the numbers it carries.
 * @param nodeId - The copy.
 * @param content - The media address.
 * @param media - Its cover and numbers, as a node or a result holds them.
 * @param media.coverUrl - The cover.
 * @param media.width - The width.
 * @param media.height - The height.
 * @param media.mimeType - The content type.
 * @param media.size - The size in bytes.
 * @param media.duration - The duration in seconds.
 * @returns The item.
 */
function mediaItem(
  nodeId: string,
  content: string,
  media: { coverUrl?: unknown; width?: unknown; height?: unknown; mimeType?: unknown; size?: unknown; duration?: unknown },
): PasteHistoryItem {
  return {
    node_id: nodeId,
    kind: 'media',
    content,
    ...(typeof media.coverUrl === 'string' ? { coverUrl: media.coverUrl } : {}),
    ...(typeof media.width === 'number' ? { width: media.width } : {}),
    ...(typeof media.height === 'number' ? { height: media.height } : {}),
    ...(typeof media.mimeType === 'string' ? { mimeType: media.mimeType } : {}),
    ...(typeof media.size === 'number' ? { size: media.size } : {}),
    ...(typeof media.duration === 'number' ? { duration: media.duration } : {}),
  };
}

/**
 * The history each copy gets: a media copy with content gets an upload row
 * described by its own numbers, and one for every done result it carries, so
 * each can be put back (inner#2329); a text copy with words gets a snapshot row.
 * @param nodes - The copies.
 * @returns One item per thing a copy has to record.
 */
export function historyItems(nodes: ReadonlyArray<SnapshotNode>): PasteHistoryItem[] {
  const items: PasteHistoryItem[] = [];
  for (const node of nodes) {
    const data = node.data;
    if (node.type === 'text') {
      const words = bodyText(data.body);
      if (words.trim().length > 0) items.push({ node_id: node.id, kind: 'text', content: words });
      continue;
    }
    if (!MEDIA_TYPES.has(node.type)) continue;
    if (typeof data.content === 'string' && data.content !== '') {
      items.push(mediaItem(node.id, data.content, { ...data, width: data.mediaWidth, height: data.mediaHeight }));
    }
    for (const cell of validResultCells(data.results) ?? []) {
      if (cell.status === 'done') items.push(mediaItem(node.id, cell.result.content, cell.result));
    }
  }
  return items;
}
