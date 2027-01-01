// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A copy of a pose image records its figures in its history (inner#1827, design 5.6), so a restore brings them back. */

import type { PoseScene } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { historyItems } from '@web/spaces/canvas/paste-addresses';

const POSE: PoseScene = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: 'dog', facing: 'right', preset: 'stand', build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };
const CONTENT = 'https://resource-dev.breatic.cc/image/2026-12-01/1_18f58aed-b802-4243-a8ea-02d377de9679.png';

describe('historyItems: a pose image', () => {
  it('gives the content item the figures the node holds', () => {
    const [item] = historyItems([{ id: 'n', type: 'image', position: { x: 0, y: 0 }, data: { content: CONTENT, pose: POSE } }]);
    expect(item).toMatchObject({ content: CONTENT, pose: POSE });
  });

  it('gives a picture that is no pose none', () => {
    const [item] = historyItems([{ id: 'n', type: 'image', position: { x: 0, y: 0 }, data: { content: CONTENT, pose: { v: 9 } } }]);
    expect(item).not.toHaveProperty('pose');
  });
});
