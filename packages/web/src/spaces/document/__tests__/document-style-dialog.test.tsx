// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The style settings dialog (inner#2142 design 9.3, 11, 13.6): a style a
 * collaborator deletes while the user edits it keeps the user's words and can
 * be added again; each button waits only for its own request; a failed save
 * is told once, by the page; closing the dialog saves what is being typed;
 * a style the user writes opens with its description ready to type into.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { toast } from '@web/lib/toast';
import { DocumentStyleDialog } from '@web/spaces/document/DocumentStyleDialog';
import type { DocumentStyles, ShownStyle } from '@web/spaces/document/use-document-styles';

const MINE: ShownStyle = { stored: { id: 'st-2', presetId: null, name: 'Mine', text: 'ink' }, name: 'Mine', text: 'ink' };
const SOFT: ShownStyle = { stored: { id: 'st-3', presetId: null, name: 'Soft', text: 'pastel' }, name: 'Soft', text: 'pastel' };

let send: ReturnType<typeof vi.fn>;

beforeEach(() => {
  send = vi.fn(async () => undefined);
});

/**
 * The Project's styles.
 * @param styles - Its styles, the first the default.
 * @returns The styles as the dialog takes them.
 */
function settings(...styles: ShownStyle[]): DocumentStyles {
  return { styles, defaultId: styles[0]?.stored.id ?? null, words: 'ready', send: send as never };
}

/**
 * The dialog, open.
 * @param styles - The Project's styles.
 * @returns A way to show it again with other styles or closed.
 */
function show(styles: DocumentStyles): { update: (next: DocumentStyles, open?: boolean) => void } {
  const onOpenChange = vi.fn();
  const view = render(<DocumentStyleDialog open onOpenChange={onOpenChange} styles={styles} readOnly={false} />);
  return {
    update: (next, open = true) => view.rerender(<DocumentStyleDialog open={open} onOpenChange={onOpenChange} styles={next} readOnly={false} />),
  };
}

/**
 * A style's row.
 * @param id - The style's id.
 * @returns The row.
 */
function row(id: string): HTMLElement {
  return screen.getAllByTestId('doc-style-row').find((el) => el.dataset['styleId'] === id)!;
}

describe('a style deleted while the user edits it', () => {
  it('keeps the row and the words typed into it, and offers to add it again', () => {
    const { update } = show(settings(MINE));
    const text = within(row('st-2')).getByRole('textbox', { name: 'Description' });
    fireEvent.change(text, { target: { value: 'half written' } });

    update(settings());

    expect(within(row('st-2')).getByText('This style was deleted')).toBeInTheDocument();
    expect(within(row('st-2')).getByRole('textbox', { name: 'Description' })).toHaveValue('half written');
  });

  it('adds a style the user wrote again under its old name when the name box was emptied', () => {
    const { update } = show(settings(MINE));
    fireEvent.change(within(row('st-2')).getByRole('textbox', { name: 'Name' }), { target: { value: '' } });
    update(settings());

    fireEvent.click(within(row('st-2')).getByRole('button', { name: 'Add again' }));

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:add', payload: expect.objectContaining({ presetId: null, name: 'Mine' }) });
  });
});

describe('the buttons', () => {
  it('each wait only for their own request', async () => {
    send.mockImplementationOnce(() => new Promise(() => undefined));
    show(settings(MINE, SOFT));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });
    fireEvent.blur(name);

    await act(async () => {
      fireEvent.click(within(row('st-3')).getByRole('button', { name: 'Make default' }));
    });

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:makeDefault', payload: { id: 'st-3' } });
  });
});

describe('a failed save', () => {
  it('is told by the page alone', async () => {
    const error = vi.spyOn(toast, 'error');
    send.mockRejectedValueOnce(new Error('told already'));
    show(settings(MINE));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });

    await act(async () => {
      fireEvent.blur(name);
    });

    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('closing the dialog', () => {
  it('saves what is being typed', async () => {
    const { update } = show(settings(MINE));
    fireEvent.change(within(row('st-2')).getByRole('textbox', { name: 'Name' }), { target: { value: 'Typed' } });

    await act(async () => {
      update(settings(MINE), false);
    });

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:update', payload: { id: 'st-2', name: 'Typed' } });
  });
});

describe('writing a style of one\'s own', () => {
  it('puts the caret in the new style\'s description', async () => {
    const { update } = show(settings(MINE));
    fireEvent.click(screen.getByTestId('doc-style-add'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('picker-custom'));
    });
    const { id, name, text } = (send.mock.calls[0]![0] as { payload: { id: string; name: string; text: string } }).payload;

    update(settings(MINE, { stored: { id, presetId: null, name, text }, name, text }));

    expect(document.activeElement).toBe(within(row(id)).getByRole('textbox', { name: 'Description' }));
  });
});

const FILM: ShownStyle = { stored: { id: 'st-1', presetId: 'impasto-oil', name: null, text: null }, name: 'Palette-knife impasto oil', text: 'thick paint' };

describe('a style the user deletes while its name is still saving', () => {
  it('goes from the list, not as deleted by someone else', async () => {
    send.mockImplementationOnce(() => new Promise(() => undefined));
    const { update } = show(settings(MINE, SOFT));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });
    fireEvent.blur(name);
    await act(async () => {
      fireEvent.click(within(row('st-2')).getByRole('button', { name: 'Delete' }));
    });

    update(settings(SOFT));

    expect(screen.queryByText('This style was deleted')).toBeNull();
    expect(screen.getAllByTestId('doc-style-row').map((el) => el.dataset['styleId'])).toEqual(['st-3']);
  });
});

describe('adding a deleted film style again', () => {
  it('keeps the words the user did not touch following the interface language', () => {
    const { update } = show(settings(FILM));
    fireEvent.change(within(row('st-1')).getByRole('textbox', { name: 'Name' }), { target: { value: 'My oil' } });
    update(settings());

    fireEvent.click(within(row('st-1')).getByRole('button', { name: 'Add again' }));

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:add', payload: expect.objectContaining({ presetId: 'impasto-oil', name: 'My oil', text: null }) });
  });

  it('sends the film style\'s own words for a description the user emptied', () => {
    const { update } = show(settings(FILM));
    fireEvent.change(within(row('st-1')).getByRole('textbox', { name: 'Description' }), { target: { value: '' } });
    update(settings());

    fireEvent.click(within(row('st-1')).getByRole('button', { name: 'Add again' }));

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:add', payload: expect.objectContaining({ presetId: 'impasto-oil', name: null, text: null }) });
  });
});

describe('the film style list', () => {
  it('shows each card it adds waiting until its answer', async () => {
    send.mockImplementation(() => new Promise(() => undefined));
    show(settings(MINE));
    fireEvent.click(screen.getByTestId('doc-style-add'));
    const [a, b] = screen.getAllByTestId(/^picker-style-/);

    await act(async () => {
      fireEvent.click(a!);
    });
    await act(async () => {
      fireEvent.click(b!);
    });

    expect(a).toHaveAttribute('aria-busy', 'true');
    expect(b).toHaveAttribute('aria-busy', 'true');
  });
});
