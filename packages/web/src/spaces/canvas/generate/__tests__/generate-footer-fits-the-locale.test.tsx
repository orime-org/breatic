// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ModelEntry } from '@breatic/shared';
import { PARAMS_PILL_CLASS } from '@web/spaces/canvas/generate/generate-tools';
import { ModePill } from '@web/spaces/canvas/generate/ModeToggle';
import { ModelPicker } from '@web/spaces/canvas/generate/ModelPicker';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

/**
 * The generate footer in a long locale (inner#2384 visual review): the settings
 * summary and the camera pill keep their text, and the mode pill, whose full
 * name its list shows, gives way first.
 */
describe('the generate footer in a long locale', () => {
  it('lets the settings and camera pills give way only once the mode pill has, so the run button stays in the panel', () => {
    const classes = PARAMS_PILL_CLASS.split(' ');
    expect(classes).toContain('min-w-0');
    // Factor 1: once the mode pill stops, these take the whole shortfall
    // (factors summing under 1 would leave part of it overflowing).
    expect(classes.some((c) => c.startsWith('shrink'))).toBe(false);
  });

  it('lets the mode pill give way first, cutting its name', () => {
    renderWithTooltips(<ModePill value='t2v' options={[{ value: 't2v', testId: 'mode-t2v' }]} onChange={vi.fn()} triggerTestId='mode' />);
    const classes = screen.getByTestId('mode').className.split(' ');
    // Never narrower than its own chevron: padding 20 + border 2 + gap 4 + chevron 14.
    expect(classes).toContain('min-w-10');
    // A million times the settings pill's factor: while it still has room,
    // their share stays under a layout unit and draws no ellipsis.
    expect(classes).toContain('shrink-[1000000]');
  });

  it('names the whole mode on hover, where the pill cuts it short', async () => {
    renderWithTooltips(<ModePill value='t2v' options={[{ value: 't2v', testId: 'mode-t2v' }]} onChange={vi.fn()} triggerTestId='mode' />);
    const shown = screen.getByTestId('mode').textContent ?? '';
    expect(shown).not.toBe('');
    fireEvent.pointerMove(screen.getByTestId('mode'), { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe(shown);
  });

  it('lets the model pill grow to show a variant name and keeps it at that width (inner#2192)', () => {
    const model = { id: 'm', name: 'Mureka V9.5', icon: 'mureka', modes: ['t2m'] } as unknown as ModelEntry;
    renderWithTooltips(<ModelPicker models={[model]} value='m' onChange={vi.fn()} />);
    const classes = screen.getByTestId('generate-model-trigger').className.split(' ');
    expect(classes).toContain('shrink-0');
    expect(classes).toContain('max-w-[12rem]');
  });

  it('breaks a switch hint between phrases, so a Japanese loanword stays whole', () => {
    render(<ParamToggleRow id='relaxed' label='審査の緩和' checked={false} onCheckedChange={vi.fn()} hint='エンタープライズ限定' />);
    expect(screen.getByTestId('relaxed-hint').className).toContain('[word-break:auto-phrase]');
  });
});

describe('a preset group in equal columns', () => {
  it('lays short options out in four of them', () => {
    render(
      <ParamOptionGroup label='' options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) }))} value={1}
        onSelect={vi.fn()} testIdPrefix='p' columns={4} />,
    );
    const row = screen.getByTestId('p-1').parentElement;
    expect(row?.className).toContain('grid-cols-4');
    // A quarter of a mini-tool panel is 73px: the tighter inset of the even
    // layout leaves "Treble boost" its 72px of text.
    expect(screen.getByTestId('p-1').className.split(' ')).toContain('px-1');
  });

  it.each([
    { labels: ['a'.repeat(12), 'b'.repeat(12)], columns: 'grid-cols-4', name: 'four while every label has at most 12 characters' },
    { labels: ['a'.repeat(13), 'b'.repeat(13)], columns: 'grid-cols-2', name: 'two once the labels have 13' },
    { labels: ['Flat', 'Voice', 'Reducción de graves', 'Phone'], columns: 'grid-cols-2', name: 'two for one long label among short ones' },
    { labels: ['描述画面', '生成提示词'], columns: 'grid-cols-4', name: 'four for Chinese labels of five characters' },
    { labels: ['画面を説明', 'プロンプトを作成'], columns: 'grid-cols-2', name: 'two for a Japanese label, whose characters are each two wide' },
  ])('stands the options in $name (inner#2466)', ({ labels, columns }) => {
    render(<ParamOptionGroup label='' options={labels.map((label) => ({ value: label, label }))} value={undefined} onSelect={vi.fn()} testIdPrefix='p' columns={4} />);
    const row = screen.getByTestId(`p-${labels[0] ?? ''}`).parentElement;
    expect(row?.className.split(' ').filter((c) => c.startsWith('grid-cols-'))).toEqual([columns]);
  });
});

describe('options listed one to a row', () => {
  it('wrap a label longer than the row and grow with it (inner#2466)', () => {
    render(<ParamOptionGroup label='' options={[{ value: 1, label: 'A label longer than its row' }]} value={1} onSelect={vi.fn()} testIdPrefix='p' stack />);
    const classes = screen.getByTestId('p-1').className.split(' ');
    expect(classes).toContain('whitespace-normal');
    expect(classes).not.toContain('whitespace-nowrap');
    expect(classes.filter((c) => c.startsWith('h-') && c !== 'h-auto')).toEqual([]);
  });
});
