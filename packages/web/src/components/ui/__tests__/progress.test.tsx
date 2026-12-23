import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import postcss from 'postcss';

import { Progress } from '@web/components/ui/progress';

describe('Progress', () => {
  it('renders a progressbar whose fill shows the value', () => {
    render(<Progress value={40} data-testid='p' />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '40');
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.style.transform).toBe('translateX(-60%)');
  });

  it('shows indeterminate progress when the value is null', () => {
    render(<Progress value={null} />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('data-state', 'indeterminate');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect((bar.firstElementChild as HTMLElement).className).toContain('progress-indeterminate');
  });

  // Right to left the whole bar is mirrored, so the fill and the sliding band both start at the right and run left. The
  // fill keeps its own transform, and the track inside runs as it is written: a direction on it would move the band.
  it.each([['a known value', 40], ['no known value', null]])('is mirrored as a whole right to left with %s (inner#2466)', (_, value) => {
    render(<Progress value={value} />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveClass('rtl:-scale-x-100');
    expect(bar).not.toHaveAttribute('dir');
    expect((bar.firstElementChild as HTMLElement).className).not.toContain('scale-x');
  });

  it('pins the sliding band to the left of the bar, where its keyframes start, whatever the page’s direction (inner#2466)', () => {
    render(<Progress value={null} />);
    const band = screen.getByRole('progressbar').firstElementChild!;
    // Laid out by the line, the band would start at the right edge and slide out of the bar. A class of its own or the
    // rule that draws it may say where it stands.
    const said = new Map<string, string>();
    if (band.matches('.absolute')) said.set('position', 'absolute');
    if (band.matches('.left-0')) said.set('left', '0');
    postcss.parse(readFileSync(resolve(import.meta.dirname, '../../../index.css'), 'utf8'))
      .walkRules('.progress-indeterminate', (rule) => rule.walkDecls(/^(position|left)$/, (one) => { said.set(one.prop, one.value); }));
    expect(Object.fromEntries(said)).toEqual({ position: 'absolute', left: '0' });
  });

  it('uses the muted track and a foreground fill, rounded and 4px high', () => {
    render(<Progress value={10} />);
    const bar = screen.getByRole('progressbar');
    expect(bar.className).toContain('bg-muted');
    expect(bar.className).toContain('h-1');
    expect(bar.className).toContain('rounded-full');
    expect((bar.firstElementChild as HTMLElement).className).toContain('bg-foreground');
  });

  it('takes a fill colour through indicatorClassName', () => {
    render(<Progress value={10} indicatorClassName='bg-primary' />);
    const fill = screen.getByRole('progressbar').firstElementChild as HTMLElement;
    expect(fill.className).toContain('bg-primary');
    expect(fill.className).not.toContain('bg-foreground');
  });

  it('lets className override a default through cn()', () => {
    render(<Progress value={10} className='h-2' />);
    const bar = screen.getByRole('progressbar');
    expect(bar.className).toContain('h-2');
    expect(bar.className).not.toContain('h-1');
  });

  it('forwards its ref to the root', () => {
    const ref = React.createRef<HTMLDivElement>();
    render(<Progress ref={ref} value={10} />);
    expect(ref.current).toBe(screen.getByRole('progressbar'));
  });
});
