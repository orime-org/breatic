import * as React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Input } from '@web/components/ui/input';

describe('Input', () => {
  it('renders an <input> element with the given type', () => {
    render(<Input type='email' data-testid='input' />);
    const el = screen.getByTestId('input');
    expect(el.tagName).toBe('INPUT');
    expect(el).toHaveAttribute('type', 'email');
  });

  it('applies project token classes (border-border default + focus swaps to active-border + no shadow + no ring)', () => {
    render(<Input data-testid='input' />);
    const el = screen.getByTestId('input');
    // Per 2026-05-25 (PR #135 final): Input mirrors the segmented-
    // control cards' active/inactive system in the same dialog —
    // default `border-border` (= unselected card), focus swaps to
    // `border-active-border` (= selected card). Border thickness stays
    // 1 px on focus (no ring layered on top — that visibly thickened
    // the input edge).
    expect(el.className).toContain('border-border');
    expect(el.className).toContain('focus:border-active-border');
    expect(el.className).toContain('bg-transparent');
    expect(el.className).not.toContain('shadow-sm');
    expect(el.className).not.toContain('focus-visible:ring-1');
  });

  it('exposes placeholder + disabled + readonly to a11y tree', () => {
    render(
      <Input placeholder='Enter email' disabled aria-label='Email' />,
    );
    const el = screen.getByLabelText('Email');
    expect(el).toHaveAttribute('placeholder', 'Enter email');
    expect(el).toBeDisabled();
  });

  it('merges custom className with default tokens (tailwind-merge)', () => {
    render(<Input data-testid='input' className='h-10' />);
    const el = screen.getByTestId('input');
    // h-9 default should be overridden by h-10 via tailwind-merge in cn().
    expect(el.className).toContain('h-10');
    expect(el.className).not.toContain('h-9');
  });

  it('forwards ref to the underlying <input>', () => {
    let captured: HTMLInputElement | null = null;
    render(
      <Input
        ref={(el) => {
          captured = el;
        }}
      />,
    );
    expect(captured).toBeInstanceOf(HTMLInputElement);
  });
});

describe('Input — the direction of what is typed in it (inner#2466)', () => {
  it.each([
    ['a name or a search', undefined, 'مشروع الفيلم', 'auto'],
    ['a name in a box that says it is text', 'text', 'مشروع الفيلم', 'auto'],
    ['an e-mail address', 'email', 'layla@example.com', 'ltr'],
    ['a web address', 'url', 'https://example.com', 'ltr'],
  ] as const)('%s', (_, type, value, dir) => {
    render(<Input type={type} defaultValue={value} data-testid='input' />);
    expect(screen.getByTestId('input')).toHaveAttribute('dir', dir);
  });

  // `:placeholder-shown` holds only with the attribute there, and it is what gives an empty box the page's direction.
  it.each([undefined, 'text', 'email', 'url'])('carries an empty placeholder when its caller gives none (type %s)', (type) => {
    render(<Input {...(type === undefined ? {} : { type })} data-testid='input' />);
    expect(screen.getByTestId('input').getAttribute('placeholder')).toBe('');
  });

  it('shows the placeholder its caller gives', () => {
    render(<Input placeholder='Search' data-testid='input' />);
    expect(screen.getByTestId('input')).toHaveAttribute('placeholder', 'Search');
  });

  it('takes the direction a caller gives, for a code typed in a text box', () => {
    render(<Input dir='ltr' defaultValue='ABCD-1234' data-testid='input' />);
    expect(screen.getByTestId('input')).toHaveAttribute('dir', 'ltr');
  });
});

// inner#2466: an Arabic, Persian or Thai keyboard types its own digits, which no number box could read.
describe('Input — digits typed in another script', () => {
  /**
   * A box whose owner keeps what it is handed.
   * @param props - The box's props.
   * @param props.onText - Told every value handed over.
   * @param props.start - What it opens with.
   * @returns The box.
   */
  function Held({ onText, start = '', ...props }: { onText: (text: string) => void; start?: string } & Omit<React.ComponentProps<'input'>, 'value' | 'onChange'>): React.JSX.Element {
    const [text, setText] = React.useState(start);
    return <Input {...props} data-testid='input' value={text} onChange={(event) => { onText(event.target.value); setText(event.target.value); }} />;
  }
  const box = (): HTMLInputElement => screen.getByTestId<HTMLInputElement>('input');

  it.each([
    ['decimal', 'Arabic-Indic', '١٢٫٥', '12.5'],
    ['decimal', 'Persian', '-۱٫۲۵', '-1.25'],
    ['numeric', 'Arabic-Indic', '١٢٥', '125'],
    ['numeric', 'Thai', '๔๘', '48'],
  ] as const)('a %s box hands over %s digits as European ones', async (inputMode, _script, typed, read) => {
    const onText = vi.fn();
    render(<Held inputMode={inputMode} onText={onText} />);
    await userEvent.type(box(), typed);
    expect(onText).toHaveBeenLastCalledWith(read);
    expect(box()).toHaveValue(read);
  });

  it('keeps the caret behind a digit typed in the middle', () => {
    const onText = vi.fn();
    render(<Held inputMode='decimal' start='1255' onText={onText} />);
    // What the browser leaves when ٣ is typed after the first digit.
    fireEvent.input(box(), { target: { value: '1٣255', selectionStart: 2, selectionEnd: 2 } });
    expect(onText).toHaveBeenCalledExactlyOnceWith('13255');
    expect(box()).toHaveValue('13255');
    expect([box().selectionStart, box().selectionEnd]).toEqual([2, 2]);
  });

  it('hands over anything else in a number box as typed', () => {
    const onText = vi.fn();
    render(<Held inputMode='decimal' onText={onText} />);
    for (const value of ['1,5', '-', '12.5', 'abc']) {
      fireEvent.input(box(), { target: { value } });
      expect(onText).toHaveBeenLastCalledWith(value);
    }
  });

  it.each([undefined, 'text', 'search'] as const)('leaves words alone in a box whose inputMode is %s', (inputMode) => {
    const onText = vi.fn();
    render(<Held {...(inputMode === undefined ? {} : { inputMode })} onText={onText} />);
    fireEvent.input(box(), { target: { value: 'مشهد ٣' } });
    expect(onText).toHaveBeenCalledExactlyOnceWith('مشهد ٣');
    expect(box()).toHaveValue('مشهد ٣');
  });
});
