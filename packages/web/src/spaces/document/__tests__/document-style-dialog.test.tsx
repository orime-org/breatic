// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The style settings dialog (inner#2142 design 9.3, 11, 13.6): a style a
 * collaborator deletes while the user edits it leaves, and the dialog says
 * so; each button waits only for its own request; a failed save is told once,
 * by the page; closing the dialog saves what is being typed; a style the user
 * writes opens with its description ready to type into.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { interrupt } from '@web/test-utils/interrupt';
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

describe('a style a collaborator deletes', () => {
  it('leaves while the user edits it, and the dialog says so until dismissed', () => {
    const { update } = show(settings(MINE, SOFT));
    fireEvent.change(within(row('st-2')).getByRole('textbox', { name: 'Description' }), { target: { value: 'half written' } });

    update(settings(SOFT));

    expect(screen.getAllByTestId('doc-style-row').map((el) => el.dataset['styleId'])).toEqual(['st-3']);
    expect(screen.getByTestId('doc-style-deleted-notice')).toHaveTextContent('This style was deleted');
    fireEvent.click(screen.getByTestId('doc-style-deleted-dismiss'));
    expect(screen.queryByTestId('doc-style-deleted-notice')).toBeNull();
  });

  it('leaves quietly when the user was not editing it', () => {
    const { update } = show(settings(MINE, SOFT));

    update(settings(SOFT));

    expect(screen.queryByTestId('doc-style-deleted-notice')).toBeNull();
  });

  it('is told about after the user\'s own delete of it failed', async () => {
    send.mockRejectedValueOnce(new Error('told already'));
    const { update } = show(settings(MINE, SOFT));
    await act(async () => {
      fireEvent.click(within(row('st-2')).getByRole('button', { name: 'Delete' }));
    });
    fireEvent.change(within(row('st-2')).getByRole('textbox', { name: 'Description' }), { target: { value: 'half written' } });

    update(settings(SOFT));

    expect(screen.getByTestId('doc-style-deleted-notice')).toBeInTheDocument();
  });
});

describe('the deleted notice', () => {
  it('shows for a style deleted while its change is still saving', async () => {
    send.mockImplementationOnce(() => new Promise(() => undefined));
    const { update } = show(settings(MINE, SOFT));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });
    await act(async () => {
      fireEvent.blur(name);
    });

    update(settings(SOFT));

    expect(screen.getByTestId('doc-style-deleted-notice')).toBeInTheDocument();
  });

  it('stays away for a style whose change was saved before it was deleted', async () => {
    const { update } = show(settings(MINE, SOFT));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });
    await act(async () => {
      fireEvent.blur(name);
    });

    update(settings(SOFT));

    expect(screen.queryByTestId('doc-style-deleted-notice')).toBeNull();
  });

  it('is gone when the dialog opens again', () => {
    const { update } = show(settings(MINE, SOFT));
    fireEvent.change(within(row('st-2')).getByRole('textbox', { name: 'Description' }), { target: { value: 'half written' } });
    update(settings(SOFT));
    expect(screen.getByTestId('doc-style-deleted-notice')).toBeInTheDocument();

    update(settings(SOFT), false);
    update(settings(SOFT), true);

    expect(screen.queryByTestId('doc-style-deleted-notice')).toBeNull();
  });
});

describe('a description of a style the user wrote', () => {
  it('is not saved half typed under a dialog that came up by itself', () => {
    show(settings(MINE));
    const text = within(row('st-2')).getByRole('textbox', { name: 'Description' });
    act(() => text.focus());
    fireEvent.change(text, { target: { value: 'half' } });
    const over = interrupt();
    // The open dialog traps the focus here; the blur is the one a dialog standing over it causes.
    fireEvent.blur(text);
    expect(send).not.toHaveBeenCalled();
    expect(text).toHaveValue('half');
    over();
  });

  it('is saved empty when the user empties it', async () => {
    show(settings(MINE));
    const text = within(row('st-2')).getByRole('textbox', { name: 'Description' });
    fireEvent.change(text, { target: { value: '' } });

    await act(async () => {
      fireEvent.blur(text);
    });

    expect(send).toHaveBeenCalledWith({ type: 'documentStyle:update', payload: { id: 'st-2', text: '' } });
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


describe('a style the user deletes while its name is still saving', () => {
  it('goes from the list without the deleted notice', async () => {
    send.mockImplementationOnce(() => new Promise(() => undefined));
    const { update } = show(settings(MINE, SOFT));
    const name = within(row('st-2')).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Mine 2' } });
    fireEvent.blur(name);
    await act(async () => {
      fireEvent.click(within(row('st-2')).getByRole('button', { name: 'Delete' }));
    });

    update(settings(SOFT));

    expect(screen.queryByTestId('doc-style-deleted-notice')).toBeNull();
    expect(screen.getAllByTestId('doc-style-row').map((el) => el.dataset['styleId'])).toEqual(['st-3']);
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
