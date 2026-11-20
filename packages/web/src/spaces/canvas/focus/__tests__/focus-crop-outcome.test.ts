// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the page does with a focus crop's placeholder (breatic#1532 design
 * 4.6a, state table F12).
 *
 * The backend writes the crop into its node's pool; the page only keeps a
 * placeholder in the rail until the shared document shows the crop. Whether
 * it worked is read from that document, and only once this Space's document
 * is open and synced (as Excalidraw reads a collaborative write back from the
 * shared scene). The answers:
 *   - `landed`: the document holds the crop; the placeholder goes.
 *   - `wait`: keep the placeholder; the document will move.
 *   - `discarded`: stored, but the node is gone; say so and report the asset.
 *   - `pool-full`: stored, the pool lacks the crop and is full (collab's
 *     own refusal); say so and report the asset.
 *   - `dropped`: stored while this Space's document is not open; the
 *     placeholder goes with no message and no report.
 */

import { describe, expect, it } from 'vitest';
import { MAX_FOCUS_ENTRIES, type FocusImage } from '@breatic/shared';

import { focusCropOutcome } from '@web/spaces/canvas/focus/focus-crop-outcome';

const ID = 'focus-1';

/**
 * One crop.
 * @param id - Its id.
 * @returns The crop.
 */
function crop(id: string): FocusImage {
  return { id, url: `https://cdn/${id}.png`, name: 'Image Node 1', width: 10, height: 10 };
}

/**
 * A pool of `count` other crops, plus this one when asked.
 * @param count - How many other crops.
 * @param withThis - Whether the pool holds this crop too.
 * @returns The node's data.
 */
function nodeWith(count: number, withThis = false): { focusImages: FocusImage[] } {
  const others = Array.from({ length: count }, (_, i) => crop(`other-${i}`));
  return { focusImages: withThis ? [...others, crop(ID)] : others };
}

describe('focusCropOutcome once the upload is stored', () => {
  it('lands when the synced document holds the crop', () => {
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: nodeWith(3, true), focusId: ID })).toBe('landed');
  });

  it('says the crop was discarded when the synced document no longer holds the node', () => {
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: null, focusId: ID })).toBe('discarded');
  });

  it('says the pool is full when it lacks the crop and holds the ceiling', () => {
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: nodeWith(MAX_FOCUS_ENTRIES), focusId: ID })).toBe('pool-full');
  });

  it('counts only entries every reader accepts toward the ceiling', () => {
    const node = { focusImages: [...nodeWith(MAX_FOCUS_ENTRIES - 1).focusImages, { id: 'junk' }] };
    expect(focusCropOutcome({ stored: true, doc: 'synced', node, focusId: ID })).toBe('wait');
  });

  it('lands when a full pool already holds the crop', () => {
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: nodeWith(MAX_FOCUS_ENTRIES - 1, true), focusId: ID })).toBe('landed');
  });

  it('waits for the document when the node is there and the pool has room', () => {
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: nodeWith(0), focusId: ID })).toBe('wait');
    expect(focusCropOutcome({ stored: true, doc: 'synced', node: {}, focusId: ID })).toBe('wait');
  });

  it('waits while the document is still syncing, whatever it shows so far', () => {
    expect(focusCropOutcome({ stored: true, doc: 'syncing', node: null, focusId: ID })).toBe('wait');
    expect(focusCropOutcome({ stored: true, doc: 'syncing', node: nodeWith(MAX_FOCUS_ENTRIES), focusId: ID })).toBe('wait');
  });

  it('drops the placeholder quietly when the Space document is not open', () => {
    expect(focusCropOutcome({ stored: true, doc: 'closed', node: null, focusId: ID })).toBe('dropped');
    expect(focusCropOutcome({ stored: true, doc: 'closed', node: nodeWith(MAX_FOCUS_ENTRIES), focusId: ID })).toBe('dropped');
  });
});

describe('focusCropOutcome before the upload is stored', () => {
  it('lands as soon as the synced document holds the crop', () => {
    expect(focusCropOutcome({ stored: false, doc: 'synced', node: nodeWith(1, true), focusId: ID })).toBe('landed');
  });

  it('waits otherwise: a missing node or a full pool is judged once the upload is stored', () => {
    expect(focusCropOutcome({ stored: false, doc: 'synced', node: null, focusId: ID })).toBe('wait');
    expect(focusCropOutcome({ stored: false, doc: 'synced', node: nodeWith(MAX_FOCUS_ENTRIES), focusId: ID })).toBe('wait');
    expect(focusCropOutcome({ stored: false, doc: 'closed', node: null, focusId: ID })).toBe('wait');
  });
});
