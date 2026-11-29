// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which asset a node's Download menu item hands over.
 *
 * The rule is what the user sees (user 2026-09-18): a node showing content
 * can be downloaded, an empty frame cannot. A node shows no task state
 * (inner#888 §7.8), so what its tasks did changes nothing. It answers with the
 * address itself: the item's presence and its target then cannot disagree.
 */

/** What a node's Download reads: its type and the address it is showing. */
export interface DownloadableNode {
  type: string;
  data: object;
}

/**
 * The asset a node is showing right now, as an address to download. The node
 * menu's Download and the selection toolbar's batch download both ask this.
 * @param node - The node's type and data, or nothing when the canvas holds no such node.
 * @returns The asset URL, or null when the node is showing none.
 */
export function downloadableAsset(
  node: DownloadableNode | undefined,
): string | null {
  // The three modalities the node menu offers this on (#2108). Text is not a
  // stored file, and 3d / web are outside what that task asked for.
  if (node?.type !== 'image' && node?.type !== 'video' && node?.type !== 'audio') {
    return null;
  }
  const url = (node.data as { content?: unknown }).content;
  return typeof url === 'string' && url !== '' ? url : null;
}
