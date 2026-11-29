// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Visual adversary round 2 item 1 (inner#2048): the node player's control bar covers the bottom of the video, so it
 * slides away while a tool that works on the picture itself is open there: a crop frame, as before, and the erase
 * selection.
 */

import { describe, expect, it } from 'vitest';
import type { MiniToolDraft } from '@web/stores/canvas-session';
import { hidesVideoControls } from '../video/video-tool-edit';

/**
 * A draft open on the node for one tool.
 * @param toolId - The tool.
 * @returns The draft.
 */
function open(toolId: string): MiniToolDraft {
  return { toolId, sourceContent: 'https://media.example.test/v.mp4', params: {} } as unknown as MiniToolDraft;
}

describe('hidesVideoControls', () => {
  it('hides the control bar under the crop frame and the erase selection', () => {
    expect(hidesVideoControls(open('video.crop'))).toBe(true);
    expect(hidesVideoControls(open('video.erase'))).toBe(true);
  });

  it('keeps it for the other video tools and with no tool open', () => {
    for (const toolId of ['video.remove-bg', 'video.expand', 'video.split', 'video.extract-frames']) expect(hidesVideoControls(open(toolId))).toBe(false);
    expect(hidesVideoControls(null)).toBe(false);
  });
});
