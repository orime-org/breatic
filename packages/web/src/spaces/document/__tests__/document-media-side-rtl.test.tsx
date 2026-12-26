// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a picture in the body on a page laid out right to left. Never
 * aligned, it stands at the side its row starts at, the right, so its left
 * corners are the ones that widen it when they are pulled out; its toolbar's
 * alignment buttons say which side of the screen it goes to, and store that.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NodeSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { documentBodyFragment, t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { attachBodyScroller } from '@web/spaces/document/document-body-press';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { DocumentMediaViews } from '@web/spaces/document/DocumentMediaViews';
import { layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';

const undo: (() => void)[] = [];

afterEach(() => {
  cleanup();
  undo.splice(0).forEach((step) => {
    step();
  });
  vi.restoreAllMocks();
});

/** A picture open in the body, selected. */
interface Opened {
  readonly block: HTMLElement;
  /** Its stored props now. */
  readonly props: () => Record<string, unknown>;
}

/**
 * Opens a body holding a picture 200 wide in a row 600 wide, and selects it.
 * @param textAlignment - Its alignment.
 * @returns It.
 */
function open(textAlignment: string): Opened {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset['testid'] === 'doc-media-box' ? 200 : 0;
  });
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    return this.getAttribute('data-testid') === 'doc-media-row' ? 600 : 0;
  });
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const scroller = document.createElement('div');
  const root = document.createElement('div');
  scroller.append(root);
  document.body.append(scroller);
  act(() => {
    editor.mount(root);
  });
  render(
    <TooltipProvider delayDuration={0} disableHoverableContent>
      <DocumentMediaViews editor={editor} viewport={scroller} />
    </TooltipProvider>,
  );
  act(() => {
    editor.replaceBlocks(editor.document, [
      { type: 'image', props: { url: 'https://cdn.example/a.png', name: 'a.png', previewWidth: 200, textAlignment } },
    ] as never);
  });
  const view = editor.prosemirrorView!;
  undo.push(attachBodyScroller(view, scroller, editor), () => {
    editor.unmount();
    scroller.remove();
  });
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image') at = pos;
    return at < 0;
  });
  act(() => {
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
    view.focus();
  });
  const block = view.dom.querySelector<HTMLElement>('[data-content-type="image"]')!;
  return { block, props: () => (editor.document[0] as { props: Record<string, unknown> }).props };
}

/**
 * The knob drawn at the bottom corner on one side of the screen.
 * @param block - The picture's block.
 * @param side - The side.
 * @returns It.
 */
function bottomKnob(block: HTMLElement, side: 'left' | 'right'): HTMLElement {
  const startsLeft = block.closest('[dir]')?.getAttribute('dir') !== 'rtl';
  const drawnAt = [`-${side}-3`, (side === 'left') === startsLeft ? '-inset-s-3' : '-inset-e-3'];
  return [...block.querySelectorAll<HTMLElement>('[data-media-knob]')].find(
    (knob) => knob.classList.contains('-bottom-3') && drawnAt.some((name) => knob.classList.contains(name)),
  )!;
}

/** The toolbar's alignment buttons. */
const ALIGN_BUTTONS = /^doc-media-align-(left|center|right)$/;

/** The sides of the screen, from its left. */
const SIDES = ['Left', 'Center', 'Right'] as const;

/** A side a button names. */
type Side = (typeof SIDES)[number];

/**
 * The toolbar's alignment button that names a side of the screen, which it
 * says when pointed at.
 * @param block - The picture's block.
 * @param side - The side.
 * @returns It.
 * @throws {Error} When no button says it.
 */
async function alignButton(block: HTMLElement, side: Side): Promise<HTMLElement> {
  const user = userEvent.setup();
  const name = t(`spaces.document.commands.align${side}`);
  for (const button of within(block).getAllByTestId(ALIGN_BUTTONS)) {
    await user.hover(button);
    if ((await screen.findByRole('tooltip')).textContent === name) return button;
    await user.unhover(button);
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull();
    });
  }
  throw new Error(`no alignment button is called ${name}`);
}

/**
 * The side of the screen an alignment icon draws its lines at.
 * @param button - The button.
 * @returns It.
 */
function iconSide(button: HTMLElement): Side {
  const icon = button.querySelector('svg')!;
  if (icon.classList.contains('lucide-text-align-center')) return 'Center';
  const atLeft = icon.classList.contains('lucide-text-align-start');
  expect(atLeft || icon.classList.contains('lucide-text-align-end')).toBe(true);
  const turned = icon.classList.contains('rtl:-scale-x-100') && icon.closest('[dir]')?.getAttribute('dir') === 'rtl';
  return atLeft === turned ? 'Right' : 'Left';
}

describe.each([['right to left', true], ['left to right', false]] as const)('a picture on a page laid out %s', (_way, rtl) => {
  describe.each([['left', 1], ['screen-left', 1], ['center', 2], ['right', 1]] as const)('stored as `%s`', (stored, sides) => {
    it.each([
      ['left', -50, 50],
      ['left', 50, -50],
      ['right', 50, 50],
      ['right', -50, -50],
    ] as const)('follows its %s corner dragged by %i', (side, by, wider) => {
      if (rtl) layOutRightToLeft();
      const { block, props } = open(stored);
      const knob = bottomKnob(block, side);

      fireEvent.pointerDown(knob, { clientX: 400, pointerId: 1 });
      fireEvent.pointerUp(knob, { clientX: 400 + by, pointerId: 1 });

      // Only a centred picture moves both its sides.
      expect(props()['previewWidth']).toBe(200 + wider * sides);
    });
  });

  it('shows the cursor that runs through each corner', () => {
    if (rtl) layOutRightToLeft();
    const { block } = open('left');

    expect(bottomKnob(block, 'left').classList).toContain('cursor-nesw-resize');
    expect(bottomKnob(block, 'right').classList).toContain('cursor-nwse-resize');
  });

  it.each([
    ['left', 'justify-start', rtl ? 'Right' : 'Left'],
    ['screen-left', '[justify-content:left]', 'Left'],
    ['center', 'justify-center', 'Center'],
    ['right', '[justify-content:right]', 'Right'],
  ] as const)('stored as `%s`, stands in its row by `%s` and has the “%s” button pressed', async (stored, row, side) => {
    if (rtl) layOutRightToLeft();
    const { block } = open(stored);

    expect([...within(block).getByTestId('doc-media-row').classList].filter((name) => name.includes('justify'))).toEqual([row]);
    const pressed = within(block).getAllByTestId(ALIGN_BUTTONS).filter((button) => button.dataset['state'] === 'on');
    expect(pressed).toEqual([await alignButton(block, side)]);
  });

  it.each([
    ['Left', 'right', 'screen-left', '[justify-content:left]'],
    ['Center', 'left', 'center', 'justify-center'],
    ['Right', 'left', 'right', '[justify-content:right]'],
  ] as const)('goes to the side its “%s” button names, and draws there', async (name, before, stored, row) => {
    if (rtl) layOutRightToLeft();
    const { block, props } = open(before);
    const button = await alignButton(block, name);

    expect(iconSide(button)).toBe(name);
    fireEvent.click(button);

    expect(props()['textAlignment']).toBe(stored);
    expect(within(block).getByTestId('doc-media-row').classList).toContain(row);
    expect(button.dataset['state']).toBe('on');
  });

  it('has its buttons in the order of the sides on screen, the rule after the last of them', () => {
    if (rtl) layOutRightToLeft();
    const { block } = open('left');
    const buttons = within(block).getAllByTestId(ALIGN_BUTTONS);

    // A page laid out right to left draws the first of them at the right.
    expect(buttons.map(iconSide)).toEqual(rtl ? [...SIDES].reverse() : SIDES);
    expect(buttons.map((button) => button.classList.contains('after:w-px'))).toEqual([false, false, true]);
  });
});
