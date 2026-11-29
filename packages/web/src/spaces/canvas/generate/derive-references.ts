// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reference rail derivation — "a connection IS a reference".
 *
 * A generative node's reference rail is NOT stored separately: it is derived
 * live from the node's incoming canvas edges (single source of truth =
 * `edgesMap`, zero drift). Each incoming edge (`edge.target === nodeId`)
 * yields one rail row; display fields (`sourceNodeName`, `thumbnail`) are read
 * live from the current source node, so renaming or re-generating the source
 * updates the rail automatically. Adding a reference = drawing an edge;
 * removing a reference (rail ✕) or deleting the edge = removing the edge —
 * both are frontend-owned and never involve the worker.
 */

import type { CanvasEdge } from '@web/data/yjs/canvas-space';
import type { NodeType } from '@breatic/shared';
import type { NodeRef, NodeView, TypedNodeView } from '@web/data/yjs/node-view';

/** One derived reference rail row (view-model, not stored in Yjs). */
export interface ReferenceRailItem {
  /** Stable id for this row = the backing edge id. */
  refId: string;
  /** Upstream node feeding this reference = the edge source. */
  sourceNodeId: string;
  /** Upstream node modality. */
  sourceNodeType: NodeType;
  /** Live display name of the upstream node (updates as it is renamed). */
  sourceNodeName: string;
  /** Live thumbnail / preview URL when the upstream carries a visual payload. */
  thumbnail?: string;
  /**
   * Live URL of the asset ITSELF, for a preview that plays it (#1945).
   *
   * Separate from {@link ReferenceRailItem.thumbnail} rather than derived from
   * it, because the two answer different questions: the thumbnail is what a
   * 24×24 `<img>` in the row can show — a video's cover, and nothing at all
   * for audio — while this is what the hover card hands to `MediaPlayer`.
   * Collapsing them is what left audio and video references unplayable: an
   * `<img>` pointed at an `.mp4` renders a broken image (#1821), so the
   * thumbnail deliberately refuses to be the media URL.
   *
   * Absent for modalities with nothing to play (text / 3d / web / annotation /
   * group) and while the source has not produced anything yet.
   */
  mediaUrl?: string;
  /**
   * Live text body when the upstream is a text node (spec §9.1): feeds the
   * backend-prompt chip substitution and the rail hover preview.
   */
  textContent?: string;
}

/**
 * Compares two edge ids by CODE UNIT (ordinal), not locale. The tiebreak must
 * be identical on every client, and `String.prototype.localeCompare` collates
 * in the runtime's default locale — under da/nb the 'aa' hex digraph sorts
 * after 'z', so a Danish client would order tied references differently than
 * an English one, defeating the cross-client determinism this exists for
 * (adversarial round-2).
 * @param a - First edge id.
 * @param b - Second edge id.
 * @returns Negative, zero, or positive per ordinal order.
 */
function ordinalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Reads a source node view's display name. Content and group views carry an
 * optional `name`; an annotation sticky has none, so it resolves to empty.
 * @param view - The source node's view.
 * @returns The display name, or empty string when the view carries none.
 */
function nameOf(view: NodeView): string {
  return ('name' in view ? view.name : undefined) ?? '';
}

/**
 * Picks the live thumbnail URL for a source node view: the image asset for an
 * image, the cover frame for a video (undefined when the video carries no
 * cover — NEVER the raw video URL, which fed to an `<img>` is a broken image
 * (#1821); a coverless video degrades to a modality icon downstream), and
 * nothing for modalities without a visual payload (text / audio / 3d / web /
 * annotation / group).
 * @param node - The source node's type and view.
 * @returns The thumbnail URL, or undefined when there is no usable cover.
 */
function thumbnailOf(node: TypedNodeView): string | undefined {
  switch (node.type) {
    case 'image':
      return node.data.content;
    case 'video':
      return node.data.coverUrl;
    default:
      return undefined;
  }
}

/**
 * Picks the live URL of the asset itself for a source node view — what a
 * playable preview loads, as opposed to what the row's `<img>` shows. All
 * three media modalities keep it in the same place (`content`); the cover
 * frame a video also carries is the thumbnail's business, not this one.
 * @param node - The source node's type and view.
 * @returns The asset URL, or undefined when the modality has nothing to play
 *   or the source has produced nothing yet.
 */
function mediaUrlOf(node: TypedNodeView): string | undefined {
  switch (node.type) {
    case 'image':
    case 'audio':
    case 'video':
      return node.data.content;
    default:
      return undefined;
  }
}

/**
 * Derives a node's reference rail from its incoming edges. Every edge whose
 * `target` is `nodeId` becomes one rail row resolved against the current node
 * set; a dangling edge (source node absent) is skipped. Rows are ordered by
 * connection time (`createdAt` ascending, newest last — batch-2 item 7), NOT
 * by array position: the edges array mirrors Y.Map struct-store order, which
 * diverges from insertion order after reload / cross-client sync. A legacy
 * edge without a stamp sorts as oldest (stable among its peers). Pure —
 * display fields reflect the source nodes as passed in.
 * @param nodeId - The generative node whose reference rail to build.
 * @param nodes - The current canvas node views (source of live display
 *   fields). Only `id`, `type` and `data` are read, so the stored
 *   `CanvasNodeView` shape satisfies it.
 * @param edges - The current canvas edges.
 * @param textById - Body text per text node, from `useTextBodies`. Passed in
 *   rather than read off the node view, because the body is a shared fragment
 *   the view deliberately does not carry (#1774) — this function stays pure,
 *   and the subscription stays in the component that can hold one. REQUIRED,
 *   deliberately: a default empty map would let a caller forget it and get
 *   silently blank text for every reference. Callers that only want the rows
 *   (ids, types, thumbnails) pass an empty map and say so at the call site.
 * @returns The reference rail rows, in connection-time order (newest last).
 */
export function deriveReferences(
  nodeId: string,
  nodes: ReadonlyArray<NodeRef>,
  edges: ReadonlyArray<CanvasEdge>,
  textById: ReadonlyMap<string, string>,
): ReferenceRailItem[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // filter() returns a fresh array, so the in-place sort never mutates the
  // caller's edges. Ties (all unstamped legacy edges; same-ms stamps) break
  // by edge id — the input order is Y.Map struct-store order, which DIFFERS
  // across clients mid-session and flips on reload, so "stable sort keeps
  // legacy order" would just reproduce the nondeterminism the stamp exists
  // to remove (adversarial round-1). The id tiebreak gives every client the
  // identical rail (and i2i payload) order.
  const incoming = edges
    .filter((e) => e.target === nodeId)
    .sort(
      (a, b) =>
        (a.createdAt ?? 0) - (b.createdAt ?? 0) || ordinalCompare(a.id, b.id),
    );
  const rail: ReferenceRailItem[] = [];
  for (const edge of incoming) {
    const source = byId.get(edge.source);
    if (!source) continue;
    rail.push({
      refId: edge.id,
      sourceNodeId: source.id,
      sourceNodeType: source.type,
      sourceNodeName: nameOf(source.data),
      thumbnail: thumbnailOf(source),
      mediaUrl: mediaUrlOf(source),
      textContent:
        source.type === 'text' ? (textById.get(source.id) ?? '') : undefined,
    });
  }
  return rail;
}
