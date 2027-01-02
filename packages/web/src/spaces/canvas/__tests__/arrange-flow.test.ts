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

import { arrangeUnits, movedNodes, type ArrangeUnit } from '@web/spaces/canvas/arrange-layout';
import { planFlowArrange, unitLinks, type FlowLink } from '@web/spaces/canvas/arrange-flow';
import type { DragNode } from '@web/spaces/canvas/group-drag';
import type { Point } from '@web/spaces/canvas/group-geometry';

/** The gap between two columns: a layer step less an empty node's width. */
const COLUMN_GAP = 72;
/** The gap between two flows. */
const FLOW_GAP = 96;

/**
 * A unit at a place, 288 by 192 unless told otherwise.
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
  it('covers nothing, neither another unit nor one that stays put, at whole coordinates', () => {
    fc.assert(
      fc.property(board, ({ units, stays, drawn }) => {
        const now = placed(units, planFlowArrange(units, drawn, stays));
        for (const one of now) expect([one.x, one.y].every(Number.isInteger), one.id).toBe(true);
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

/**
 * The box around these units.
 * @param units - The units.
 * @returns Its edges.
 */
function span(units: readonly ArrangeUnit[]): { left: number; top: number; right: number; bottom: number } {
  return {
    left: Math.min(...units.map((u) => u.x)),
    top: Math.min(...units.map((u) => u.y)),
    right: Math.max(...units.map((u) => u.x + u.width)),
    bottom: Math.max(...units.map((u) => u.y + u.height)),
  };
}

/** A canvas as a drag at some zoom leaves it: fractional places, pictures of any ratio, a few locked nodes, several flows. */
const canvas = fc
  .record({
    zoom: fc.integer({ min: 50, max: 150 }),
    nodes: fc.array(
      fc.record({
        x: fc.nat(3000),
        y: fc.nat(3500),
        height: fc.constantFrom(104, 166.375, 194, 288, 504.22),
        locked: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
      }),
      { minLength: 3, maxLength: 14 },
    ),
    parts: fc.integer({ min: 2, max: 5 }),
    // Two different nodes of one part, so every link is drawn and most boards hold several flows.
    pairs: fc.array(fc.record({ part: fc.nat(3), from: fc.nat(13), on: fc.nat(12) }), { minLength: 3, maxLength: 30 }),
    wholeFlowLocked: fc.boolean(),
  })
  .map(({ zoom, nodes, parts, pairs, wholeFlowLocked }) => ({
    nodes: nodes.map((one, index): DragNode => ({
      id: `n${index}`,
      type: 'image',
      absPos: { x: (one.x * 100) / zoom, y: (one.y * 100) / zoom },
      size: { width: 288, height: one.height },
    })),
    // The last part is left unconnected.
    drawn: pairs.flatMap(({ part, from, on }, index) => {
      const members = nodes.flatMap((_, at) => (at % parts === part % (parts - 1) ? [at] : []));
      if (members.length < 2) return [];
      const a = members[from % members.length];
      const b = members[(from + 1 + (on % (members.length - 1))) % members.length];
      return [{ id: `e${index}`, source: `n${Math.min(a, b)}`, target: `n${Math.max(a, b)}`, createdAt: index }];
    }),
    locked: new Set(
      nodes.flatMap((one, index) => ((wholeFlowLocked ? index % parts === 0 : one.locked) ? [`n${index}`] : [])).slice(0, wholeFlowLocked ? undefined : 3),
    ),
  }));

/**
 * One press of Tidy up on these nodes, as the canvas runs it.
 * @param nodes - The nodes.
 * @param drawn - The links.
 * @param locked - The locked ones.
 * @returns The nodes afterwards and how many moved.
 */
function press(nodes: DragNode[], drawn: readonly FlowLink[], locked: ReadonlySet<string>): { nodes: DragNode[]; moves: number } {
  const picked = arrangeUnits(nodes.map((one) => one.id), nodes, locked, new Set());
  const moved = movedNodes(nodes, picked.units, planFlowArrange(picked.units, drawn, picked.stays), new Set());
  return { nodes: nodes.map((one) => ({ ...one, absPos: moved.get(one.id) ?? one.absPos })), moves: moved.size };
}

describe('Tidy up — any canvas', () => {
  it('moves nothing on the second press', () => {
    fc.assert(
      fc.property(canvas, ({ nodes, drawn, locked }) => {
        expect(press(press(nodes, drawn, locked).nodes, drawn, locked).moves).toBe(0);
      }),
      { numRuns: 1000 },
    );
  });

  it('keeps flows in the order they stood, apart from each other, and unconnected nodes under them all', () => {
    fc.assert(
      fc.property(canvas, ({ nodes, drawn, locked }) => {
        const flowOf = new Map(nodes.map((one) => [one.id, one.id]));
        for (let pass = 0; pass < nodes.length; pass += 1) {
          for (const { source, target } of drawn) {
            const low = [flowOf.get(source)!, flowOf.get(target)!].sort()[0];
            flowOf.set(source, low);
            flowOf.set(target, low);
          }
        }
        const linked = new Set(drawn.flatMap((l) => [l.source, l.target]));
        /**
         * Each flow's units, by the flow's name.
         * @param list - The nodes, somewhere.
         * @returns The flows.
         */
        const flowsOf = (list: readonly DragNode[]): Map<string, ArrangeUnit[]> => {
          const out = new Map<string, ArrangeUnit[]>();
          for (const one of list) {
            if (!linked.has(one.id)) continue;
            const name = flowOf.get(one.id)!;
            out.set(name, [...(out.get(name) ?? []), { id: one.id, ...one.absPos, ...one.size }]);
          }
          return out;
        };
        const after = press(nodes, drawn, locked).nodes;
        const before = flowsOf(nodes);
        const now = flowsOf(after);
        const order = [...before.keys()].sort((a, b) => span(before.get(a)!).top - span(before.get(b)!).top);
        // Two that stood level have no order to keep.
        fc.pre(new Set([...before.values()].map((flow) => span(flow).top)).size === before.size);
        const held = order.filter((name) => now.get(name)!.some((u) => locked.has(u.id)));
        const spans = new Map(order.map((name) => [name, span(now.get(name)!)]));
        const free = order.filter((name) => !held.includes(name));
        free.slice(1).forEach((name, i) => expect(spans.get(free[i])!.bottom, `${free[i]} over ${name}`).toBeLessThan(spans.get(name)!.top));
        for (const name of free) {
          if (held.length > 0 && order.indexOf(name) < order.indexOf(held[0])) {
            expect(spans.get(name)!.bottom, `${name} above every held flow`).toBeLessThan(Math.min(...held.map((h) => spans.get(h)!.top)));
          }
          for (const h of held.filter((one) => order.indexOf(one) < order.indexOf(name))) {
            expect(spans.get(name)!.top, `${name} under ${h}`).toBeGreaterThan(spans.get(h)!.bottom);
          }
          const box = spans.get(name)!;
          for (const other of held.map((h) => spans.get(h)!)) {
            const apart = Math.max(box.left - other.right, other.left - box.right, box.top - other.bottom, other.top - box.bottom);
            // Places are rounded to whole pixels.
            expect(apart, `room between ${name} and a held flow`).toBeGreaterThan(FLOW_GAP - 1);
          }
        }
        const floor = Math.max(...[...spans.values()].map((one) => one.bottom));
        for (const one of after) if (!linked.has(one.id) && !locked.has(one.id)) expect(one.absPos.y, one.id).toBeGreaterThan(floor);
      }),
      { numRuns: 1000 },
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

  it('goes on under it even when a lone unit there would send it off to the side', () => {
    const units = [unit('b', 400, 0), unit('p', 0, 250), unit('q', 400, 250), unit('d', 400, 300)];

    const at = planFlowArrange(units, links('a>b', 'p>q', 'c>d'), [unit('a', 0, 0), unit('c', 0, 300), unit('lone', 720, 300)]);

    expect(at.get('p')).toEqual({ x: 0, y: 300 + 192 + FLOW_GAP });
  });

  it('goes on under a held flow it clears by less than the gap between flows', () => {
    const units = [unit('b', 400, 0), unit('p', 0, 250), unit('q', 400, 250), unit('d', 400, 600)];

    const at = planFlowArrange(units, links('a>b', 'p>q', 'c>d'), [unit('a', 0, 0), unit('c', 0, 520)]);

    expect(at.get('p')).toEqual({ x: 0, y: 520 + 192 + FLOW_GAP });
  });

  it('goes on under as many held flows as stand in the way', () => {
    const units = [unit('b', 400, 0), unit('p', 0, 250), unit('q', 400, 250), unit('d', 400, 300), unit('f', 400, 600), unit('h', 400, 900)];

    const at = planFlowArrange(units, links('a>b', 'p>q', 'c>d', 'e>f', 'g>h'), [unit('a', 0, 0), unit('c', 0, 300), unit('e', 0, 600), unit('g', 0, 900)]);

    expect(at.get('p')).toEqual({ x: 0, y: 900 + 192 + FLOW_GAP });
  });

  it('lays a held flow around the topmost of the ones that stay in it', () => {
    const at = planFlowArrange([unit('b', 400, 0)], links('a>b', 'c>b'), [unit('a', 0, 0), unit('c', 0, 1000)]);

    // Level with the middle of the column a and c would make.
    expect(at.get('b')).toEqual({ x: 288 + COLUMN_GAP, y: (192 + 48) / 2 });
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

describe('planFlowArrange — flows that are locked, wholly or in several places', () => {
  it('keeps the order and the gap of two flows above a held one, whatever their ids', () => {
    const units = [unit('z1', 0, 0), unit('z2', 400, 0), unit('p1', 0, 400), unit('p2', 400, 400), unit('b', 400, 2000)];

    const at = planFlowArrange(units, links('z1>z2', 'p1>p2', 'a>b'), [unit('a', 0, 2000)]);

    expect(at.get('p1')!.y).toBe(2000 - FLOW_GAP - 192);
    expect(at.get('z1')!.y).toBe(at.get('p1')!.y - FLOW_GAP - 192);
  });

  it('leaves the same gap under a held flow, one standing far to its side included', () => {
    for (const x of [0, 3000]) {
      const units = [unit('b', x + 400, 0), unit('p', 0, 100), unit('q', 400, 100)];

      const at = planFlowArrange(units, links('a>b', 'p>q'), [unit('a', x, 0)]);

      expect(at.get('p')!.y).toBe(192 + FLOW_GAP);
    }
  });

  it('puts one fed by two that stay right of the one farther right, whichever stands higher', () => {
    const at = planFlowArrange([unit('b', 0, 900)], links('near>b', 'far>b'), [unit('near', 0, 0), unit('far', 1500, 600)]);

    expect(at.get('b')!.x).toBe(1500 + 288 + COLUMN_GAP);
  });

  it('goes under a held flow that moving off a lone unit would bring it up against', () => {
    // Under the first held flow, p>q stands clear left of the second one until `lone` sends it right.
    const units = [unit('h', 400, 0), unit('p', 0, 250), unit('q', 400, 250), unit('b', 1500, 400)];
    const stays = [unit('first', 0, 0), unit('a', 1050, 400), unit('lone', 0, 400)];

    const at = planFlowArrange(units, links('first>h', 'p>q', 'a>b'), stays);

    expect(at.get('p')).toEqual({ x: 0, y: 400 + 192 + FLOW_GAP });
    expect(at.get('q')).toEqual({ x: 288 + COLUMN_GAP, y: 400 + 192 + FLOW_GAP });
  });

  it('makes the rows of unconnected units as wide as the widest flow, however far right one that stays is', () => {
    const loose = Array.from({ length: 6 }, (_, index) => unit(`u${index}`, index * 400, 2000));
    const rows = (at: ReadonlyMap<string, Point>): number[] => {
      const counts = new Map<number, number>();
      for (const one of loose) counts.set(at.get(one.id)!.y, (counts.get(at.get(one.id)!.y) ?? 0) + 1);
      return [...counts.values()];
    };

    // A held flow of two columns, far to the right: a row still takes four.
    expect(rows(planFlowArrange([unit('b', 0, 0), ...loose], links('a>b'), [unit('a', 6000, 0)]))).toEqual([4, 2]);
    // A flow of six locked whole is a flow too: a row takes six.
    const six = Array.from({ length: 6 }, (_, index) => unit(`s${index}`, index * 360, 0));
    const chain = links('s0>s1', 's1>s2', 's2>s3', 's3>s4', 's4>s5');
    expect(rows(planFlowArrange(loose, chain, six))).toEqual([6]);
    // So is one of six that moves, above a held one.
    expect(rows(planFlowArrange([...six, unit('b', 400, 1000), ...loose], [...chain, ...links('a>b').map((one) => ({ ...one, id: 'held' }))], [unit('a', 0, 1000)]))).toEqual([6]);
  });

  it('counts a flow locked whole as a flow: others go under it, and unconnected units under them all', () => {
    const locked = [unit('a', 0, 0), unit('b', 360, 0), unit('c', 720, 600)];
    const units = [unit('p', 0, 100), unit('q', 400, 100), unit('loose', 900, 0)];

    const at = planFlowArrange(units, links('a>b', 'b>c', 'p>q'), locked);

    expect(at.get('p')!.y).toBe(600 + 192 + FLOW_GAP);
    expect(at.get('loose')!.y).toBe(600 + 192 + FLOW_GAP + 192 + FLOW_GAP);
  });

  it('keeps a flow that stood on top above every held flow, not only the first', () => {
    // a>b stood higher than c>d, but its locked a holds it far below.
    const units = [unit('p', 0, 0), unit('q', 400, 0), unit('b', 400, 100), unit('d', 400, 500)];

    const at = planFlowArrange(units, links('p>q', 'a>b', 'c>d'), [unit('a', 0, 2000), unit('c', 0, 500)]);

    expect(at.get('p')).toEqual({ x: 0, y: 500 - FLOW_GAP - 192 });
  });

  it('goes on under a second held flow it stood below', () => {
    const units = [unit('b', 400, 0), unit('d', 400, 2000), unit('p', 0, 2500), unit('q', 400, 2500)];

    const at = planFlowArrange(units, links('a>b', 'c>d', 'p>q'), [unit('a', 0, 0), unit('c', 0, 2000)]);

    expect(at.get('p')).toEqual({ x: 0, y: 2000 + 192 + FLOW_GAP });
  });

  it('moves a flow above a held one off another unit that stays there', () => {
    const units = [unit('p', 0, 0), unit('q', 400, 0), unit('b', 400, 1000)];

    const at = planFlowArrange(units, links('p>q', 'a>b'), [unit('a', 0, 1000), unit('wall', 0, 700)]);

    expect(at.get('p')!.x).toBe(288 + COLUMN_GAP);
  });
});

describe('planFlowArrange — boards one pass does not settle', () => {
  /**
   * Arranges twice and expects the second to move nothing.
   * @param units - The units that move.
   * @param drawn - The links.
   * @param stays - The units that stay.
   */
  function settles(units: ArrangeUnit[], drawn: FlowLink[], stays: ArrangeUnit[]): void {
    const once = placed(units, planFlowArrange(units, drawn, stays));
    expect(placed(once, planFlowArrange(once, drawn, stays))).toEqual(once);
  }

  it('goes on until an answer comes back', () => {
    const units = [
      unit('n2', 1500, 780, 288, 104),
      unit('n3', 700, 550, 288, 500),
      unit('n4', 1110, 490, 288, 500),
      unit('n5', 270, 860, 288, 104),
      unit('n6', 590, 1040, 288, 500),
      unit('n7', 1090, 260, 288, 288),
      unit('n8', 440, 210, 288, 104),
      unit('n9', 30, 1420, 288, 192),
      unit('n10', 1900, 640, 288, 500),
    ];

    settles(units, links('n6>n8', 'n3>n7', 'n2>n9', 'n0>n3', 'n7>n4', 'n2>n8', 'n6>n3', 'n7>n0', 'n2>n0'), [unit('n0', 290, 1910, 288, 500), unit('n1', 1580, 1440)]);
  });

  it('takes the same one of answers that take turns, whichever it started from', () => {
    const units = [
      unit('n2', 790, 1660, 288, 104),
      unit('n3', 1770, 1330, 288, 500),
      unit('n4', 900, 220, 288, 104),
      unit('n5', 1680, 1970, 288, 288),
      unit('n6', 1630, 1610, 288, 104),
      unit('n7', 1910, 1650, 288, 288),
      unit('n8', 810, 870, 288, 500),
      unit('n9', 410, 1150, 288, 288),
      unit('n10', 1220, 1310, 288, 500),
      unit('n11', 1180, 1070, 288, 288),
      unit('n12', 1350, 770, 288, 104),
      unit('n13', 630, 410, 288, 192),
    ];

    settles(
      units,
      links('n12>n13', 'n1>n4', 'n12>n9', 'n0>n9', 'n6>n4', 'n5>n12', 'n10>n8', 'n3>n1', 'n9>n11', 'n3>n11'),
      [unit('n0', 540, 1860, 288, 104), unit('n1', 880, 180)],
    );
  });
});

describe('planFlowArrange — sizes a rounding hair off', () => {
  const HAIR = 1e-10;

  it('lays out a 16:9 picture the same whichever side of 166.375 it was read at', () => {
    const [under, over] = [-HAIR, HAIR].map((hair) =>
      planFlowArrange(
        [unit('src', 0, 0), unit('a', 400, 0, 288, 166.375 + hair), unit('b', 400, 300, 288, 100.12), unit('c', 400, 600)],
        links('src>a', 'src>b', 'src>c'),
        [],
      ),
    );

    expect(under).toEqual(over);
  });

  it('keeps a unit that starts just where another ends in its row', () => {
    const [exact, hair] = [0, -HAIR].map((more) =>
      planFlowArrange([{ ...unit('a', 400, 0, 288, 208), rowHeight: 100 + more }, unit('b', 0, 100)], [], []),
    );

    expect(hair).toEqual(exact);
    expect(hair.get('b')!.x).toBeLessThan(hair.get('a')!.x);
  });
});

describe('planFlowArrange — room around a unit that stays', () => {
  it('keeps the task counts beside it clear', () => {
    const at = planFlowArrange([unit('p', 300, 0), unit('q', 700, 0)], links('p>q'), [unit('stay', 0, 0)], { x: 300, y: 0 });

    expect(at.get('p')!.x).toBe(288 + COLUMN_GAP);
  });

  it('keeps the least room above and below it', () => {
    const at = planFlowArrange([unit('p', 0, 200), unit('q', 400, 200)], links('p>q'), [unit('stay', 0, 0)], { x: 0, y: 200 });

    expect(at.get('p')!.x).toBe(288 + COLUMN_GAP);
  });
});

describe('planFlowArrange — rows of unconnected units', () => {
  it('starts them on a whole pixel, so locking the tallest of a row moves no other', () => {
    const loose = Array.from({ length: 6 }, (_, index) => unit(`u${index}`, index * 400, 2000, 288, index === 1 ? 504 : 192));
    const units = [unit('a', 0, 0, 288, 166.375), unit('b', 400, 0, 288, 166.375), ...loose];
    const first = placed(units, planFlowArrange(units, links('a>b'), []));

    const again = planFlowArrange(first.filter((one) => one.id !== 'u1'), links('a>b'), first.filter((one) => one.id === 'u1'));

    for (const [id, at] of again) expect(at, id).toMatchObject({ x: first.find((one) => one.id === id)!.x, y: first.find((one) => one.id === id)!.y });
  });

  it('keeps the rows as they are when a node in the second one is locked, whatever the heights', () => {
    const units = Array.from({ length: 9 }, (_, index) => unit(`u${index}`, (index % 4) * 360, Math.floor(index / 4) * 400, 288, index === 5 ? 300 : 162.875));
    const now = placed(units, planFlowArrange(units, [], []));

    const at = planFlowArrange(now.filter((u) => u.id !== 'u5'), [], [now[5]]);

    for (const one of now) if (one.id !== 'u5') expect(at.get(one.id), one.id).toEqual({ x: one.x, y: one.y });
  });

  it('orders them by the height each draws, not by the row of results under it', () => {
    // b and d stand 60 under where a and c end, level with the results under a.
    const units = [{ ...unit('a', 0, 0, 288, 300), rowHeight: 192 }, unit('c', 360, 0), unit('b', 0, 252), unit('d', 360, 252)];

    const at = planFlowArrange(units, [], []);

    expect(['a', 'c', 'b', 'd'].map((id) => at.get(id)!.x)).toEqual([0, 360, 720, 1080]);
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
