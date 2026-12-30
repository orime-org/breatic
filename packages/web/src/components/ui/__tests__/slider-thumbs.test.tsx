import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';

import { Slider } from '@web/components/ui/slider';

// inner#888 §7.4: a cut's range is one slider with a handle at each end.
describe('Slider thumbs', () => {
  it('draws one thumb for one value', () => {
    render(<Slider value={[3]} min={0} max={10} aria-label='x' />);
    expect(screen.getAllByRole('slider')).toHaveLength(1);
  });

  // A value that runs both ways fills from its neutral point, so an untouched one shows no fill.
  it('fills from the origin to the thumb when given one', () => {
    const { container, rerender } = render(<Slider value={[20]} min={-100} max={100} origin={0} aria-label='x' />);
    const fill = (): HTMLElement => container.querySelector<HTMLElement>('[data-slot="slider-origin-fill"]')!;
    expect(fill().style.left).toBe('50%');
    expect(fill().style.width).toBe('10%');
    rerender(<Slider value={[-40]} min={-100} max={100} origin={0} aria-label='x' />);
    expect(fill().style.left).toBe('30%');
    expect(fill().style.width).toBe('20%');
    rerender(<Slider value={[0]} min={-100} max={100} origin={0} aria-label='x' />);
    expect(fill().style.width).toBe('0%');
  });

  // As the other controls look when they cannot be used (inner#1697 visual adversary item 8).
  it('is dimmed and refuses the pointer when disabled', () => {
    render(<Slider value={[3]} min={0} max={10} disabled aria-label='x' data-testid='root' />);
    expect(screen.getByTestId('root')).toHaveAttribute('data-disabled');
    expect(screen.getByTestId('root')).toHaveClass('data-[disabled]:cursor-not-allowed', 'data-[disabled]:opacity-50');
  });

  // A clip too large to enlarge leaves the factor one value, and 0 / 0 is no place for a thumb (inner#2496).
  it('is dimmed at its one value when the range holds no other', () => {
    render(<Slider value={[1.5]} min={1.5} max={1.5} step={0.1} aria-label='x' data-testid='root' />);
    expect(screen.getByTestId('root')).toHaveAttribute('data-disabled');
    expect(screen.getByTestId('root').outerHTML).not.toContain('NaN');
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', '1.5');
  });

  it('draws a thumb per value for a range', () => {
    render(<Slider value={[2, 6]} min={0} max={10} aria-label='x' />);
    expect(screen.getAllByRole('slider')).toHaveLength(2);
  });
});
