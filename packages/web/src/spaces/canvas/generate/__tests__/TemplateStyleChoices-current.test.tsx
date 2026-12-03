// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A style list opened from a picked style's thumbnail (inner#2274) opens with
 * that style in view: once the list is capped to the room it has and can
 * scroll, its scroller is moved so the style sits in the middle, the list
 * scaled down by its opening animation or not.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';

import type { GenerationTemplate, TemplateStyleSet } from '@breatic/shared';

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { TemplateStyleChoices } from '@web/spaces/canvas/generate/TemplateMenu';
import { stubPrototype } from '@web/test-utils/stub-prototype';

const TEMPLATE = { id: 'fixture-styled', styles: 'film-styles' } as GenerationTemplate;

const SET: TemplateStyleSet = {
  id: 'film-styles',
  categories: ['painting', 'print'],
  styles: [{ id: 'oil', category: 'painting' }, { id: 'fresco', category: 'painting' }, { id: 'woodcut', category: 'print' }],
  parts: ['still'],
  thumbnails: true,
};

/**
 * A rect at a height on the page.
 * @param top - Its top.
 * @param height - Its height.
 * @returns The rect.
 */
function rect(top: number, height: number): DOMRect {
  return new DOMRect(0, top, 100, height);
}

let restore: Array<() => void> = [];
afterEach(() => {
  for (const undo of restore) undo();
  restore = [];
});

/** Whether the scroller's content runs past it yet; the menu caps its height only after it has measured its room. */
let capped = true;
const watching = new Set<(entries: unknown[]) => void>();

/** Tells every watcher of the scroller's size that it changed. */
function resized(): void {
  for (const callback of [...watching]) callback([]);
}

/**
 * Lays the list out: the scroller 400px tall at 100, the woodcut cell 100px tall at 900, as drawn at `scale`.
 * @param scale - How far the opening animation has scaled the list.
 * @returns The scroller's scroll calls.
 */
function layOut(scale: number): ReturnType<typeof vi.fn> {
  capped = true;
  watching.clear();
  vi.stubGlobal('ResizeObserver', class {
    readonly callback: (entries: unknown[]) => void;

    constructor(callback: (entries: unknown[]) => void) {
      this.callback = callback;
    }

    observe(target: Element): void {
      if (target.hasAttribute('data-radix-scroll-area-viewport')) watching.add(this.callback);
    }

    unobserve(): void {}

    disconnect(): void {
      watching.delete(this.callback);
    }
  });
  for (const [name, value] of [['scrollHeight', () => (capped ? 3000 : 400)], ['clientHeight', () => 400]] as const) {
    const saved = Object.getOwnPropertyDescriptor(Element.prototype, name);
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element): number {
        return this.hasAttribute('data-radix-scroll-area-viewport') ? value() : 0;
      },
    });
    restore.push(() => {
      if (saved === undefined) Reflect.deleteProperty(Element.prototype, name);
      else Object.defineProperty(Element.prototype, name, saved);
    });
  }
  const scrollTo = vi.fn();
  restore.push(
    stubPrototype(HTMLElement.prototype, {
      getBoundingClientRect(this: HTMLElement): DOMRect {
        if (this.hasAttribute('data-radix-scroll-area-viewport')) return rect(100, 400 * scale);
        if (this.dataset.testid === 'generate-template-style-woodcut') return rect(100 + 800 * scale, 100 * scale);
        return rect(0, 0);
      },
      scrollTo(this: HTMLElement, options?: ScrollToOptions | number): void {
        if (this.hasAttribute('data-radix-scroll-area-viewport')) scrollTo(options);
      },
    }),
  );
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement): number {
      return this.hasAttribute('data-radix-scroll-area-viewport') ? 400 : 0;
    },
  });
  restore.push(() => {
    if (height === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
    else Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
  });
  return scrollTo;
}

/**
 * The list as a thumbnail's menu holds it.
 * @param root0 - Props.
 * @param root0.current - The style in effect.
 * @returns The open menu.
 */
function Menu({ current }: { current?: string }): React.JSX.Element {
  const scroller = React.useRef<HTMLDivElement>(null);
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>open</DropdownMenuTrigger>
      <DropdownMenuContent viewportRef={scroller}>
        <TemplateStyleChoices template={TEMPLATE} set={SET} state='ready' onPick={() => {}} current={current} scroller={scroller} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe('TemplateStyleChoices with a style in effect', () => {
  it('opens with that style in the middle of the scroller', () => {
    const scrollTo = layOut(1);
    render(<Menu current='woodcut' />);
    expect(screen.getByTestId('generate-template-style-woodcut')).toBeInTheDocument();
    // 800px below the scroller's top, centred in 400px: 800 - (400 - 100) / 2.
    expect(scrollTo).toHaveBeenCalledWith({ top: 650 });
  });

  it('measures in the list\'s own pixels while its opening animation scales it', () => {
    const scrollTo = layOut(0.95);
    render(<Menu current='woodcut' />);
    expect(scrollTo).toHaveBeenCalledWith({ top: 650 });
  });

  it('waits until the list is capped and can scroll, then centres the style once', () => {
    const scrollTo = layOut(1);
    capped = false;
    render(<Menu current='woodcut' />);
    expect(scrollTo).not.toHaveBeenCalled();
    capped = true;
    resized();
    expect(scrollTo).toHaveBeenCalledWith({ top: 650 });
    resized();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('leaves the scroller at the top with no style in effect', () => {
    const scrollTo = layOut(1);
    render(<Menu />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
