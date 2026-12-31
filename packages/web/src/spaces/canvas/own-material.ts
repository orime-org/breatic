// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { CanvasProposal } from '@breatic/shared';

import { canvasApi } from '@web/data/api/canvas';

/**
 * A proposal with its material brought into the Project it lands in, the way
 * a paste's is (inner#2171 design §5.2).
 * @param projectId - The Project.
 * @param proposal - The proposal.
 * @returns It, each material under this Project's address with what the ledger holds of it; the same object when it holds none.
 * @throws {import('@web/data/api/types').ApiException} When the server refuses the paste.
 */
export async function withOwnMaterial(projectId: string, proposal: CanvasProposal): Promise<CanvasProposal> {
  const materials = [...new Set(proposal.nodes.flatMap((node) => (node.material === undefined ? [] : [node.material])))];
  if (materials.length === 0) return proposal;
  const { map, media } = await canvasApi.paste({ project_id: projectId, urls: materials, pairs: [], history: [] });
  return { ...proposal, nodes: proposal.nodes.map((node) => {
    const copy = node.material === undefined ? undefined : map[node.material];
    // The ledger may have read the file since the proposal was written.
    return typeof copy === 'string' ? { ...node, material: copy, materialMedia: media[copy] ?? node.materialMedia } : node;
  }) };
}
