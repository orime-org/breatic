// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1858 — what the camera frames stands clear of the menu and the toolbar
 * floating over the canvas.
 */

import { describe, expect, it } from 'vitest';

import { frameProposal } from '@web/spaces/canvas/lib/place-flow';
import { chromeBoxes, paddingClearOf } from '@web/spaces/canvas/canvas-chrome';

const pane = { width: 1200, height: 800 };
const menu = { x: 10, y: 250, width: 52, height: 300 };
const toolbar = { x: 850, y: 750, width: 340, height: 40 };

/**
 * An element that reports this box.
 * @param x - Left.
 * @param y - Top.
 * @param width - Width.
 * @param height - Height.
 * @returns It.
 */
function boxed(x: number, y: number, width: number, height: number): HTMLElement {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  return el;
}

describe('chromeBoxes', () => {
  it('reads the menu and the toolbar beside the Space, from the corner of the canvas', () => {
    const stage = document.createElement('div');
    const outlet = document.createElement('div');
    outlet.dataset['spaceOutlet'] = 's1';
    const canvas = boxed(100, 40, 1200, 800);
    outlet.append(canvas);
    const floating = boxed(110, 290, 52, 300);
    floating.dataset['canvasChrome'] = '';
    stage.append(outlet, floating);

    expect(chromeBoxes(canvas)).toEqual([menu]);
  });
});

describe('paddingClearOf', () => {
  it('leaves the usual room where nothing floats', () => {
    expect(paddingClearOf([], pane)).toEqual({ top: 0.1, right: 0.1, bottom: 0.1, left: 0.1 });
  });

  it('keeps each side clear of what floats along it, a gap further in', () => {
    expect(paddingClearOf([menu, toolbar], pane)).toEqual({ top: 0.1, right: 0.1, bottom: '74px', left: '86px' });
  });

  it('follows the menu to the right edge in a right-to-left interface', () => {
    const mirrored = { ...menu, x: pane.width - menu.x - menu.width };
    expect(paddingClearOf([mirrored], pane)).toEqual({ top: 0.1, right: '86px', bottom: 0.1, left: 0.1 });
  });

  it('never narrows the usual room', () => {
    expect(paddingClearOf([menu], { width: 4000, height: 800 })).toMatchObject({ left: 0.1 });
  });

  it('ignores what has slid out of the canvas or takes no room', () => {
    expect(paddingClearOf([{ ...menu, x: -86 }, { x: 0, y: 0, width: 0, height: 0 }], pane)).toEqual({ top: 0.1, right: 0.1, bottom: 0.1, left: 0.1 });
  });

  it('frames content that fills the canvas inside the room left', () => {
    const at = frameProposal({ x: 0, y: 0, width: 5000, height: 2000 }, pane, 1, paddingClearOf([menu, toolbar], pane));

    expect(at.x).toBeGreaterThanOrEqual(86);
    expect(at.x + 5000 * at.zoom).toBeLessThanOrEqual(1200);
    expect(at.y + 2000 * at.zoom).toBeLessThanOrEqual(800 - 74);
  });
});
