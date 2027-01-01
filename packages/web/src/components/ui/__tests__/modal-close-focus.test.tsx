// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '@web/components/ui/dialog';

interface StackProps {
  /** What the panel's button is once the question was asked. */
  after?: 'there' | 'disabled' | 'gone';
  /** Which primitive asks. */
  ask?: 'dialog' | 'alert';
}

/**
 * A panel whose button asks a question in a second modal, both opened from state.
 * @param props - How the button ends up and which primitive asks.
 * @param props.after - What the button is once the question was asked.
 * @param props.ask - Which primitive asks.
 * @returns The two modals.
 */
function Stack({ after = 'there', ask = 'dialog' }: StackProps): React.JSX.Element {
  const [asked, setAsked] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const start = (): void => { setAsked(true); setOpen(true); };
  return (
    <>
      <Dialog open>
        <DialogContent data-testid='panel' aria-describedby={undefined}>
          <DialogTitle>Panel</DialogTitle>
          {asked && after === 'gone' ? null : <button type='button' disabled={asked && after === 'disabled'} onClick={start}>Ask</button>}
        </DialogContent>
      </Dialog>
      {ask === 'dialog' ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent data-testid='question' aria-describedby={undefined}>
            <DialogTitle>Question</DialogTitle>
            {/* A field that takes the focus as the question opens, as the New Project name does. */}
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input autoFocus aria-label='Answer' />
          </DialogContent>
        </Dialog>
      ) : (
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogContent data-testid='question' aria-describedby={undefined}>
            <AlertDialogTitle>Question</AlertDialogTitle>
            <AlertDialogCancel>Back</AlertDialogCancel>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** Press the panel's button, then leave the question with Escape. */
async function askAndLeave(): Promise<void> {
  const button = screen.getByRole('button', { name: 'Ask' });
  button.focus();
  fireEvent.click(button);
  fireEvent.keyDown(await screen.findByTestId('question'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('question')).toBeNull());
}

describe('focus after a modal that stood over another one', () => {
  it.each(['dialog', 'alert'] as const)('goes back to the control of the panel the %s was asked from', async (ask) => {
    render(<Stack ask={ask} />);
    await askAndLeave();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus());
  });

  it.each(['disabled', 'gone'] as const)('goes to the panel itself when that control is %s by then', async (after) => {
    render(<Stack after={after} />);
    await askAndLeave();
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveFocus());
  });

  it('goes to the panel when the question was asked from a menu row that is gone', async () => {
    const row = document.body.appendChild(document.createElement('button'));
    const both = (open: boolean): React.JSX.Element => (
      <>
        <Dialog open><DialogContent data-testid='panel' aria-describedby={undefined}><DialogTitle>Panel</DialogTitle></DialogContent></Dialog>
        <Dialog open={open}><DialogContent data-testid='question' aria-describedby={undefined}><DialogTitle>Question</DialogTitle></DialogContent></Dialog>
      </>
    );
    const view = render(both(false));
    row.focus();
    view.rerender(both(true));
    row.remove();
    view.rerender(both(false));
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveFocus());
  });

  it('stays on the page when the modal stood over the page alone', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const view = render(<Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>Alone</DialogTitle></DialogContent></Dialog>);
    view.rerender(<Dialog open={false}><DialogContent aria-describedby={undefined}><DialogTitle>Alone</DialogTitle></DialogContent></Dialog>);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.body).toHaveFocus();
    opener.remove();
  });
});
