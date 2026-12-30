// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { act } from '@testing-library/react';
import { setLocale } from '@breatic/shared';
import { HelpMenu } from '@web/features/help/HelpMenu';
import { changelogUrl, OFFICIAL_HOME_URL, SUPPORT_EMAIL, TUTORIALS_URL } from '@web/lib/official-home';
import { expectNoA11yViolations } from '@web/test-utils/a11y';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

describe('HelpMenu', () => {
  it('points at the official user manual and the support mailbox', () => {
    expect(TUTORIALS_URL).toBe(new URL('tutorials/', OFFICIAL_HOME_URL).href);
    expect(SUPPORT_EMAIL).toBe('support@breatic.ai');
  });

  it('renders a Help trigger that opens the help entries', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    const trigger = screen.getByTestId('help-menu-trigger');
    expect(trigger).toHaveAccessibleName('Help');
    await user.click(trigger);
    expect(await screen.findByRole('menuitem', { name: /User manual/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Contact support/ })).toBeInTheDocument();
  });

  it('opens the user manual in a new tab', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    await user.click(screen.getByTestId('help-menu-trigger'));
    const manual = await screen.findByRole('menuitem', { name: /User manual/ });
    expect(manual).toHaveAttribute('href', TUTORIALS_URL);
    expect(manual).toHaveAttribute('target', '_blank');
    expect(manual.getAttribute('rel')).toContain('noopener');
  });

  it('opens the official changelog in a separate tab', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    await user.click(screen.getByTestId('help-menu-trigger'));
    const link = await screen.findByRole('menuitem', { name: 'Changelog' });
    expect(link).toHaveAttribute('href', `${OFFICIAL_HOME_URL}changelog/`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('keeps an open Help menu aligned with language changes', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    await user.click(screen.getByTestId('help-menu-trigger'));
    // English last, so every step changes the language.
    for (const [locale, catalog] of LOCALE_CATALOGS.toReversed()) {
      act(() => setLocale(locale));
      const label = String(readPath(catalog, 'chrome.help.changelog'));
      expect(screen.getByRole('menuitem', { name: label })).toHaveAttribute('href', changelogUrl(locale));
    }
  });

  it('writes to the support mailbox and shows its address', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    await user.click(screen.getByTestId('help-menu-trigger'));
    const contact = await screen.findByRole('menuitem', { name: /Contact support/ });
    expect(contact).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`);
    expect(contact).toHaveTextContent(SUPPORT_EMAIL);
    // A mail link in this document would run the project page's leave guard.
    expect(contact).toHaveAttribute('target', '_blank');
    expect(contact.getAttribute('rel')).toContain('noopener');
  });

  it('lists our accounts and the Feishu group under the help entries, each opening its page in a new tab', async () => {
    const user = userEvent.setup();
    render(<HelpMenu />);
    await user.click(screen.getByTestId('help-menu-trigger'));
    const rows = within(await screen.findByTestId('help-menu')).getAllByRole('menuitem').slice(3);
    expect(rows.map((row) => [row.textContent, row.getAttribute('href')])).toEqual([
      ['Discord', 'https://discord.gg/Yeu6A4aejN'],
      ['X', 'https://x.com/breatic_ai'],
      ['YouTube', 'https://www.youtube.com/@breatic_ai'],
      ['Instagram', 'https://www.instagram.com/breatic_ai'],
      ['GitHub', 'https://github.com/orime-org/breatic'],
      ['Feishu group', 'https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=3acs354a-1c69-4665-9b23-4c91a48301e7&qr_code=true'],
    ]);
    for (const row of rows) {
      expect(row).toHaveAttribute('target', '_blank');
      expect(row).toHaveAttribute('rel', 'noopener noreferrer');
    }
    // A line parts them from the three help entries.
    expect(screen.getByRole('separator').nextElementSibling).toBe(rows[0]);
  });

  it('has no a11y violations', async () => {
    const { container } = render(<HelpMenu />);
    await expectNoA11yViolations(container);
  });
});
