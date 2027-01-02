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

import type { NodeResultCell, NodeTaskResult } from '@shared/types/canvas-node.js';

/** A result's media fields, everything it carries besides the content and the draft or pose it may be. */
export type NodeMediaFields = Omit<NodeTaskResult, 'content' | 'draft' | 'pose'>;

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
 * A record with each value it lacks taken from another; what it holds is its own and stays.
 * @param held - The record. An absent field and a null one both count as lacking.
 * @param values - The values, null where there is none.
 * @returns The record itself when it takes nothing, otherwise a filled copy.
 */
function withMissing<T extends object>(held: T, values: object): T {
  const missing = Object.entries(values).filter(([key, value]) => (value ?? null) !== null && ((held as Record<string, unknown>)[key] ?? null) === null);
  return missing.length === 0 ? held : { ...held, ...Object.fromEntries(missing) };
}

/**
 * A result with each media field it lacks filled in.
 * @param result - The result.
 * @param media - What is known of its file now.
 * @returns The result itself when it takes nothing, otherwise a filled copy.
 */
export function fillResultMedia(result: NodeTaskResult, media: Partial<NodeMediaFields>): NodeTaskResult {
  return withMissing(result, media);
}

/** A draft input's media info while it has none. */
const NO_INFO = {};

/**
 * Whether a value is a plain record holding an address under `url`.
 * @param value - Any node-data value.
 * @returns True for a generate slot or a mini-tool draft's input.
 */
function hasUrl(value: unknown): value is { url: string } {
  return typeof value === 'object' && value !== null && typeof (value as { url?: unknown }).url === 'string';
}

/**
 * What a node lacks of the media fields known for the files it names. A
 * node's data keeps a file's address beside a copy of its cover, size and
 * length in four places, and this function is the one list of them: the node
 * itself, each cell of its `results`, each generate slot (`{ url, cover?,
 * duration? }`) and each input of a `miniToolDraft:*` draft.
 * @param data - The node's data as plain values.
 * @param known - What is known of the file at an address, undefined when nothing is.
 * @returns Each node-data key to write with its value; empty when nothing is missing.
 */
export function missingNodeMedia(
  data: Readonly<Record<string, unknown>>,
  known: (address: string) => NodeMediaFields | undefined,
): Array<[string, unknown]> {
  /**
   * A result cell, filled.
   * @param cell - The cell.
   * @returns The cell itself when it takes nothing.
   */
  const cellOf = (cell: NodeResultCell): NodeResultCell => {
    const media = cell.status === 'done' ? known(cell.result.content) : undefined;
    if (cell.status !== 'done' || media === undefined) return cell;
    const result = fillResultMedia(cell.result, media);
    return result === cell.result ? cell : { ...cell, result };
  };
  /**
   * A slot, filled.
   * @param slot - The slot.
   * @param slot.url - Its file's address.
   * @returns The slot itself when it takes nothing.
   */
  const slotOf = (slot: { url: string }): object => {
    const media = known(slot.url);
    return media === undefined ? slot : withMissing(slot, { cover: media.coverUrl, duration: media.duration });
  };
  /**
   * A mini-tool draft's input, filled.
   * @param input - The input.
   * @returns The input itself when it takes nothing.
   */
  const inputOf = (input: unknown): unknown => {
    const media = hasUrl(input) ? known(input.url) : undefined;
    if (media === undefined) return input;
    const { mediaInfo } = input as { mediaInfo?: object };
    /**
     * A number the draft's schema takes, which is one above zero.
     * @param value - The number.
     * @returns It, or null.
     */
    const above = (value: number | null): number | null => (value !== null && value > 0 ? value : null);
    const info = withMissing(mediaInfo ?? NO_INFO, { width: above(media.width), height: above(media.height), duration: above(media.duration), mimeType: media.mimeType });
    const covered = withMissing(input as object, { cover: media.coverUrl });
    return info === (mediaInfo ?? NO_INFO) ? covered : { ...covered, mediaInfo: info };
  };
  /**
   * One value, filled.
   * @param key - Its node-data key.
   * @param value - The value.
   * @returns The value itself when it takes nothing.
   */
  const valueOf = (key: string, value: unknown): unknown => {
    if (hasUrl(value)) return slotOf(value);
    const list = key === 'results' ? value : key.startsWith('miniToolDraft:') ? (value as { inputs?: unknown } | null)?.inputs : undefined;
    if (!Array.isArray(list)) return value;
    const filled = key === 'results' ? (list as NodeResultCell[]).map(cellOf) : list.map(inputOf);
    if (filled.every((entry, at) => entry === list[at])) return value;
    return key === 'results' ? filled : { ...(value as object), inputs: filled };
  };
  const own = typeof data.content === 'string' ? known(data.content) : undefined;
  return [
    ...(own === undefined ? [] : nodeMediaEntries(own).filter(([key, value]) => value !== null && (data[key] ?? null) === null)),
    ...Object.entries(data).flatMap(([key, value]): Array<[string, unknown]> => {
      const filled = valueOf(key, value);
      return filled === value ? [] : [[key, filled]];
    }),
  ];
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
