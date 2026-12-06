// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A node as the canvas renders it, as far as a Replace pick reads it. */
export interface ReplacePickNode {
  id: string;
  type?: string;
  data: unknown;
}

/**
 * Whether a Replace pick may take its content from a node (inner#2329, design 7.1).
 * @param _node - The node under the pointer.
 * @param _target - The node whose content is replaced.
 * @param _words - Text bodies' words, by node id.
 * @returns True when the node can be picked.
 */
export function replaceCandidate(_node: ReplacePickNode, _target: ReplacePickNode, _words: ReadonlyMap<string, string>): boolean {
  return false;
}
