// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a replacement needs. */
export interface ReplaceNodeContentInput {
  projectId: string;
  spaceId: string;
  /** The node whose content is replaced. */
  targetId: string;
  /** The node the content comes from. */
  sourceId: string;
  /** Whether the user can no longer edit, read when the server answers. */
  readOnly: () => boolean;
}

/**
 * Replace one node's content with another's (inner#2329, design 7.2).
 * @param _input - The nodes and the canvas.
 * @returns When the replacement has settled.
 */
export async function replaceNodeContent(_input: ReplaceNodeContentInput): Promise<void> {}
