// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The six media fields a result puts on a node besides its content (#2184).
 *
 * Two writers put a result on a node: collab when a task settles, and the
 * canvas when a user restores a history row or replaces from the task list.
 * Both go through this function, so the same result leaves the node holding
 * the same fields whichever way it arrived.
 */

import type * as Y from 'yjs';

import type { NodeTaskResult } from '@shared/types/canvas-node.js';

/** A result's media fields, everything it carries besides the content and the draft it may be. */
export type NodeMediaFields = Omit<NodeTaskResult, 'content' | 'draft'>;

/**
 * The node-data keys {@link writeNodeMedia} owns, which describe the content
 * itself, or on a node with no content yet the result planned for it.
 */
export const NODE_MEDIA_KEYS = ['coverUrl', 'mediaWidth', 'mediaHeight', 'duration', 'mimeType', 'size'] as const;

/**
 * Write a result's media fields onto a node, removing each one it has no value
 * for.
 *
 * A field the medium has no number for is absent on the node, which is not the
 * same as holding null: the node's data declares these optional and a reader
 * renders whatever is there. Removing is also what takes the previous result's
 * numbers away when this one has none. `width` / `height` land as
 * `mediaWidth` / `mediaHeight`, since `width` / `height` are a Group's own
 * footprint on the canvas and every node's fields share one map.
 * @param data - The node's data map.
 * @param media - The result's media fields.
 */
export function writeNodeMedia(data: Y.Map<unknown>, media: NodeMediaFields): void {
  for (const [key, value] of nodeMediaEntries(media)) setOrRemove(data, key, value);
}

/**
 * A result's media fields under the node-data keys they land on.
 * @param media - The result's media fields.
 * @returns Each node key with its value, null when the medium has none.
 */
export function nodeMediaEntries(media: NodeMediaFields): Array<[(typeof NODE_MEDIA_KEYS)[number], string | number | null]> {
  return [
    ['coverUrl', media.coverUrl],
    ['mediaWidth', media.width],
    ['mediaHeight', media.height],
    ['duration', media.duration],
    ['mimeType', media.mimeType],
    ['size', media.size],
  ];
}

/**
 * The media fields a node's data holds, read back from the keys
 * {@link nodeMediaEntries} writes them under.
 * @param data - The node's data.
 * @returns Each field, null when the node holds none of that type.
 */
export function nodeMediaOf(data: Readonly<Record<string, unknown>>): NodeMediaFields {
  /**
   * A text field.
   * @param value - The stored value.
   * @returns It, or null.
   */
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  /**
   * A number field.
   * @param value - The stored value.
   * @returns It, or null.
   */
  const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
  return {
    coverUrl: text(data.coverUrl),
    width: num(data.mediaWidth),
    height: num(data.mediaHeight),
    duration: num(data.duration),
    mimeType: text(data.mimeType),
    size: num(data.size),
  };
}

/**
 * Write one optional field, or take it away when there is no value.
 * @param data - The node's data map.
 * @param key - The field.
 * @param value - The value, null when the medium has none.
 */
function setOrRemove(data: Y.Map<unknown>, key: string, value: string | number | null): void {
  if (value === null) data.delete(key);
  else data.set(key, value);
}
