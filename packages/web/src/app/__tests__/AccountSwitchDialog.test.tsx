// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The dialog a page shows once it no longer runs as its own account
 * (inner#2399 design §5.3, acceptance items 1–3): it covers the page, cannot
 * be dismissed and offers one button.
 */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { AccountState } from '@web/data/session/account-switch';
import { setLocale, t } from '@breatic/shared';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';
import { expectPartsApart } from '@web/test-utils/__tests__/one-piece';

const account = vi.hoisted(() => ({ state: { kind: 'matching' } as AccountState }));
vi.mock('@web/data/session/account-switch', () => ({ useAccountState: () => account.state }));
const reloadForUpdate = vi.hoisted(() => vi.fn());
vi.mock('@web/stores/reload-for-update', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/stores/reload-for-update')>()),
  reloadForUpdate,
}));

import { AccountSwitchDialog } from '@web/app/AccountSwitchDialog';

let consoleError: MockInstance<typeof console.error>;
const reload = vi.fn();

beforeEach(() => {
  account.state = { kind: 'matching' };
  reloadForUpdate.mockReset();
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
  vi.unstubAllGlobals();
});

describe('the dialog of a page that left its account', () => {
  it('shows nothing while the page runs as its own account', () => {
    render(<AccountSwitchDialog />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('names the account now signed in, and refreshes into it', async () => {
    account.state = { kind: 'switched', email: 'b@example.test' };
    render(<AccountSwitchDialog />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Switched to another account');
    expect(dialog).toHaveTextContent('You signed in as b@example.test in another window. Refresh to continue with this account.');
    expect(screen.getAllByRole('button')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  it.each(['en', 'ar'])('sets the address of the account now signed in apart in its sentence in %s (inner#2466)', (locale) => {
    setLocale(locale);
    const email = '0501234567@gmail.com';
    account.state = { kind: 'switched', email };
    render(<AccountSwitchDialog />);
    expectPartsApart(screen.getByRole('alertdialog'), t('app.accountSwitch.switched.description', { email }), [email]);
  });

  it('says the account signed in again, and refreshes carrying the unsent Agent draft', async () => {
    account.state = { kind: 'reSignedIn' };
    render(<AccountSwitchDialog />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Signed in again');
    expect(dialog).toHaveTextContent('You signed in again in another window. Refresh to continue.');
    expect(screen.getAllByRole('button')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(reloadForUpdate).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('says the page is signed out, and sends it to sign in again', async () => {
    account.state = { kind: 'ended' };
    render(<AccountSwitchDialog />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Signed out');
    expect(dialog).toHaveTextContent('This window is no longer signed in. Sign in again.');
    expect(screen.getAllByRole('button')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(reloadForUpdate).not.toHaveBeenCalled();
  });

  it('can be pressed again after the browser\'s leave prompt kept the page', async () => {
    account.state = { kind: 'switched', email: 'b@example.test' };
    render(<AccountSwitchDialog />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(button);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('cannot be dismissed with Escape', async () => {
    account.state = { kind: 'ended' };
    render(<AccountSwitchDialog />);
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it.each(LOCALE_CATALOGS.filter(([tag]) => tag !== 'en'))('is translated into %s', async (locale, catalog) => {
    const { changeLocale } = await import('@web/i18n/locale-bootstrap');
    await changeLocale(locale);
    account.state = { kind: 'switched', email: 'b@example.test' };
    render(<AccountSwitchDialog />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).not.toHaveTextContent('Switched to another account');
    expect(dialog).toHaveTextContent('b@example.test');
    expect(dialog).toHaveTextContent(String(readPath(catalog, 'app.accountSwitch.switched.title')));
    expect(screen.getByRole('button', { name: String(readPath(catalog, 'app.accountSwitch.switched.action')) })).toBeInTheDocument();
    await changeLocale('en');
  });
});
