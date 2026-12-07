// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ReferenceKind } from '@breatic/shared';
import { Plus } from 'lucide-react';
import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';
import { AUDIO_SLOTS } from '@web/spaces/canvas/generate/audio-slots';
import type {
  AudioSlot,
  AudioSlotUrls,
} from '@web/spaces/canvas/generate/audio-slots';
import {
  SlotTool,
  ToggleTool,
  ToolRowDivider,
} from '@web/spaces/canvas/generate/generate-tools';

interface AudioGenerateToolbarProps {
  /** Toggle the "select a reference from the canvas" mode (enter, or exit while active). */
  onReference: () => void;
  /** The kinds of connected media the model's pool takes as references (inner#2082); none by default. */
  referenceKinds?: readonly ReferenceKind[];
  /** Whether the reference pick is running — highlights the button. */
  referenceActive?: boolean;
  /** The source slots the active mode collects, in display order. */
  slots: readonly AudioSlot[];
  /** What is picked, by slot; a slot missing from here renders empty. */
  slotUrls: AudioSlotUrls;
  /**
   * What to PAINT for each pick. A slot missing from here is not empty: with
   * nothing to paint the button keeps its own icon and label and lights its
   * border (#1946, user 2026-09-06), which is what every audio pick does — an
   * audio node carries no poster. Fullness is `slotUrls`, never this.
   */
  slotThumbnails: AudioSlotUrls;
  /** The slot whose pick is running, if any — highlights that one control. */
  activeSlot?: AudioSlot;
  /** Toggle a slot's pick. */
  onPickSlot: (slot: AudioSlot) => void;
  /** Clear a slot (its ✕ badge). */
  onClearSlot: (slot: AudioSlot) => void;
}

/** Shared empty pool, so the default prop keeps one identity across renders. */
const NO_KINDS: readonly ReferenceKind[] = [];

/**
 * The Reference tip for what the model's pool takes: text alone, text or
 * sounds (Seed Audio 1.5 Video to Audio), or text, pictures or sounds.
 * @param kinds - The kinds of media the pool takes.
 * @returns The catalog key of the tip.
 */
function referenceTipKey(kinds: readonly ReferenceKind[]): string {
  if (kinds.length === 0) return 'canvas.generatePanel.referenceTipAudio';
  if (kinds.every((kind) => kind === 'audio')) return 'canvas.generatePanel.referenceTipAudioSound';
  return 'canvas.generatePanel.referenceTipAudioMedia';
}

/**
 * The audio Generate panel's top tool row: Reference, then one control per
 * source slot the active mode collects.
 *
 * Reference is present in every mode: an audio node's input takes text and
 * audio (`canvas-node.ts`'s `INPUT_WHITELIST`), and a text row IS prompt
 * material (`ReferenceRail.tsx:66`). So the entry is here for the
 * same reason the edge is — a line already written on the canvas reaches the
 * prompt box without being typed again — and that holds under every mode, even
 * though what that box asks for differs: lines to speak under the speech modes,
 * a style brief under the music ones. Style holds a picked image, which this
 * panel can never send, so it is not here.
 *
 * The slots come from the mode, so text to speech shows none and voice cloning shows
 * the recording to clone (#1960 PR2). Which modes collect what is stated on the
 * mode itself (`audio-mode-options.ts`), not derived from the model:
 * reference-to-music offers three, and the catalogue's per-mode source flag
 * says only that the mode needs audio — it cannot tell the three apart.
 *
 * Built from the same {@link ToggleTool} and {@link SlotTool} the image and
 * video rows are, so the three rows cannot drift in look or in behaviour.
 * @param root0 - Component props.
 * @param root0.onReference - Enter / exit the reference pick.
 * @param root0.referenceKinds - The kinds of media the model's pool takes.
 * @param root0.referenceActive - Whether the reference pick is running.
 * @param root0.slots - The slots the active mode collects.
 * @param root0.slotUrls - What is picked, by slot.
 * @param root0.slotThumbnails - What to show for each pick, by slot.
 * @param root0.activeSlot - The slot whose pick is running.
 * @param root0.onPickSlot - Enter / exit a slot's pick.
 * @param root0.onClearSlot - Clear a slot.
 * @returns The tool row.
 */
export const AudioGenerateToolbar = React.memo(function AudioGenerateToolbar({
  onReference,
  referenceKinds = NO_KINDS,
  referenceActive = false,
  slots,
  slotUrls,
  slotThumbnails,
  activeSlot,
  onPickSlot,
  onClearSlot,
}: AudioGenerateToolbarProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div className='flex items-center gap-1' role='group'>
      <ToggleTool
        testId='generate-audio-tool-reference'
        label={t('canvas.generatePanel.reference')}
        // Its own tip, not the one the image and video rows share: those name
        // images. Every audio model turns a text row into a mention; only one
        // declaring a pool param takes a picture or sound row too (inner#2082),
        // and its tip names what that pool takes.
        tip={t(referenceTipKey(referenceKinds))}
        Icon={Plus}
        onClick={onReference}
        active={referenceActive}
      />
      {slots.length > 0 && <ToolRowDivider testId='generate-audio-tool-sep' />}
      {slots.map((slot) => {
        const spec = AUDIO_SLOTS[slot];
        const url = slotUrls[slot];
        return (
          <SlotTool
            key={slot}
            testId={spec.testId}
            thumbnailTestId={spec.thumbnailTestId}
            clearTestId={spec.clearTestId}
            Icon={spec.Icon}
            onPick={() => onPickSlot(slot)}
            active={activeSlot === slot}
            // The asset URL is what makes a slot full — a thumbnail is only
            // what it can PAINT, and audio never has one (#1946).
            pick={
              url === undefined
                ? undefined
                : {
                  kind: spec.accepts,
                  url,
                  thumbnail: slotThumbnails[slot],
                }
            }
            onClear={() => onClearSlot(slot)}
            // Never gated once shown: a slot only renders for the modes that
            // collect it, so there is no state where it is visible but
            // unpickable.
            disabled={false}
            clearLabel={t(spec.clearLabelKey)}
            label={t(spec.labelKey)}
            tip={t(spec.tipKey)}
          />
        );
      })}
    </div>
  );
});
