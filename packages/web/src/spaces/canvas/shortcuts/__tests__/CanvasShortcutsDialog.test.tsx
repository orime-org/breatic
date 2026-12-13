// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CanvasShortcutsDialog } from '@web/spaces/canvas/shortcuts/CanvasShortcutsDialog';
import { CANVAS_SHORTCUT_GROUPS } from '@web/spaces/canvas/shortcuts/canvas-shortcuts';
import { readUserPreferences } from '@web/lib/user-preferences-storage';
import { useCanvasStore } from '@web/stores/canvas';

/**
 * Override `navigator.platform` so the mac and windows key labels can both be checked.
 * @param value - The platform string to report.
 */
function setPlatform(value: string): void {
  Object.defineProperty(window.navigator, 'platform', { value, configurable: true });
}

afterEach(() => setPlatform(''));

/**
 * Render the dialog open.
 * @param readOnly - Whether the user cannot edit the canvas.
 * @param mayComment - Whether the user may place sticky notes; a Viewer may not.
 * @returns The render result.
 */
function renderOpen(readOnly = false, mayComment = !readOnly): ReturnType<typeof render> {
  return render(
    <CanvasShortcutsDialog open onOpenChange={() => {}} readOnly={readOnly} mayComment={mayComment} />,
  );
}

/**
 * The rows the open dialog shows, in order.
 * @returns Their test ids.
 */
function rowIds(): Array<string | null> {
  return [...document.querySelectorAll('[data-testid^="shortcut-row-"]')].map((el) => el.getAttribute('data-testid'));
}

describe('CanvasShortcutsDialog', () => {
  it('shows a titled dialog with every row for an editor', () => {
    renderOpen();
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const row of CANVAS_SHORTCUT_GROUPS.flatMap((g) => g.rows)) {
      expect(within(dialog).getByTestId(`shortcut-row-${row.id}`)).toBeInTheDocument();
    }
  });

  it('shows a Viewer only the rows that work for them', () => {
    renderOpen(true, false);
    expect(rowIds()).toEqual([
      'shortcut-row-marquee',
      'shortcut-row-toggleSelect',
      'shortcut-row-pan',
      'shortcut-row-zoom',
      'shortcut-row-closePanel',
    ]);
  });

  // inner#2291 R3-2: a Commenter places notes on a canvas that is otherwise read-only.
  it('shows a Commenter how to cancel placing a note, and no edit-only row', () => {
    renderOpen(true, true);
    expect(rowIds()).toEqual([
      'shortcut-row-marquee',
      'shortcut-row-toggleSelect',
      'shortcut-row-pan',
      'shortcut-row-zoom',
      'shortcut-row-closePanel',
      'shortcut-row-cancelNote',
    ]);
  });

  it('writes the keys with the macOS glyphs on a Mac', () => {
    setPlatform('MacIntel');
    renderOpen();
    expect(screen.getByTestId('shortcut-keys-undo')).toHaveTextContent('⌘Z');
    expect(screen.getByTestId('shortcut-keys-redo')).toHaveTextContent('⌘⇧Z / ⌘Y');
    expect(screen.getByTestId('shortcut-keys-delete')).toHaveTextContent('⌫');
    expect(screen.getByTestId('shortcut-keys-toggleSelect')).toHaveTextContent('⌘ Click');
  });

  it('writes the keys with Ctrl and Shift on Windows', () => {
    setPlatform('Win32');
    renderOpen();
    expect(screen.getByTestId('shortcut-keys-undo')).toHaveTextContent('Ctrl+Z');
    expect(screen.getByTestId('shortcut-keys-redo')).toHaveTextContent('Ctrl+Shift+Z / Ctrl+Y');
    expect(screen.getByTestId('shortcut-keys-delete')).toHaveTextContent('Del');
    expect(screen.getByTestId('shortcut-keys-toggleSelect')).toHaveTextContent('Ctrl+Click');
  });

  describe('on-select switches (inner#2253)', () => {
    beforeEach(() => {
      window.localStorage.clear();
      useCanvasStore.setState(useCanvasStore.getInitialState());
      useCanvasStore.getState().restoreViewPreferences('user-alice');
    });

    it('shows both switches on one row, on by default', () => {
      renderOpen();
      const row = screen.getByTestId('canvas-on-select-switches');
      expect(row).toHaveTextContent('When a node is selected');
      expect(within(row).getByRole('switch', { name: 'Show the generation panel below it' })).toBeChecked();
      expect(within(row).getByRole('switch', { name: 'Show its tools above it' })).toBeChecked();
    });

    // The approved demo draws this label in the muted caption colour; the
    // disabled grey of the group headings reads as a row that is off.
    it('draws the row label in the muted caption colour', () => {
      renderOpen();
      const label = within(screen.getByTestId('canvas-on-select-switches')).getByText('When a node is selected');
      expect(label).toHaveClass('text-muted-foreground');
      expect(label).not.toHaveClass('text-foreground-disabled');
    });

    it('turns each switch off for this account', async () => {
      renderOpen();
      await userEvent.click(screen.getByRole('switch', { name: 'Show the generation panel below it' }));
      expect(useCanvasStore.getState().generatePanelOnSelect).toBe(false);
      expect(screen.getByRole('switch', { name: 'Show the generation panel below it' })).not.toBeChecked();
      await userEvent.click(screen.getByRole('switch', { name: 'Show its tools above it' }));
      expect(useCanvasStore.getState().toolsOnSelect).toBe(false);
      expect(readUserPreferences('user-alice')).toMatchObject({ generatePanelOnSelect: false, toolsOnSelect: false });
    });

    it('hides the switches from a read-only member', () => {
      renderOpen(true);
      expect(screen.queryByTestId('canvas-on-select-switches')).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
    });
  });
});
