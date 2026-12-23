import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';

import { ownDirection } from '@web/test-utils/own-direction';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@web/components/ui/select';

// jsdom lacks ResizeObserver + hasPointerCapture used by Radix Select.
// Provide minimal stubs to keep tests focused on contract.
beforeEach(() => {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.hasPointerCapture ||= () => false;
  Element.prototype.releasePointerCapture ||= () => {};
  Element.prototype.scrollIntoView ||= () => {};
});

function setup(open: boolean) {
  return render(
    <Select open={open} defaultValue='a'>
      <SelectTrigger data-testid='trigger'>
        <SelectValue placeholder='Pick' />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value='a'>Option A</SelectItem>
        <SelectItem value='b'>Option B</SelectItem>
      </SelectContent>
    </Select>,
  );
}

describe('Select', () => {
  it('renders the trigger as a button', () => {
    setup(false);
    const trigger = screen.getByTestId('trigger');
    expect(trigger.tagName).toBe('BUTTON');
  });

  it('trigger carries border-border + bg-transparent tokens', () => {
    setup(false);
    const trigger = screen.getByTestId('trigger');
    // Form controls share Input's visible hairline token (border-border); the
    // opaque --color-input grey is the Switch fill, not a border (see migration).
    expect(trigger.className).toContain('border-border');
    expect(trigger.className).not.toContain('border-input');
    expect(trigger.className).toContain('bg-transparent');
  });

  it('shows the currently selected value (defaultValue=a)', () => {
    setup(false);
    expect(screen.getByText('Option A')).toBeInTheDocument();
  });

  // inner#2466: the closed trigger cuts its value at the end of the value's own words. Radix writes a `dir` on parts
  // around it, so the element holding the words is read itself.
  it('reads the shown value in the direction of its own words', () => {
    render(
      <Select defaultValue='a'>
        <SelectTrigger data-testid='trigger'><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value='a'>مشهد الميناء</SelectItem></SelectContent>
      </Select>,
    );
    const value = within(screen.getByTestId('trigger')).getByText('مشهد الميناء');
    expect(value.parentElement).toBe(screen.getByTestId('trigger'));
    expect(value).toHaveAttribute('dir', 'auto');
  });

  it('lets a caller give the shown value another direction (inner#2466)', () => {
    render(
      <Select defaultValue='a'>
        <SelectTrigger data-testid='trigger'><SelectValue dir='ltr' /></SelectTrigger>
        <SelectContent><SelectItem value='a'>1920 x 1080</SelectItem></SelectContent>
      </Select>,
    );
    expect(within(screen.getByTestId('trigger')).getByText('1920 x 1080')).toHaveAttribute('dir', 'ltr');
  });

  it('reads an option in the direction of its own words (inner#2466)', () => {
    render(
      <Select open>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value='a'>مشهد الميناء</SelectItem></SelectContent>
      </Select>,
    );
    expect(ownDirection(screen.getByRole('option'), 'مشهد الميناء')).toEqual({ dir: 'auto', from: 'مشهد الميناء' });
  });

  it('renders all options when open=true', () => {
    setup(true);
    expect(
      screen.getAllByText('Option A').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText('Option B').length,
    ).toBeGreaterThan(0);
  });

  it('trigger merges custom className (tailwind-merge)', () => {
    render(
      <Select>
        <SelectTrigger data-testid='trigger' className='w-48'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='x'>X</SelectItem>
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByTestId('trigger');
    // tailwind-merge: w-48 overrides default w-full.
    expect(trigger.className).toContain('w-48');
    expect(trigger.className).not.toContain('w-full');
  });

  it('draws the error border when the field is invalid, like Input', () => {
    setup(false);
    expect(screen.getByTestId('trigger').className).toContain('aria-invalid:border-status-error-foreground');
  });
});
