// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ModelEntry } from '@breatic/shared';
import { PARAMS_PILL_CLASS } from '@web/spaces/canvas/generate/generate-tools';
import { ModePill } from '@web/spaces/canvas/generate/ModeToggle';
import { ModelPicker } from '@web/spaces/canvas/generate/ModelPicker';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

/**
 * The generate footer in a long locale (inner#2384 visual review): the settings
 * summary and the camera pill keep their text, and the mode and model pills,
 * whose full names their lists show, give way first.
 */
describe('the generate footer in a long locale', () => {
  it('keeps the settings and camera pills at their own width', () => {
    expect(PARAMS_PILL_CLASS.split(' ')).toContain('shrink-0');
  });

  it('lets the mode pill shrink and cut its name', () => {
    render(<ModePill value='t2v' options={[{ value: 't2v' }]} onChange={vi.fn()} triggerTestId='mode' />);
    const classes = screen.getByTestId('mode').className.split(' ');
    expect(classes).toContain('min-w-0');
    expect(classes).not.toContain('shrink-0');
  });

  it('lets the model pill grow to show a variant name and shrink when the row is full', () => {
    const model = { id: 'm', name: 'Mureka V9.5', icon: 'mureka', modes: ['t2m'] } as unknown as ModelEntry;
    renderWithTooltips(<ModelPicker models={[model]} value='m' onChange={vi.fn()} />);
    const classes = screen.getByTestId('generate-model-trigger').className.split(' ');
    expect(classes).toContain('min-w-0');
    expect(classes).toContain('max-w-[12rem]');
    expect(classes).not.toContain('shrink-0');
  });

  it('breaks a switch hint between phrases, so a Japanese loanword stays whole', () => {
    render(<ParamToggleRow id='relaxed' label='審査の緩和' checked={false} onCheckedChange={vi.fn()} hint='エンタープライズ限定' />);
    expect(screen.getByTestId('relaxed-hint').className).toContain('[word-break:auto-phrase]');
  });
});

describe('a preset group with a fixed column count', () => {
  it('lays the options out in that many equal columns', () => {
    render(
      <ParamOptionGroup label='' options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) }))} value={1}
        onSelect={vi.fn()} testIdPrefix='p' columns={4} />,
    );
    const row = screen.getByTestId('p-1').parentElement;
    expect(row?.className).toContain('grid-cols-4');
  });
});
