// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — arranging a selection into a grid, a row or a column: which
 * nodes move as one unit, where each lands, how a selected Group fits its
 * members, and the frame the drag-stop planner is handed for a marquee.
 */

import { describe, it, expect } from 'vitest';

import {
  arrangeFrame,
  arrangeUnits,
  movedNodes,
  planArrange,
  planGroupFit,
  type ArrangeUnit,
} from '@web/spaces/canvas/arrange-layout';
import { COUNTS_PX, GAP_PX } from '@web/spaces/canvas/drop-layout';
import { planGroupDrag, type DragNode } from '@web/spaces/canvas/group-drag';
import { GROUP_PADDING } from '@web/spaces/canvas/group-geometry';

/**
 * A unit at a place.
 * @param id - Its id.
 * @param x - Left.
 * @param y - Top.
 * @param width - Width.
 * @param height - Height.
 * @returns The unit.
 */
function unit(id: string, x: number, y: number, width = 100, height = 100): ArrangeUnit {
  return { id, x, y, width, height };
}

/**
 * A node in the planner's absolute form.
 * @param id - Its id.
 * @param type - Its type.
 * @param x - Absolute left.
 * @param y - Absolute top.
 * @param extra - Parent, size or lock.
 * @returns The node.
 */
function node(
  id: string,
  type: string,
  x: number,
  y: number,
  extra: Partial<Pick<DragNode, 'parentId' | 'size' | 'locked'>> = {},
): DragNode {
  return { id, type, absPos: { x, y }, size: extra.size ?? { width: 100, height: 100 }, ...extra };
}

describe('planArrange — where each unit lands', () => {
  it('lays a row in reading order from the selection top-left, stepping past each node and its counts', () => {
    // b sits above a's bottom, so it shares a's row and comes after it by x.
    const units = [unit('b', 500, 30, 200, 80), unit('a', 100, 10, 120, 100), unit('c', 50, 400)];

    const at = planArrange(units, 'row');

    expect(at.get('a')).toEqual({ x: 50, y: 10 });
    expect(at.get('b')).toEqual({ x: 50 + 120 + COUNTS_PX + GAP_PX, y: 10 });
    expect(at.get('c')).toEqual({ x: 50 + 120 + COUNTS_PX + GAP_PX + 200 + COUNTS_PX + GAP_PX, y: 10 });
  });

  it('lays a column left-aligned, each node one gap below the last', () => {
    const units = [unit('a', 0, 0, 100, 150), unit('b', 300, 400, 100, 60), unit('c', 40, 900)];

    const at = planArrange(units, 'column');

    expect(at.get('a')).toEqual({ x: 0, y: 0 });
    expect(at.get('b')).toEqual({ x: 0, y: 150 + GAP_PX });
    expect(at.get('c')).toEqual({ x: 0, y: 150 + GAP_PX + 60 + GAP_PX });
  });

  it('lays a grid ceil(sqrt(n)) wide, each column as wide as its widest and each row as tall as its tallest', () => {
    // Five units read a, b, c / d, e: three columns, two rows.
    const units = [
      unit('a', 0, 0, 100, 50),
      unit('b', 200, 0, 300, 40),
      unit('c', 600, 0, 80, 200),
      unit('d', 0, 500, 150, 70),
      unit('e', 200, 500, 60, 60),
    ];

    const at = planArrange(units, 'grid');

    const col1 = 0 + 150 + COUNTS_PX + GAP_PX;
    const col2 = col1 + 300 + COUNTS_PX + GAP_PX;
    const row1 = 0 + 200 + GAP_PX;
    expect(at.get('a')).toEqual({ x: 0, y: 0 });
    expect(at.get('b')).toEqual({ x: col1, y: 0 });
    expect(at.get('c')).toEqual({ x: col2, y: 0 });
    expect(at.get('d')).toEqual({ x: 0, y: row1 });
    expect(at.get('e')).toEqual({ x: col1, y: row1 });
  });

  it('reads the rows off the height each node draws, and leaves room for the results under it', () => {
    // The results under a reach past the top of b and d.
    const units = [{ ...unit('a', 0, 0, 100, 208), rowHeight: 100 }, unit('b', 0, 150), unit('c', 200, 0), unit('d', 200, 150)];

    const at = planArrange(units, 'grid');

    const next = 100 + COUNTS_PX + GAP_PX;
    expect(at.get('a')).toEqual({ x: 0, y: 0 });
    expect(at.get('c')).toEqual({ x: next, y: 0 });
    expect(at.get('b')).toEqual({ x: 0, y: 208 + GAP_PX });
    expect(at.get('d')).toEqual({ x: next, y: 208 + GAP_PX });
  });

  it('starts from the origin it is given instead of the selection top-left', () => {
    const at = planArrange([unit('a', 300, 300), unit('b', 600, 300)], 'row', { x: 24, y: 72 });

    expect(at.get('a')).toEqual({ x: 24, y: 72 });
  });
});

describe('arrangeUnits — what moves', () => {
  it('arranges the members of a lone selected Group', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('m1', 'image', 50, 50, { parentId: 'g' }),
      node('m2', 'text', 300, 60, { parentId: 'g' }),
      node('x', 'image', 900, 900),
    ];

    const result = arrangeUnits(['g'], nodes, new Set(), new Set());

    expect(result.groupId).toBe('g');
    expect(result.units.map((u) => u.id).sort()).toEqual(['m1', 'm2']);
  });

  it('arranges inside a Group a marquee caught together with its members', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('m1', 'image', 50, 50, { parentId: 'g' }),
      node('m2', 'text', 300, 60, { parentId: 'g' }),
    ];

    const result = arrangeUnits(['g', 'm1', 'm2'], nodes, new Set(), new Set());

    expect(result.groupId).toBe('g');
    expect(result.units.map((u) => u.id).sort()).toEqual(['m1', 'm2']);
  });

  it('moves a selected Group whole and drops its members from the units', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('m1', 'image', 50, 50, { parentId: 'g' }),
      node('a', 'image', 900, 0),
    ];

    const result = arrangeUnits(['g', 'm1', 'a'], nodes, new Set(), new Set());

    expect(result.groupId).toBeUndefined();
    expect(result.units.map((u) => u.id).sort()).toEqual(['a', 'g']);
    expect(result.units.find((u) => u.id === 'g')).toMatchObject({ width: 600, height: 400 });
  });

  it('leaves notes out', () => {
    const nodes = [node('a', 'image', 0, 0), node('n', 'annotation', 200, 0), node('b', 'image', 400, 0)];

    expect(arrangeUnits(['a', 'n', 'b'], nodes, new Set(), new Set()).units.map((u) => u.id)).toEqual(['a', 'b']);
  });

  it('keeps a locked unit and a remotely held unit in place and counts them', () => {
    const nodes = [node('a', 'image', 0, 0), node('l', 'image', 200, 0), node('k', 'image', 300, 0), node('r', 'image', 400, 0), node('b', 'image', 600, 0)];

    const result = arrangeUnits(['a', 'l', 'k', 'r', 'b'], nodes, new Set(['l', 'k']), new Set(['r']));

    expect(result.units.map((u) => u.id)).toEqual(['a', 'b']);
    expect(result.lockedCount).toBe(2);
    expect(result.heldCount).toBe(1);
  });

  it('moves nothing in a locked Group: its members are all frozen', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 }, locked: true }),
      node('m1', 'image', 50, 50, { parentId: 'g' }),
      node('m2', 'image', 300, 50, { parentId: 'g' }),
    ];

    const result = arrangeUnits(['g'], nodes, new Set(['g', 'm1', 'm2']), new Set());

    expect(result.units).toEqual([]);
    expect(result.lockedCount).toBe(2);
  });
});

describe('arrangeUnits — what stays and how much room a Group takes (inner#1858)', () => {
  it('hands back the locked and held ones as units that stay, so the rest is laid out around them', () => {
    const nodes = [node('a', 'image', 0, 0), node('l', 'image', 200, 10), node('r', 'image', 400, 0)];

    const result = arrangeUnits(['a', 'l', 'r'], nodes, new Set(['l']), new Set(['r']));

    expect(result.stays).toEqual([unit('l', 200, 10), unit('r', 400, 0)]);
  });

  it('takes a Group as the frame a move leaves it with, grown around a member reaching past it', () => {
    const nodes = [
      node('g', 'group', 100, 100, { size: { width: 300, height: 300 } }),
      node('m', 'text', 80, 350, { parentId: 'g', size: { width: 100, height: 400 } }),
      node('a', 'image', 900, 0),
    ];

    const result = arrangeUnits(['g', 'a'], nodes, new Set(), new Set());

    expect(result.units).toContainEqual(unit('g', 56, 100, 344, 674));
  });
});

describe('arrangeUnits — the row of results under a node (inner#1858)', () => {
  it('makes the unit deeper and keeps the height the node draws, a Group by whatever reaches lowest', () => {
    const nodes = [
      node('a', 'image', 0, 0),
      node('g', 'group', 300, 0, { size: { width: 200, height: 160 } }),
      node('m', 'image', 320, 50, { parentId: 'g' }),
      node('plain', 'image', 600, 0),
    ];

    const { units } = arrangeUnits(['a', 'g', 'plain'], nodes, new Set(), new Set(), new Map([['a', 108], ['m', 108]]));

    expect(units).toEqual([
      { ...unit('a', 0, 0, 100, 208), rowHeight: 100 },
      { ...unit('g', 296, 0, 204, 258), rowHeight: 174 },
      unit('plain', 600, 0),
    ]);
  });
});

describe('movedNodes — what an arrange writes (inner#1858)', () => {
  it('moves a Group by its unit\'s travel, and leaves out a unit that did not travel', () => {
    const nodes = [
      node('g', 'group', 100, 100, { size: { width: 300, height: 300 } }),
      node('m', 'text', 80, 350, { parentId: 'g' }),
      node('a', 'image', 900, 0),
    ];
    const { units } = arrangeUnits(['g', 'a'], nodes, new Set(), new Set());

    const moved = movedNodes(nodes, units, new Map([['g', { x: 1080, y: 100 }], ['a', { x: 900, y: 0 }]]), new Set());

    expect([...moved]).toEqual([['g', { x: 1124, y: 100 }]]);
  });

  it('carries a note whose pin points into a moving node, and leaves the others', () => {
    const nodes = [
      node('a', 'image', 0, 0),
      node('b', 'image', 500, 0),
      node('on', 'annotation', 100, 60),
      node('off', 'annotation', 300, 60),
      node('held', 'annotation', 20, 20),
    ];
    const { units } = arrangeUnits(['a', 'b'], nodes, new Set(), new Set());

    const moved = movedNodes(nodes, units, new Map([['a', { x: 10, y: 20 }], ['b', { x: 500, y: 0 }]]), new Set(['held']));

    expect([...moved]).toEqual([['a', { x: 10, y: 20 }], ['on', { x: 110, y: 80 }]]);
  });

  it('carries a note on a member along with that member, or with its Group when the Group moves whole', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('m1', 'image', 50, 50, { parentId: 'g' }),
      node('m2', 'image', 300, 50, { parentId: 'g' }),
      node('n', 'annotation', 350, 100),
      node('x', 'image', 900, 0),
    ];
    const inside = arrangeUnits(['g'], nodes, new Set(), new Set());
    const whole = arrangeUnits(['g', 'x'], nodes, new Set(), new Set());

    expect(movedNodes(nodes, inside.units, new Map([['m1', { x: 50, y: 50 }], ['m2', { x: 300, y: 250 }]]), new Set()).get('n')).toEqual({ x: 350, y: 300 });
    expect(movedNodes(nodes, whole.units, new Map([['g', { x: 0, y: 70 }], ['x', { x: 900, y: 0 }]]), new Set()).get('n')).toEqual({ x: 350, y: 170 });
  });

  it('gives a note over several nodes to the one drawn on top: a node over a Group, the later over the earlier', () => {
    const nodes = [
      node('under', 'image', 0, 0),
      node('over', 'image', 50, 50),
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('n', 'annotation', 60, 60),
    ];
    const { units } = arrangeUnits(['under', 'over', 'g'], nodes, new Set(), new Set());

    const moved = movedNodes(nodes, units, new Map([['under', { x: 1, y: 0 }], ['over', { x: 50, y: 150 }], ['g', { x: 3, y: 0 }]]), new Set());

    expect(moved.get('n')).toEqual({ x: 60, y: 160 });
  });

  it('gives a note over a Group member and a loose node to the member, which is drawn over every loose node', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('member', 'image', 50, 50, { parentId: 'g' }),
      node('loose', 'image', 60, 60),
      node('n', 'annotation', 70, 70),
    ];
    const { units } = arrangeUnits(['g', 'loose'], nodes, new Set(), new Set());

    const moved = movedNodes(nodes, units, new Map([['g', { x: 0, y: 700 }], ['loose', { x: 900, y: 60 }]]), new Set());

    expect(moved.get('n')).toEqual({ x: 70, y: 770 });
  });

  it('leaves out a unit off by no more than a rounding hair', () => {
    const nodes = [node('a', 'image', 360.0000000000001, 0), node('b', 'image', 0, 0)];
    const { units } = arrangeUnits(['a', 'b'], nodes, new Set(), new Set());

    expect(movedNodes(nodes, units, new Map([['a', { x: 360, y: 0 }], ['b', { x: 0, y: 1 }]]), new Set())).toEqual(new Map([['b', { x: 0, y: 1 }]]));
  });

  it('leaves a note on a node that stays, even with a moving Group under it', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 600, height: 400 } }),
      node('locked', 'image', 50, 50),
      node('x', 'image', 900, 0),
      node('n', 'annotation', 60, 60),
    ];
    const { units } = arrangeUnits(['g', 'locked', 'x'], nodes, new Set(['locked']), new Set());

    expect(movedNodes(nodes, units, new Map([['g', { x: 0, y: 500 }], ['x', { x: 900, y: 0 }]]), new Set()).has('n')).toBe(false);
  });
});

describe('planGroupFit — a selected Group after its members are arranged', () => {
  it('shrinks and grows to the members plus the padding, positions relative to its new corner', () => {
    const ops = planGroupFit('g', new Map([
      ['m1', { x: 124, y: 172, width: 100, height: 80 }],
      ['m2', { x: 258, y: 172, width: 50, height: 300 }],
    ]));

    expect(ops.expansions).toEqual([{
      groupId: 'g',
      position: { x: 124 - GROUP_PADDING, y: 172 - GROUP_PADDING },
      width: 258 + 50 - 124 + 2 * GROUP_PADDING,
      height: 300 + 2 * GROUP_PADDING,
    }]);
    expect(ops.positions).toEqual([
      { id: 'm1', position: { x: GROUP_PADDING, y: GROUP_PADDING }, parentId: 'g' },
      { id: 'm2', position: { x: 258 - 124 + GROUP_PADDING, y: GROUP_PADDING }, parentId: 'g' },
    ]);
    expect(ops.reparents).toEqual([]);
  });
});

describe('arrangeFrame — the canvas as it stands once a marquee is arranged', () => {
  it('carries a moved Group\'s members with it, so a loose unit arranged into the Group\'s old place stays loose', () => {
    const nodes = [
      node('g', 'group', 0, 0, { size: { width: 300, height: 300 } }),
      node('m', 'image', 100, 100, { parentId: 'g' }),
      node('a', 'image', 1000, 0),
    ];
    // The Group moves far right; `a` lands where the Group used to be.
    const moved = new Map([['g', { x: 2000, y: 0 }], ['a', { x: 50, y: 50 }]]);

    const frame = arrangeFrame(nodes, moved);
    const ops = planGroupDrag(frame.filter((n) => moved.has(n.id)), frame);

    expect(frame.find((n) => n.id === 'm')?.absPos).toEqual({ x: 2100, y: 100 });
    expect(ops.reparents).toEqual([]);
    expect(ops.positions).toContainEqual({ id: 'a', position: { x: 50, y: 50 }, parentId: null });
    expect(ops.expansions).toEqual([]);
  });
});
