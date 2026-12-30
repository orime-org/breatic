// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { CreditDecimal } from '@breatic/shared';

import { OFFICIAL_HOME_URL } from '@web/lib/official-home';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  render as rtlRender,
  screen,
  within,
  type RenderOptions,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { INTERFACE_LOCALE_CODES, setLocale } from '@breatic/shared';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import { TopBar, toCreditsReadout } from '@web/pages/project/chrome/top-bar/TopBar';
import type { Member } from '@web/data/api/members';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { expectNoA11yViolations } from '@web/test-utils/a11y';

afterEach(() => setLocale('en'));

// Chrome buttons (Export / Invite / Notifications) wrap their PopoverTrigger
// in shadcn `Tooltip`, and BellMenu (PR-d follow-up `e73517c`) uses
// `useQuery` for pending access requests. App.tsx supplies both providers
// at runtime — tests have to add them explicitly.
function AllProviders({ children }: { children: React.ReactNode }) {
  // Fresh QueryClient per test so cache / mutation state stays isolated.
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

const render = (ui: React.ReactElement, options?: RenderOptions) =>
  rtlRender(ui, { wrapper: AllProviders, ...options });

// The bar forwards this roster to both member components. It is passed
// explicitly because there is no stub to fall back on: a component that
// invents people when nobody gives it any is what this file's pin removes.
const MEMBERS: ReadonlyArray<Member> = [
  { id: 'm-own', userId: 'u-own', name: 'Owner Person', email: 'own@e.com', role: 'owner' },
  { id: 'm-ed', userId: 'u-ed', name: 'Editor Person', email: 'ed@e.com', role: 'editor' },
];

function setup(overrides: Partial<Parameters<typeof TopBar>[0]> = {}) {
  const onRename = vi.fn();
  render(
    <MemoryRouter>
      <TopBar
        projectId='p1'
        projectName='Demo'
        // eslint-disable-next-line jsx-a11y/aria-role -- component prop, not a DOM ARIA role
        role='owner'
        actualRole={overrides.role ?? 'owner'}
        archived={false}
        canRename
        canLeave={false}
        canViewUsage={false}
        credits={{ status: 'ready', value: '42.000000' }}
        onRename={onRename}
        members={MEMBERS}
        studioSlug='lumen'
        {...overrides}
      />
    </MemoryRouter>,
  );
  return { onRename };
}

describe('TopBar', () => {
  it('keeps the icon group off the credits before it, whichever way the bar runs (inner#2466)', () => {
    setup();
    const group = screen.getByTestId('topbar-group-icon-only');
    expect(group.style.marginInlineStart).toBe('var(--space-3)');
    expect([group.style.marginLeft, group.style.marginRight]).toEqual(['', '']);
  });

  it('balances the rule along its bottom, as every 40px bar does', () => {
    setup();
    const bar = screen.getByTestId('top-bar');
    // The whole box, not just that one pixel: height and side padding are part of what this bar promises too.
    expect(bar.style.height).toBe('40px');
    expect(bar.style.paddingTop).toBe('1px');
    expect(bar.style.paddingInline).toBe('var(--space-6)');
    expect(bar.style.gap).toBe('var(--space-4)');
  });

  it('does not compile without members, which is the whole point of the change', () => {
    // The bar is the third carrier of the same trap: it declared the roster
    // optional and forwarded it to both member components, so making only
    // those two required would have moved the trap up a layer rather than
    // removed it. If `members` goes back to optional here, there is no error
    // for this directive to expect and typecheck fails on it.
    const onRename = vi.fn();
    const element = (
      // @ts-expect-error members is required
      <TopBar
        projectId='p1'
        projectName='Demo'
        // eslint-disable-next-line jsx-a11y/aria-role -- component prop, not a DOM ARIA role
        role='owner'
        actualRole='owner'
        archived={false}
        canRename
        canLeave={false}
        canViewUsage={false}
        credits={{ status: 'ready', value: '42.000000' }}
        onRename={onRename}
        studioSlug='lumen'
      />
    );
    expect(element).toBeTruthy();
  });

  it('renders the top-bar landmark', () => {
    setup();
    expect(screen.getByTestId('top-bar')).toBeInTheDocument();
  });

  it('has no a11y violations', async () => {
    setup();
    await expectNoA11yViolations(document.body);
  });

  it('shows the role tag with the frozen English label (Owner)', () => {
    setup();
    expect(screen.getByTestId('role-tag')).toHaveTextContent('Owner');
  });

  it('shows the credits chip with the credit count', () => {
    setup({ credits: { status: 'ready', value: '7.000000' } });
    expect(screen.getByTestId('credits-chip')).toHaveTextContent('7');
  });

  it('reads out a negative balance when the studio owes', () => {
    setup({ credits: { status: 'ready', value: '-320.000000' } });
    expect(screen.getByTestId('credits-chip')).toHaveTextContent('−320');
  });

  it('rounds a fractional balance the way the credits tab does', () => {
    // Model costs are not whole credits, so a balance with decimals is the
    // normal case. This is the same figure the Studio's credits tab shows,
    // and one place reading 10.368 while the other reads 10.37 makes a
    // person check which of the two is their money.
    setup({ credits: { status: 'ready', value: '10.368000' } });
    expect(screen.getByTestId('credits-chip')).toHaveTextContent('10.37');
  });

  it('shows a placeholder while the balance is still being fetched', () => {
    // Zero is a real balance here — the pre-check turns generation away on it.
    // Showing it before the answer arrives states something that is not known.
    setup({ credits: { status: 'pending' } });
    const chip = screen.getByTestId('credits-chip');
    expect(chip).not.toHaveTextContent('0');
    expect(
      within(chip).getByTestId('credits-chip-placeholder'),
    ).toBeInTheDocument();
  });

  it('says the balance is unknown when it could not be fetched', () => {
    // React Query stops after its retries, so this is where the chip stays
    // until the page is reopened.
    setup({ credits: { status: 'error' } });
    const chip = screen.getByTestId('credits-chip');
    expect(chip).not.toHaveTextContent('0');
    expect(chip).toHaveTextContent('—');
  });

  it('carries nothing to press — it is a readout', () => {
    // Everyone working in the project sees how much its pool has left.
    // Topping up is an account-level act and lives on the account page.
    setup({ credits: { status: 'ready', value: '7.000000' } });
    const chip = screen.getByTestId('credits-chip');
    expect(within(chip).queryByRole('button')).toBeNull();
    expect(chip.closest('button')).toBeNull();
  });

  it('opens the Project\'s usage for whoever may see it (inner#1045)', async () => {
    setup({ canViewUsage: true, credits: { status: 'ready', value: '7.000000' } });
    await userEvent.click(screen.getByTestId('credits-chip').closest('button')!);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Usage · Demo');
  });

  it('title double-click swaps to <input>; typing + Enter commits the new name', async () => {
    const user = userEvent.setup();
    const { onRename } = setup({ projectName: 'Old' });
    // Static mode: visible <span>
    const display = screen.getByTestId('title-display');
    expect(display).toBeInTheDocument();
    // PR #140: edit trigger is double-click, not single-click.
    await user.dblClick(display);
    // Edit mode: <input> autofocused + text selected
    const input = await screen.findByTestId('title-input');
    expect(input.tagName).toBe('INPUT');
    await user.clear(input);
    await user.type(input, 'New name{Enter}');
    expect(onRename).toHaveBeenCalledWith('New name');
    // Back to static mode after commit
    expect(screen.queryByTestId('title-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('title-display')).toBeInTheDocument();
  });

  it.each(INTERFACE_LOCALE_CODES)('links the brand to the official home page in %s', (locale) => {
    setLocale(locale);
    setup();
    const link = screen.getByTestId('top-bar-logo').closest('a');
    expect(link).toHaveAttribute('href', OFFICIAL_HOME_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each(['owner', 'editor', 'viewer'] as const)('puts the Help menu right before the bell in the icon-only group (%s)', (role) => {
    setup({ role, actualRole: role });
    const group = screen.getByTestId('topbar-group-icon-only');
    const help = within(group).getByTestId('help-menu-trigger');
    expect(help.nextElementSibling).toBe(within(group).getByTestId('bell-trigger'));
  });

  it('draws the logo at 24px, the size the Studio top bar uses', () => {
    setup();
    const logo = screen.getByTestId('top-bar-logo');
    expect(logo).toHaveAttribute('width', '24');
    expect(logo).toHaveAttribute('height', '24');
  });

  it('renders both topbar groups (text-icon + icon-only)', () => {
    setup();
    expect(screen.getByTestId('topbar-group-text-icon')).toBeInTheDocument();
    expect(screen.getByTestId('topbar-group-icon-only')).toBeInTheDocument();
  });

  describe('role-based affordance gating (B model — hide)', () => {
    it('owner sees the Invite button', () => {
      setup({ role: 'owner' });
      expect(
        screen.getByRole('button', { name: 'Invite' }),
      ).toBeInTheDocument();
    });

    it('editor does NOT see the Invite button', () => {
      setup({ role: 'editor' });
      expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    });

    it('viewer does NOT see the Invite button', () => {
      setup({ role: 'viewer' });
      expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    });

    it('a user who may rename can double-click the title into edit mode', async () => {
      const user = userEvent.setup();
      setup({ role: 'editor', canRename: true, projectName: 'Old' });
      await user.dblClick(screen.getByTestId('title-display'));
      expect(await screen.findByTestId('title-input')).toBeInTheDocument();
    });

    it('opening and leaving a long title without typing keeps the whole name', async () => {
      const user = userEvent.setup();
      const long = 'n'.repeat(200);
      const { onRename } = setup({ projectName: long });
      await user.dblClick(screen.getByTestId('title-display'));
      const input = await screen.findByTestId('title-input');
      expect((input as HTMLInputElement).value).toBe(long);
      await user.keyboard('{Enter}');
      expect(onRename).not.toHaveBeenCalled();
    });

    it('a user who may not rename stays on the plain title, an editor included', async () => {
      const user = userEvent.setup();
      setup({ role: 'editor', canRename: false, projectName: 'Old' });
      await user.dblClick(screen.getByTestId('title-display'));
      expect(screen.queryByTestId('title-input')).toBeNull();
    });

    it('owner sees the Manage collaborators button inside the members popover', async () => {
      const user = userEvent.setup();
      setup({ role: 'owner' });
      await user.click(screen.getByTestId('members-trigger'));
      expect(screen.getByTestId('members-manage-trigger')).toBeInTheDocument();
    });

    it('viewer does NOT see the Manage collaborators button', async () => {
      const user = userEvent.setup();
      setup({ role: 'viewer' });
      await user.click(screen.getByTestId('members-trigger'));
      expect(screen.queryByTestId('members-manage-trigger')).toBeNull();
    });
  });
});

describe('toCreditsReadout', () => {
  it('reads out what is left once running tasks\' holds are taken off (inner#1611)', () => {
    expect(toCreditsReadout({ data: { spendable: '120.000000' as CreditDecimal, held: '80.000000' as CreditDecimal, available: '40.000000' as CreditDecimal }, isError: false })).toEqual({
      status: 'ready',
      value: '40.000000',
    });
  });

  it('reads out the balance once an answer has arrived', () => {
    expect(toCreditsReadout({ data: { spendable: '-320.000000' as CreditDecimal, held: '0.000000' as CreditDecimal, available: '-320.000000' as CreditDecimal }, isError: false })).toEqual({
      status: 'ready',
      value: '-320.000000',
    });
  });

  it('reads out zero as a balance, because that is what it is', () => {
    expect(toCreditsReadout({ data: { spendable: '0.000000' as CreditDecimal, held: '0.000000' as CreditDecimal, available: '0.000000' as CreditDecimal }, isError: false })).toEqual({
      status: 'ready',
      value: '0.000000',
    });
  });

  it('has no figure while the first answer is still on its way', () => {
    expect(toCreditsReadout({ data: undefined, isError: false })).toEqual({
      status: 'pending',
    });
  });

  it('says it does not know once the query has given up', () => {
    expect(toCreditsReadout({ data: undefined, isError: true })).toEqual({
      status: 'error',
    });
  });

  it('keeps the last balance when a refetch fails', () => {
    // React Query holds the previous answer through a failed refetch, and one
    // refetch old beats replacing a real figure with "unknown".
    expect(toCreditsReadout({ data: { spendable: '4910.000000' as CreditDecimal, held: '0.000000' as CreditDecimal, available: '4910.000000' as CreditDecimal }, isError: true })).toEqual({
      status: 'ready',
      value: '4910.000000',
    });
  });
});

describe('TopBar on an archived project', () => {
  it('shows the real role on a tag that takes no clicks, and hides owner actions', () => {
    setup({ role: 'viewer', actualRole: 'owner', archived: true });
    const tag = screen.getByTestId('role-tag');
    expect(tag).toHaveTextContent('Owner');
    expect(tag.tagName).toBe('SPAN');
    expect(screen.queryByRole('button', { name: /invite/i })).toBeNull();
  });
});
