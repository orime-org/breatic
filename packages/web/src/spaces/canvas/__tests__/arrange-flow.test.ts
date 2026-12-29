// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1858 — arranging nodes along their links: upstream left of downstream,
 * nothing covering anything, what stays put left clear, and a second run
 * moving nothing.
 */

import dagre from '@dagrejs/dagre';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ArrangeUnit } from '@web/spaces/canvas/arrange-layout';
import { planFlowArrange, unitLinks, type FlowLink } from '@web/spaces/canvas/arrange-flow';
import type { DragNode } from '@web/spaces/canvas/group-drag';
import type { Point } from '@web/spaces/canvas/group-geometry';

/** The gap between two columns: a layer step less an empty node's width. */
const COLUMN_GAP = 72;
/** The gap between two flows. */
const FLOW_GAP = 96;

/**
 * A unit at a place, an empty node's size unless told otherwise.
 * @param id - Its id.
 * @param x - Left.
 * @param y - Top.
 * @param width - Width.
 * @param height - Height.
 * @returns The unit.
 */
function unit(id: string, x: number, y: number, width = 288, height = 192): ArrangeUnit {
  return { id, x, y, width, height };
}

/**
 * Links drawn one after another, each written `source>target`.
 * @param pairs - The links.
 * @returns The links, stamped in the order given.
 */
function links(...pairs: string[]): FlowLink[] {
  return pairs.map((pair, index) => {
    const [source, target] = pair.split('>');
    return { id: `e${index}`, source, target, createdAt: index };
  });
}

/**
 * The units where the plan put them.
 * @param units - The units.
 * @param at - The plan.
 * @returns The moved units.
 */
function placed(units: readonly ArrangeUnit[], at: ReadonlyMap<string, Point>): ArrangeUnit[] {
  return units.map((u) => ({ ...u, ...at.get(u.id)! }));
}

/**
 * Whether two units share any area.
 * @param a - One.
 * @param b - The other.
 * @returns True when they overlap.
 */
function overlap(a: ArrangeUnit, b: ArrangeUnit): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** A random board: units of mixed sizes, up to three that stay put, and links that may close loops. */
const board = fc
  .record({
    rects: fc.array(
      fc.record({
        x: fc.double({ min: -3000, max: 3000, noNaN: true }),
        y: fc.double({ min: -3000, max: 3000, noNaN: true }),
        width: fc.double({ min: 120, max: 900, noNaN: true }),
        height: fc.double({ min: 80, max: 700, noNaN: true }),
      }),
      { minLength: 2, maxLength: 18 },
    ),
    still: fc.integer({ min: 0, max: 3 }),
    pairs: fc.array(fc.tuple(fc.nat(17), fc.nat(17)), { maxLength: 24 }),
    acyclic: fc.boolean(),
  })
  .map(({ rects, still, pairs, acyclic }) => {
    const all = rects.map((rect, index) => ({ id: `n${index}`, ...rect }));
    const stays: ArrangeUnit[] = [];
    for (const one of all.slice(0, Math.min(still, all.length - 2))) if (!stays.some((s) => overlap(s, one))) stays.push(one);
    const units = all.filter((one) => !stays.includes(one));
    const drawn = pairs
      .filter(([a, b]) => a < all.length && b < all.length && a !== b)
      .map(([a, b], index) => ({
        id: `e${index}`,
        source: all[acyclic ? Math.min(a, b) : a].id,
        target: all[acyclic ? Math.max(a, b) : b].id,
        createdAt: index % 5,
      }));
    return { units, stays, drawn, acyclic };
  });

describe('planFlowArrange — any board', () => {
  it('covers nothing, neither another unit nor one that stays put', () => {
    fc.assert(
      fc.property(board, ({ units, stays, drawn }) => {
        const now = placed(units, planFlowArrange(units, drawn, stays));
        now.forEach((a, i) => {
          for (const b of [...now.slice(i + 1), ...stays]) expect(overlap(a, b), `${a.id} over ${b.id}`).toBe(false);
        });
      }),
      { numRuns: 300 },
    );
  });

  it('puts every upstream unit left of its downstream when at most one unit stays put', () => {
    fc.assert(
      fc.property(board, ({ units, stays, drawn, acyclic }) => {
        fc.pre(acyclic && stays.length < 2);
        const at = new Map([...placed(units, planFlowArrange(units, drawn, stays)), ...stays].map((u) => [u.id, u]));
        for (const link of drawn) {
          const from = at.get(link.source)!;
          expect(from.x + from.width, `${link.source}>${link.target}`).toBeLessThanOrEqual(at.get(link.target)!.x);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('moves nothing when run again on what it arranged', () => {
    fc.assert(
      fc.property(board, ({ units, stays, drawn }) => {
        const first = planFlowArrange(units, drawn, stays);
        expect(planFlowArrange(placed(units, first), drawn, stays)).toEqual(first);
      }),
      { numRuns: 300 },
    );
  });

  it('gives the same layout whatever order the document lists units and links in', () => {
    fc.assert(
      fc.property(board, ({ units, stays, drawn }) => {
        const shuffled = planFlowArrange([...units].reverse(), [...drawn].reverse(), [...stays].reverse());
        expect(shuffled).toEqual(planFlowArrange(units, drawn, stays));
      }),
      { numRuns: 200 },
    );
  });
});

describe('planFlowArrange — a storyboard', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('hands dagre only the links that give the columns, so shots that follow each other and share characters lay out at once', () => {
    const layout = vi.spyOn(dagre, 'layout');
    const shots = Array.from({ length: 50 }, (_, index) => unit(`s${index}`, index * 40, 400 + index * 30));
    const cast = Array.from({ length: 3 }, (_, index) => unit(`c${index}`, 0, index * 100));
    const drawn = links(
      ...shots.slice(1).map((shot, index) => `s${index}>${shot.id}`),
      ...cast.flatMap((one) => shots.map((shot) => `${one.id}>${shot.id}`)),
    );

    const now = new Map(placed([...shots, ...cast], planFlowArrange([...shots, ...cast], drawn, [])).map((u) => [u.id, u]));

    // Each character reaches every later shot through the first one.
    for (const [graph] of layout.mock.calls) {
      expect(graph.edgeCount()).toBe(49 + 3);
      // The default ranker takes seconds on some boards of a few hundred nodes.
      expect(graph.graph()).toMatchObject({ ranker: 'tight-tree' });
    }
    for (const link of drawn) expect(now.get(link.source)!.x + 288).toBeLessThan(now.get(link.target)!.x);
  });
});

describe('planFlowArrange — flows and unconnected units', () => {
  it('lays a flow left to right from the top-left of what it arranges', () => {
    const units = [unit('c', 0, 900), unit('a', 700, 100), unit('b', 40, 400)];

    const at = planFlowArrange(units, links('a>b', 'b>c'), []);

    expect(at.get('a')).toEqual({ x: 0, y: 100 });
    expect(at.get('b')).toEqual({ x: 288 + COLUMN_GAP, y: 100 });
    expect(at.get('c')).toEqual({ x: 2 * (288 + COLUMN_GAP), y: 100 });
  });

  it('gives each flow a band of its own, in the order they stood from the top', () => {
    const units = [unit('low1', 0, 2000), unit('low2', 100, 2300), unit('top1', 500, 0), unit('top2', 100, 300)];

    const now = new Map(placed(units, planFlowArrange(units, links('low1>low2', 'top1>top2'), [])).map((u) => [u.id, u]));

    expect(now.get('top1')!.y).toBe(0);
    expect(now.get('low1')!.y).toBe(192 + FLOW_GAP);
    expect(now.get('low2')!.y).toBe(192 + FLOW_GAP);
  });

  it('keeps the nodes of one column in the order they stood', () => {
    const units = [unit('src', 0, 0), unit('third', 400, 900), unit('first', 400, 100), unit('second', 400, 500)];

    const at = planFlowArrange(units, links('src>third', 'src>first', 'src>second'), []);

    expect(at.get('first')!.y).toBeLessThan(at.get('second')!.y);
    expect(at.get('second')!.y).toBeLessThan(at.get('third')!.y);
  });

  it('lists a column as the upstream units stand, whatever would take out a crossing', () => {
    // a over b lead to c over d; only turning c and d over takes out the crossing.
    const units = [unit('a', 0, 0), unit('b', 0, 250), unit('c', 400, 0), unit('d', 400, 250)];

    const at = planFlowArrange(units, links('a>c', 'a>d', 'b>c'), []);

    expect(at.get('c')!.y).toBeLessThan(at.get('d')!.y);
  });

  it('makes the rows of unconnected units as wide as the widest flow', () => {
    const chain = Array.from({ length: 6 }, (_, index) => unit(`f${index}`, index * 400, 0));
    const loose = Array.from({ length: 6 }, (_, index) => unit(`u${index}`, index * 400, 900));

    const at = planFlowArrange([...chain, ...loose], links('f0>f1', 'f1>f2', 'f2>f3', 'f3>f4', 'f4>f5'), []);

    expect(new Set(loose.map((one) => at.get(one.id)!.y)).size).toBe(1);
  });

  it('puts unconnected units in rows under every flow, in reading order', () => {
    const units = [
      unit('a', 0, 500),
      unit('b', 50, 800),
      unit('u1', 0, 0),
      unit('u2', 400, 10),
      unit('u3', 800, 0),
      unit('u4', 1200, 20),
      unit('u5', 0, 1500),
    ];

    const at = planFlowArrange(units, links('a>b'), []);

    expect(at.get('a')).toEqual({ x: 0, y: 0 });
    const row = 192 + FLOW_GAP;
    const step = 288 + COLUMN_GAP;
    expect(['u1', 'u2', 'u3', 'u4'].map((id) => at.get(id))).toEqual([0, 1, 2, 3].map((i) => ({ x: i * step, y: row })));
    expect(at.get('u5')).toEqual({ x: 0, y: row + 192 + 48 });
  });

  it('starts from the origin it is given', () => {
    const at = planFlowArrange([unit('b', 0, 0), unit('a', 500, 0)], links('a>b'), [], { x: 24, y: 72 });

    expect(at.get('a')).toEqual({ x: 24, y: 72 });
    expect(at.get('b')).toEqual({ x: 24 + 288 + COLUMN_GAP, y: 72 });
  });

  it('draws the newest link of a loop right to left, whatever order the links are listed in', () => {
    const units = [unit('a', 0, 0), unit('b', 900, 0), unit('c', 300, 500)];
    const loop = links('b>c', 'c>a', 'a>b');

    for (const drawn of [loop, [...loop].reverse()]) {
      const at = planFlowArrange(units, drawn, []);
      expect(at.get('b')!.x).toBeLessThan(at.get('c')!.x);
      expect(at.get('c')!.x).toBeLessThan(at.get('a')!.x);
    }
  });
});

describe('planFlowArrange — which link of a loop runs back', () => {
  const units = [unit('a', 0, 0), unit('b', 900, 0)];

  it('is the newest, not the last by id', () => {
    const at = planFlowArrange(units, [
      { id: 'z', source: 'a', target: 'b', createdAt: 1 },
      { id: 'y', source: 'b', target: 'a', createdAt: 2 },
    ], []);

    expect(at.get('a')!.x).toBeLessThan(at.get('b')!.x);
  });

  it('is the last by id when both were made at once, whatever order they are listed in', () => {
    const both = [
      { id: 'y', source: 'b', target: 'a', createdAt: 1 },
      { id: 'z', source: 'a', target: 'b', createdAt: 1 },
    ];

    for (const drawn of [both, [...both].reverse()]) {
      const at = planFlowArrange(units, drawn, []);
      expect(at.get('b')!.x).toBeLessThan(at.get('a')!.x);
    }
  });
});

describe('planFlowArrange — units that stay put', () => {
  it('leaves a column\'s gap beside one, so its task counts stay in sight', () => {
    const at = planFlowArrange([unit('p', 0, 50), unit('q', 400, 50)], links('p>q'), [unit('stay', 0, 0)]);

    expect(at.get('p')).toEqual({ x: 288 + COLUMN_GAP, y: 50 });
  });

  it('moves a unit of a held flow down until it is clear of another that stays', () => {
    const at = planFlowArrange([unit('b', 400, 0), unit('c', 0, 900)], links('a>b'), [unit('a', 0, 0), unit('other', 360, 50)]);

    expect(at.get('b')).toEqual({ x: 288 + COLUMN_GAP, y: 50 + 192 + 24 });
  });

  it('pulls an upstream unit left of one that stays nearer than the columns would put it', () => {
    const at = planFlowArrange([unit('y', 0, 600), unit('z', 0, 1200)], links('pin>near', 'y>near'), [unit('pin', 0, 0), unit('near', 100, 600)]);

    expect(at.get('y')!.x).toBe(100 - COLUMN_GAP - 288);
  });

  it('goes on under a held flow that stands in the way', () => {
    const units = [unit('b', 400, 0), unit('p', 0, 250), unit('q', 400, 250), unit('d', 400, 300)];

    const at = planFlowArrange(units, links('a>b', 'p>q', 'c>d'), [unit('a', 0, 0), unit('c', 0, 300)]);

    expect(at.get('p')).toEqual({ x: 0, y: 300 + 192 + FLOW_GAP });
  });

  it('starts the next row of unconnected units under one that stays level with the row', () => {
    const units = [unit('u1', 0, 0), unit('u2', 720, 0), unit('u3', 1080, 0), unit('u4', 0, 900)];

    const at = planFlowArrange(units, [], [unit('tall', 360, 0, 288, 500)]);

    expect(at.get('u2')).toEqual({ x: 720, y: 0 });
    expect(at.get('u4')).toEqual({ x: 0, y: 500 + 48 });
  });

  it('lays a flow around the one in its middle: upstream to its left, downstream to its right', () => {
    const song = unit('song', 2000, 1000);
    const units = [unit('lyrics', 5000, 3000), unit('mv', 0, 0)];

    const at = planFlowArrange(units, links('lyrics>song', 'song>mv'), [song]);

    expect(at.has('song')).toBe(false);
    expect(at.get('lyrics')).toEqual({ x: 2000 - COLUMN_GAP - 288, y: 1000 });
    expect(at.get('mv')).toEqual({ x: 2000 + 288 + COLUMN_GAP, y: 1000 });
  });

  it('counts a unit whose only link is to one that stays put as connected', () => {
    const at = planFlowArrange([unit('b', 0, 0), unit('c', 0, 400)], links('a>b'), [unit('a', 1000, 1000)]);

    expect(at.get('b')).toEqual({ x: 1000 + 288 + COLUMN_GAP, y: 1000 });
    expect(at.get('c')!.y).toBeGreaterThanOrEqual(1000 + 192);
  });

  it('keeps a flow that stood above a held one above it', () => {
    const units = [unit('p', 0, 0), unit('q', 400, 0), unit('b', 400, 1000)];

    const at = planFlowArrange(units, links('p>q', 'a>b'), [unit('a', 0, 1000)]);

    expect(at.get('p')!.y).toBe(1000 - FLOW_GAP - 192);
    expect(at.get('q')!.y).toBe(1000 - FLOW_GAP - 192);
  });
});

describe('unitLinks — which links join two units', () => {
  /**
   * A node in the planner's absolute form.
   * @param id - Its id.
   * @param parentId - Its Group.
   * @returns The node.
   */
  const node = (id: string, parentId?: string): DragNode => ({
    id,
    type: 'image',
    parentId,
    absPos: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
  });

  it('counts a member\'s link as its Group\'s, and drops links inside one unit or to a node outside', () => {
    const nodes = [node('g'), node('m1', 'g'), node('m2', 'g'), node('a'), node('out')];

    const joined = unitLinks(links('a>m1', 'm1>m2', 'm2>out', 'a>missing'), nodes, new Set(['g', 'a']));

    expect(joined.map((l) => [l.source, l.target])).toEqual([['a', 'g']]);
  });

  it('joins the members themselves when they are the units', () => {
    const nodes = [node('g'), node('m1', 'g'), node('m2', 'g'), node('a')];

    const joined = unitLinks(links('a>m1', 'm1>m2'), nodes, new Set(['m1', 'm2']));

    expect(joined.map((l) => [l.source, l.target])).toEqual([['m1', 'm2']]);
  });
});
