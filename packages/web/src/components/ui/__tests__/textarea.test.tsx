import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { Textarea } from '@web/components/ui/textarea';

describe('Textarea', () => {
  it('renders a <textarea> element', () => {
    render(<Textarea data-testid='ta' />);
    const el = screen.getByTestId('ta');
    expect(el.tagName).toBe('TEXTAREA');
  });

  it('applies project token classes (border-border + bg-transparent)', () => {
    render(<Textarea data-testid='ta' />);
    const el = screen.getByTestId('ta');
    // Matches Input's visible hairline token; border-input was invisible in dark.
    expect(el.className).toContain('border-border');
    expect(el.className).not.toContain('border-input');
    expect(el.className).toContain('bg-transparent');
  });

  it('exposes placeholder + disabled + aria-label to a11y tree', () => {
    render(
      <Textarea
        placeholder='Write description'
        disabled
        aria-label='Description'
      />,
    );
    const el = screen.getByLabelText('Description');
    expect(el).toHaveAttribute('placeholder', 'Write description');
    expect(el).toBeDisabled();
  });

  it('merges custom className with default tokens (tailwind-merge)', () => {
    render(<Textarea data-testid='ta' className='min-h-[120px]' />);
    const el = screen.getByTestId('ta');
    // Custom min-h overrides default min-h-[60px] via tailwind-merge in cn().
    expect(el.className).toContain('min-h-[120px]');
    expect(el.className).not.toContain('min-h-[60px]');
  });

  it('forwards ref to the underlying <textarea>', () => {
    let captured: HTMLTextAreaElement | null = null;
    render(
      <Textarea
        ref={(el) => {
          captured = el;
        }}
      />,
    );
    expect(captured).toBeInstanceOf(HTMLTextAreaElement);
  });

  it('draws the error border when the field is invalid, like Input', () => {
    render(<Textarea data-testid='ta' aria-invalid />);
    expect(screen.getByTestId('ta').className).toContain('aria-invalid:border-status-error-foreground');
  });
});

describe('Textarea — the direction of what is typed in it (inner#2466)', () => {
  it('follows the words, line by line', () => {
    render(<Textarea defaultValue='مرحبا' data-testid='ta' />);
    expect(screen.getByTestId('ta')).toHaveAttribute('dir', 'auto');
  });

  it('carries an empty placeholder when its caller gives none, so an empty box takes the page\'s direction', () => {
    render(<Textarea data-testid='ta' />);
    expect(screen.getByTestId('ta').getAttribute('placeholder')).toBe('');
  });

  it('shows the placeholder its caller gives', () => {
    render(<Textarea placeholder='Describe it' data-testid='ta' />);
    expect(screen.getByTestId('ta')).toHaveAttribute('placeholder', 'Describe it');
  });

  it('takes the direction a caller gives, for source code', () => {
    render(<Textarea dir='ltr' defaultValue='x^2' data-testid='ta' />);
    expect(screen.getByTestId('ta')).toHaveAttribute('dir', 'ltr');
  });
});
