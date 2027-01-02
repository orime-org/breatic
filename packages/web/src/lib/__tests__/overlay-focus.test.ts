// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type * as React from 'react';

import { suppressTooltipFocusOpen, useReturnFocus } from '@web/lib/overlay-focus';

describe('suppressTooltipFocusOpen', () => {
  it('stops focus propagation so Radix Tooltip never opens from focus', () => {
    // The handler runs in the capture phase on the trigger button; stopping
    // propagation keeps the focus event from reaching Radix Tooltip's own
    // focus handler, so the tooltip only ever opens on hover — never when an
    // overlay close returns focus to the trigger.
    const event = {
      stopPropagation: vi.fn(),
    } as unknown as React.FocusEvent;
    suppressTooltipFocusOpen(event);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });
});

describe('useReturnFocus', () => {
  /**
   * Open the hook from a focused opener, then close it with focus left where the caller puts it.
   * @param moveFocus - Where focus is when the overlay's close asks for it back.
   * @returns The opener and the element focused elsewhere.
   */
  function closeWith(moveFocus: (elsewhere: HTMLElement) => void): { opener: HTMLElement; elsewhere: HTMLElement } {
    const opener = document.body.appendChild(document.createElement('button'));
    const elsewhere = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { result } = renderHook(() => useReturnFocus(true));
    moveFocus(elsewhere);
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    return { opener, elsewhere };
  }

  it('gives focus back to the opener when it went down with the overlay', () => {
    const { opener } = closeWith(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement).toBe(opener);
  });

  it('leaves the close focus to the dialog under it when there is nothing to give focus back to', () => {
    // A button in a popover, gone with it before the prompt it led to closes.
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { result } = renderHook(() => useReturnFocus(true));
    opener.remove();
    const closing = new Event('focusScope.autoFocusOnUnmount', { cancelable: true });
    result.current(closing);
    expect(closing.defaultPrevented).toBe(false);
  });

  it('remembers the opener while one overlay hands over to the next, and gives focus back after the last', () => {
    const opener = document.body.appendChild(document.createElement('input'));
    const inNext = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { result, rerender } = renderHook(({ open }) => useReturnFocus(open), { initialProps: { open: true } });
    inNext.focus();
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    rerender({ open: true });
    expect(document.activeElement).toBe(inNext);
    rerender({ open: false });
    inNext.blur();
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(opener);
  });

  it('gives focus back when the last overlay is closed before the first has finished closing', () => {
    const opener = document.body.appendChild(document.createElement('input'));
    const inNext = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { result, rerender } = renderHook(({ open }) => useReturnFocus(open), { initialProps: { open: true } });
    inNext.focus();
    rerender({ open: false });
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(inNext);
    inNext.blur();
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(opener);
  });

  it('remembers a new opener after focus was left elsewhere', () => {
    const first = document.body.appendChild(document.createElement('button'));
    const second = document.body.appendChild(document.createElement('button'));
    first.focus();
    const { result, rerender } = renderHook(({ open }) => useReturnFocus(open), { initialProps: { open: true } });
    second.focus();
    rerender({ open: false });
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    rerender({ open: true });
    second.blur();
    rerender({ open: false });
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(second);
  });

  it.each([
    ['its text box', '<button></button><input type="file"><input id="back">'],
    ['the overlay itself when it has none', '<button></button>'],
  ])('goes to %s when the opener inside another overlay is gone', (_where, content) => {
    const under = document.body.appendChild(document.createElement('div'));
    under.setAttribute('role', 'dialog');
    under.tabIndex = -1;
    under.innerHTML = '<button id="opener"></button>';
    under.querySelector('button')?.focus();
    const { result } = renderHook(() => useReturnFocus(true));
    under.innerHTML = content;
    expect(document.activeElement).toBe(document.body);
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(under.querySelector('#back') ?? under);
  });

  it.each([
    ['its text box', '<button></button><input type="checkbox"><input readonly><input id="back">'],
    ['its email box', '<button></button><input type="email" id="back">'],
    ['the overlay itself when it has none', '<button></button>'],
  ])('goes to %s when focus was on another overlay itself, as Safari leaves it after a press on a button', (_where, content) => {
    const under = document.body.appendChild(document.createElement('div'));
    under.setAttribute('role', 'dialog');
    under.tabIndex = -1;
    under.focus();
    const { result } = renderHook(() => useReturnFocus(true));
    under.innerHTML = content;
    under.blur();
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(under.querySelector('#back') ?? under);
  });

  it('goes back to another overlay itself when the box in it was there already, so its keys go on working', () => {
    const under = document.body.appendChild(document.createElement('div'));
    under.setAttribute('role', 'dialog');
    under.tabIndex = -1;
    under.innerHTML = '<input>';
    under.focus();
    const { result } = renderHook(() => useReturnFocus(true));
    under.blur();
    result.current(new Event('focusScope.autoFocusOnUnmount', { cancelable: true }));
    expect(document.activeElement).toBe(under);
  });

  it('leaves focus where another overlay moved it', () => {
    const { elsewhere } = closeWith((target) => target.focus());
    expect(document.activeElement).toBe(elsewhere);
  });
});
