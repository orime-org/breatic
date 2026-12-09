// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2351 — once an opened file is read, the user chooses where it goes:
 * at the end, or over the whole body after a confirmation, or nowhere.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '@breatic/shared';

import { DocumentOpenDialog } from '@web/spaces/document/DocumentOpenDialog';

const NAME = 'Rain Night.docx';

/**
 * The dialog for a read file.
 * @param name - The file's name, or null when nothing is waiting.
 * @returns The callbacks behind its buttons.
 */
function show(name: string | null = NAME): { onCancel: ReturnType<typeof vi.fn>; onInsert: ReturnType<typeof vi.fn>; onReplace: ReturnType<typeof vi.fn> } {
  const onCancel = vi.fn();
  const onInsert = vi.fn();
  const onReplace = vi.fn();
  render(<DocumentOpenDialog fileName={name} onCancel={onCancel} onInsert={onInsert} onReplace={onReplace} />);
  return { onCancel, onInsert, onReplace };
}

describe('DocumentOpenDialog', () => {
  it('shows nothing while no file is waiting', () => {
    show(null);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names the file and offers cancel, overwrite and insert, in that order', () => {
    show();
    const dialog = screen.getByTestId('doc-open-choose');

    expect(within(dialog).getByRole('heading').textContent).toBe(t('spaces.document.open.chooseTitle', { file: NAME }));
    expect(within(dialog).getByRole('heading').textContent).toContain(NAME);
    const names = within(dialog).getAllByRole('button').map((button) => button.textContent).filter((text) => text !== '');
    expect(names).toEqual([t('common.cancel'), t('spaces.document.open.replace'), t('spaces.document.open.insert')]);
  });

  it('inserts at once on the insert button', async () => {
    const user = userEvent.setup();
    const { onInsert, onReplace } = show();

    await user.click(screen.getByTestId('doc-open-insert'));

    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('asks before overwriting, naming the file and saying everyone sees it and it can be undone', async () => {
    const user = userEvent.setup();
    const { onReplace } = show();

    await user.click(screen.getByTestId('doc-open-replace'));

    const confirm = await screen.findByTestId('doc-open-replace-dialog');
    expect(within(confirm).getByText(t('spaces.document.open.replaceTitle'))).toBeInTheDocument();
    expect(confirm.textContent).toContain(t('spaces.document.open.replaceBody', { file: NAME }));
    expect(onReplace).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('doc-open-replace-confirm'));
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when the overwrite is cancelled', async () => {
    const user = userEvent.setup();
    const { onCancel, onInsert, onReplace } = show();

    await user.click(screen.getByTestId('doc-open-replace'));
    await user.click(within(await screen.findByTestId('doc-open-replace-dialog')).getByRole('button', { name: t('common.cancel') }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onInsert).not.toHaveBeenCalled();
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('writes nothing when the choice is cancelled', async () => {
    const user = userEvent.setup();
    const { onCancel, onInsert, onReplace } = show();

    await user.click(within(screen.getByTestId('doc-open-choose')).getByRole('button', { name: t('common.cancel') }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onInsert).not.toHaveBeenCalled();
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('keeps a long name without spaces inside the dialog: cut short in the title, wrapped in the confirmation', async () => {
    const user = userEvent.setup();
    const long = 'Q4_campaign_script_final_v2_approved_by_client_revised.docx';
    show(long);

    expect(within(screen.getByTestId('doc-open-choose')).getByRole('heading')).toHaveClass('truncate');
    await user.click(screen.getByTestId('doc-open-replace'));
    const body = within(await screen.findByTestId('doc-open-replace-dialog')).getByText(t('spaces.document.open.replaceBody', { file: long }));
    expect(body).toHaveClass('wrap-anywhere');
  });
});
