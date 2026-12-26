// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The counts that sit outside a node's top-right corner (#186 §7.1).
 *
 * They are the whole of what the shared document says about this node's
 * tasks. Clicking one opens the list filtered to that state, which is the
 * only way the detail behind a number is fetched.
 *
 * A state this node has nothing in draws nothing: zero is not a value the
 * column renders, it is the absence of that count (user 2026-09-06). The ones
 * that are there keep their lifecycle order, so a user who has seen the
 * column before knows which is which without reading the numbers.
 */

import * as React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TooltipProvider } from '@web/components/ui/tooltip';
import {
  COUNTS_CELL_BORDER,
  COUNTS_CELL_MARK,
  COUNTS_CELL_PADDING,
} from '@web/spaces/canvas/overlay-scale';
import { TaskCountColumn } from '@web/spaces/canvas/tasks/TaskCountColumn';
import { RightToLeftRoot, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

/**
 * The column under the app's single tooltip provider, which is where the
 * counts hang their per-state tip.
 * @param props - The column's own inputs.
 * @param root - What the page is wrapped in.
 * @returns The rendered tree.
 */
function renderColumn(props: React.ComponentProps<typeof TaskCountColumn>, root?: typeof RightToLeftRoot): ReturnType<typeof render> {
  return render(
    // The app's own delay (`App.tsx`), so a tip opens in the time a hover in the product takes.
    <TooltipProvider delayDuration={100}>
      <TaskCountColumn {...props} />
    </TooltipProvider>,
    { wrapper: root },
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const COUNTS = { running: 2, done: 1, failed: 0, expired: 3 };

describe('TaskCountColumn', () => {
  it('draws only the states this node has something in, in lifecycle order', () => {
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    const shown = screen.getAllByTestId(/^task-count-/).map((el) => el.getAttribute('data-testid'));
    expect(shown).toEqual(['task-count-running', 'task-count-done', 'task-count-expired']);
  });

  // The canvas takes the ended states away once a cell is too small to aim at.
  // What is still happening stays (user 2026-09-13).
  it('keeps the running count when the ended ones are not drawn', () => {
    renderColumn({ counts: COUNTS, endedShown: false, openFor: null, onOpen: vi.fn() });

    const shown = screen.getAllByTestId(/^task-count-/).map((el) => el.getAttribute('data-testid'));
    expect(shown).toEqual(['task-count-running']);
  });

  it('draws nothing when the ended ones are not drawn and none is running', () => {
    renderColumn({
      counts: { running: 0, done: 4, failed: 2, expired: 1 },
      endedShown: false,
      openFor: null,
      onOpen: vi.fn(),
    });

    expect(screen.queryByTestId('node-task-counts')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^task-count-/)).toHaveLength(0);
  });

  it('draws the shape alone, with nothing to read', () => {
    // The icon says which state; how many is what the tip answers, so the
    // cell itself carries no text (user 2026-09-06).
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    expect(screen.getByTestId('task-count-running')).toHaveTextContent('');
    expect(screen.getByTestId('task-count-expired')).toHaveTextContent('');
  });

  it('names the state and its count when the pointer rests on it', () => {
    // An icon on its own says nothing to a user meeting it for the first
    // time, and the number it replaced has to stay reachable.
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    return userEvent
      .hover(screen.getByTestId('task-count-expired'))
      .then(() => screen.findAllByText('Expired · 3'))
      .then((found) => {
        expect(found.length).toBeGreaterThan(0);
      });
  });

  it('draws nothing at all on a node that carries no task', () => {
    // A node nobody has uploaded to yet is the common case on a fresh canvas,
    // and a column of four dimmed zeroes on every one of them is the loudest
    // thing on the board while saying nothing.
    renderColumn({
      counts: { running: 0, done: 0, failed: 0, expired: 0 },
      endedShown: true,
      openFor: null,
      onOpen: vi.fn(),
    });

    expect(screen.queryByTestId('node-task-counts')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^task-count-/)).toHaveLength(0);
  });

  it('offers every count it draws, since each one has a list behind it', () => {
    const onOpen = vi.fn();
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: onOpen });

    for (const status of ['running', 'done', 'expired'] as const) {
      const cell = screen.getByTestId(`task-count-${status}`);
      expect(cell).toBeEnabled();
      // A count that opens a list has to look like it does; the shared
      // `outline` variant answers a pointer and this one has to as well.
      expect(cell.className).toMatch(/hover-enabled:bg-accent(\s|$)/);
    }
  });

  it('keeps the number readable and puts the state on the dot', () => {
    // Light theme measured the state colours at 3.4–4.6 against the cell fills
    // — under the 4.5 a 11px number needs (WCAG 1.4.3). The dot is a graphic
    // and clears its own 3:1 floor at every one of them, so the state rides on
    // the dot and the number takes the foreground (user 2026-09-06).
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    const cell = screen.getByTestId('task-count-running');
    expect(cell.className).not.toContain('text-status-info-foreground');
    const mark = cell.querySelector('svg');
    expect(mark?.getAttribute('class')).toContain('text-status-info-foreground');
  });

  it('holds its fill when the pointer crosses the open one', () => {
    // The open cell keeps the base fill its neighbours have, so what says it is
    // open is the coloured rim. Without repeating that fill under
    // `hover-enabled:` it would take the variant's `hover-enabled:bg-accent`
    // like any other cell; sharing the modifier, the merge keeps only its own.
    renderColumn({ counts: COUNTS, endedShown: true, openFor: 'done', onOpen: vi.fn() });

    const cell = screen.getByTestId('task-count-done').className;
    expect(cell).toContain('hover-enabled:bg-background');
    expect(cell).not.toMatch(/hover-enabled:bg-accent(\s|$)/);
    // A fill darker than the unopened cells beside it made the one the user
    // picked read as the least present of the four.
    expect(cell).not.toContain('bg-muted');
  });

  it('gives each state its own shape, the same four the rows use', () => {
    // Two of the four colours read as one thing at this size, so the shape is
    // what tells them apart (user 2026-09-06).
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    const drawings = ['running', 'done', 'expired'].map(
      (status) => screen.getByTestId(`task-count-${status}`).querySelector('svg')?.innerHTML ?? '',
    );
    expect(new Set(drawings).size).toBe(3);
    expect(screen.getByTestId('task-count-running').querySelector('svg')?.getAttribute('class')).toContain(
      'animate-spin',
    );
  });

  it('asks for the list of whichever state was clicked', () => {
    const onOpen = vi.fn();
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: onOpen });

    fireEvent.click(screen.getByTestId('task-count-done'));

    expect(onOpen).toHaveBeenCalledExactlyOnceWith('done');
  });

  it('closes the list when the open state is clicked again', () => {
    const onOpen = vi.fn();
    renderColumn({ counts: COUNTS, endedShown: true, openFor: 'done', onOpen: onOpen });

    fireEvent.click(screen.getByTestId('task-count-done'));

    expect(onOpen).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('marks the one whose list is open', () => {
    renderColumn({ counts: COUNTS, endedShown: true, openFor: 'done', onOpen: vi.fn() });

    expect(screen.getByTestId('task-count-done')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('task-count-running')).toHaveAttribute('aria-pressed', 'false');
  });

  // The canvas does not mirror: the column stands right of its node whatever
  // the page's direction, so a tip on its left would cover the node.
  it('opens a tip away from the node on a page laid out right to left', async () => {
    turnPageRightToLeft();
    // Room on every side: jsdom measures the window at zero, and an overlay
    // with no room where it was asked for flips to the other side.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'task-count-running' ? new DOMRect(500, 400, 24, 24) : new DOMRect();
    });
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() }, RightToLeftRoot);

    await userEvent.setup().hover(screen.getByTestId('task-count-running'));

    await waitFor(() => expect(document.querySelector('[data-radix-popper-content-wrapper] [data-side]')).toHaveAttribute('data-side', 'right'));
  });
});

/**
 * A cell's width is written twice: the classes here render it, and
 * `overlay-scale.ts` adds the same three numbers up to decide the zoom below
 * which a cell is too small to aim at. Nothing in a browser ties the two
 * together — jsdom applies no stylesheet — so read the width back off the
 * classes the cell actually carries. Widening the padding then fails here
 * instead of leaving that zoom pointing at a width the cell no longer has.
 */
describe('the width the cell renders and the width the zoom threshold uses', () => {
  // Tailwind's spacing scale: one unit is 0.25rem at the root font size.
  const SPACING_UNIT_PX = 4;

  it('are the same three numbers', () => {
    renderColumn({ counts: COUNTS, endedShown: true, openFor: null, onOpen: vi.fn() });

    const cell = screen.getByTestId('task-count-running');
    const markClasses = cell.querySelector('svg')?.getAttribute('class') ?? '';
    const mark = /(?:^|\s)size-([\d.]+)(?:\s|$)/.exec(markClasses)?.[1];
    const padding = /(?:^|\s)p-([\d.]+)(?:\s|$)/.exec(cell.className)?.[1];

    expect(Number(mark) * SPACING_UNIT_PX).toBe(COUNTS_CELL_MARK);
    expect(Number(padding) * SPACING_UNIT_PX).toBe(COUNTS_CELL_PADDING);
    // The `outline` variant's bare `border` class, which Tailwind renders at
    // 1px. `border-2` and friends fail this, as every rule in the product is
    // one pixel.
    expect(cell.className).toMatch(/(?:^|\s)border(?:\s|$)/);
    expect(COUNTS_CELL_BORDER).toBe(1);
  });
});
