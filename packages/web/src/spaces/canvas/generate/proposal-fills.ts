// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing a placed generation's slots: the proposal's material nodes fill
 * them (inner#1315), and a slot an edge from a step goes into starts empty
 * for the run to fill (inner#2039).
 *
 * A fill names a slot by the param it travels as, and two slots can share a
 * param (a video's first frame and a talking head's portrait both send
 * `image`); the generation's mode row is what says which one it is, the way
 * the panel only ever draws one of them. What lands in the slot is what a
 * pick in the panel copies off the clicked node, through the same writes.
 */

import type { ProposalNode } from '@breatic/shared';

import { setNodeSlotValue } from '@web/data/yjs/canvas-space';
import { AUDIO_SLOTS } from '@web/spaces/canvas/generate/audio-slots';
import { audioModeOption } from '@web/spaces/canvas/generate/audio-mode-options';
import { fillSlot } from '@web/spaces/canvas/generate/slot-write';
import type { SlotSpec } from '@web/spaces/canvas/generate/slots';
import { STYLE_SLOT } from '@web/spaces/canvas/generate/style-slot';
import { VIDEO_SLOTS } from '@web/spaces/canvas/generate/video-slots';
import { slotsForMode } from '@web/spaces/canvas/generate/video-mode-options';

/**
 * The slot a generation of this kind and mode fills under this param.
 * @param type - The generation node's modality.
 * @param mode - The mode it is set to.
 * @param param - The param the fill names.
 * @returns The slot, or undefined when this generation draws none under it.
 * @throws {never} Never.
 */
export function slotForParam(type: string, mode: string, param: string): SlotSpec | undefined {
  return slotsFor(type, mode).find((spec) => spec.param === param);
}

/**
 * Every slot a generation of this kind and mode draws.
 * @param type - The generation node's modality.
 * @param mode - The mode it is set to.
 * @returns The slots, none for a kind that draws none.
 * @throws {never} Never.
 */
export function slotsFor(type: string, mode: string): SlotSpec[] {
  return type === 'video'
    ? [...slotsForMode(mode).map((slot) => VIDEO_SLOTS[slot]), STYLE_SLOT]
    : type === 'audio'
      ? audioModeOption(mode).slots.map((slot) => AUDIO_SLOTS[slot])
      : type === 'image'
        ? [STYLE_SLOT]
        : [];
}

/**
 * Write a placed generation's slots: every slot the proposal fills or wires an
 * edge into holds what the proposal puts there and nothing else, as the check
 * judged it and the card shows it (inner#2039). A slot an edge goes into is
 * left empty here, as a new node's is; the run puts the step's result in it.
 *
 * Runs inside the placement's undo batch, after every node holds its
 * material. A fill the check let through always finds its slot and its
 * material; one that does not is skipped, so a single stale index cannot roll
 * the rest of the flow back.
 * @param projectId - Project the canvas space belongs to.
 * @param spaceId - Canvas space being placed into.
 * @param nodeId - The placed generation node.
 * @param node - Its proposal entry.
 * @param sources - Every proposal node, in the proposal's order.
 * @param into - The slots edges of the proposal go into on this node.
 * @throws {never} Never.
 */
export function writeProposalSlots(
  projectId: string,
  spaceId: string,
  nodeId: string,
  node: ProposalNode,
  sources: readonly ProposalNode[],
  into: readonly string[],
): void {
  const mode = node.mode;
  if (!mode) return;
  for (const param of new Set([...Object.keys(node.fills ?? {}), ...into])) {
    const spec = slotForParam(node.type, mode, param);
    if (!spec) continue;
    const picked = (node.fills?.[param] ?? []).flatMap((at) => {
      const source = sources[at];
      return source?.material ? [{ source, material: source.material }] : [];
    });
    if (spec.multiple) {
      // The check already held the count to the model's cap.
      setNodeSlotValue(projectId, spaceId, nodeId, spec.field, picked.length === 0 ? null : [...new Set(picked.map(({ material }) => material))]);
      continue;
    }
    const [first] = picked;
    if (!first) {
      setNodeSlotValue(projectId, spaceId, nodeId, spec.field, null);
      continue;
    }
    const { source, material } = first;
    fillSlot(projectId, spaceId, nodeId, spec, {
      type: source.type,
      data: {
        content: material,
        coverUrl: source.materialMedia?.coverUrl,
        duration: source.materialMedia?.duration,
      },
    });
  }
}
