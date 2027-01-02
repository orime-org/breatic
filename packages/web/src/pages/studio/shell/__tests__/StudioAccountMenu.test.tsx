// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { CreditDecimal } from '@breatic/shared';

import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// These cases cover the program's entry points as they behave once shown again (inner#2155).
// inner#2399: the other pages of the site hear this page's own sign-in and sign-out.
const accountChannel = vi.hoisted(() => ({ announceSignedIn: vi.fn(), announceSignedOut: vi.fn() }));
vi.mock('@web/data/session/account-channel', () => accountChannel);
vi.mock('@web/features/referral/referral-ui', () => ({ REFERRAL_UI_SHOWN: true }));
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { CreditOverview } from '@breatic/shared';

import { authApi } from '@web/data/api/auth';
import type { AccountReferral } from '@web/data/api/referral';
import type { ByokView } from '@web/data/api/byok';
import { ApiException } from '@web/data/api/types';
import TierLimitHost from '@web/features/membership/TierLimitHost';
import { StudioAccountMenu } from '@web/pages/studio/shell/StudioAccountMenu';
import { useMembershipPanel } from '@web/stores/membership-panel';
import { useCurrentUserStore } from '@web/stores/current-user';
import { expectCutAtItsEnd } from '@web/test-utils/__tests__/own-direction-layout';

const meMock = vi.fn();
// Only the two calls are replaced. `deriveDisplayName` stays real because the
// store's projection runs it on whatever `me` answers, and a double that left
// it out would make every refresh throw where the store swallows it.
vi.mock('@web/data/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/auth')>()),
  authApi: { logout: vi.fn(), me: () => meMock() },
}));

const membershipMock = vi.fn();
vi.mock('@web/data/api/account', () => ({
  accountApi: { membership: () => membershipMock() },
}));

const confirmMock = vi.fn();
vi.mock('@web/data/api/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/subscription')>()),
  confirmMembershipCheckout: (sessionId: string) => confirmMock(sessionId),
}));

// Hoisted, because `vi.mock` runs before the module body and a factory that
// closed over an ordinary const would read it before it exists.
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
vi.mock('@web/lib/toast', () => ({ toast: toastMock }));

const overviewMock = vi.fn();
vi.mock('@web/data/api/credits', () => ({
  fetchCreditOverview: () => overviewMock(),
}));

const byokViewMock = vi.fn();
vi.mock('@web/data/api/byok', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/byok')>()),
  byokApi: { ...(await importOriginal<typeof import('@web/data/api/byok')>()).byokApi, view: () => byokViewMock() },
}));

/**
 * The account's BYOK view as the server answers it.
 * @param enabled - Whether the deployment turned BYOK on.
 * @returns The view.
 */
function byokView(enabled: boolean): ByokView {
  return { enabled, upstreams: [], keys: [], models: [], choices: {} };
}

const referralMock = vi.fn();
vi.mock('@web/data/api/referral', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/referral')>()),
  referralApi: { get: () => referralMock(), bind: vi.fn(), apply: vi.fn() },
}));

/**
 * The account's referral view, as `/account/referral` answers it.
 * @param over - Fields to override.
 * @returns The view.
 */
function referral(over: Partial<AccountReferral> = {}): AccountReferral {
  return {
    firstPeriodDiscountPercent: 20,
    binding: null,
    canBind: true,
    program: { open: true, termsVersion: '2026-11-08' },
    promoter: { state: 'none' },
    ...over,
  };
}

/**
 * What the account holds, as the overview endpoint answers it.
 * @param over - Fields to override.
 * @returns The overview.
 */
function overview(over: Partial<CreditOverview> = {}): CreditOverview {
  return {
    assignedCredits: '3640.000000' as CreditDecimal,
    unassignedCredits: '1790.000000' as CreditDecimal,
    underRefundCredits: '0.000000' as CreditDecimal,
    charging: true,
    selling: true,
    studios: [],
    ...over,
  };
}

/**
 * The text to the right of the Credits entry, which is where the balance goes.
 * @returns That text, empty when the entry carries nothing but its own word.
 */
function creditsTrailing(): string {
  const entry = screen.getByRole('menuitem', { name: /Credits/ });
  return (entry.textContent ?? '').replace('Credits', '').trim();
}

const ALEX = {
  id: 'u1',
  name: 'Alex',
  email: 'alex@x.example',
  personalStudio: { name: 'Alex', slug: 'alex', avatarUrl: null },
  membershipTier: 'base' as const,
};

/**
 * Report the current path so a test can assert where a menu entry took the
 * user — the menu navigates, and the destination is the thing under test.
 * @returns An element carrying the current pathname.
 */
function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return (
    <>
      <div data-testid='location'>{location.pathname}</div>
      <div data-testid='location-search'>{location.search}</div>
    </>
  );
}

/**
 * Render the menu inside a router, so entries that navigate can be followed, beside the host that draws the
 * membership panel on every signed-in page.
 * @returns The render result.
 */
function setup(live = false, at = '/studio'): ReturnType<typeof render> {
  // `gcTime: 0` drops a query the moment nothing observes it, so closing the
  // menu wipes the cache and the next open refetches whatever the hook asks
  // for. That hides anything about freshness. `live` keeps the production
  // defaults instead, so a test about reading again is asking the question
  // the app actually faces.
  const qc = new QueryClient({
    defaultOptions: live
      ? { queries: { retry: false, staleTime: 30_000 } }
      : { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <MemoryRouter initialEntries={[at]}>
      <QueryClientProvider client={qc}>
        <StudioAccountMenu />
        <TierLimitHost />
        <LocationProbe />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/**
 * Open the menu, the way a user does.
 * @param user - The userEvent session driving the interaction.
 */
async function openMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Account' }));
  await screen.findByRole('menu');
}

describe('StudioAccountMenu', () => {
  beforeEach(() => {
    useCurrentUserStore.getState().clear();
    // The route guard, not mounted here, closes the panel between pages.
    useMembershipPanel.setState({ open: false });
    vi.mocked(authApi.logout).mockReset().mockResolvedValue(undefined);
    // Opening the menu re-reads the account. A refused read leaves the store
    // as the test set it, which is what every test but the one about this
    // read is arranging for.
    meMock.mockReset().mockRejectedValue(new Error('not stubbed'));
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    toastMock.info.mockReset();
    toastMock.warning.mockReset();
    membershipMock.mockReset();
    confirmMock.mockReset();
    overviewMock.mockReset().mockResolvedValue(overview());
    referralMock.mockReset().mockResolvedValue(referral());
    byokViewMock.mockReset().mockResolvedValue(byokView(true));
  });

  it('shows the current user initial on the avatar button', () => {
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    expect(screen.getByRole('button', { name: 'Account' })).toHaveTextContent(
      'A',
    );
  });

  it('cuts a long name and handle at their end, both starting on the row\'s side (inner#2466)', async () => {
    useCurrentUserStore.getState().setUser({ ...ALEX, name: 'Alexander Hamilton-Smith' });
    setup();
    await openMenu(userEvent.setup());
    const menu = within(screen.getByRole('menu'));
    expectCutAtItsEnd(menu.getByText('Alexander Hamilton-Smith'));
    expectCutAtItsEnd(menu.getByText('@alex'));
  });

  it('shows the account itself, not just its name', async () => {
    // Acceptance item 1 asks for the avatar in the MENU. The trigger has one
    // too, but that one is present whether the menu is open or not — it is the
    // button, not the identity block. A header that names an account without
    // showing its face is the thing this item exists to prevent, and reading
    // the menu's text cannot tell the two apart, which is how it slipped
    // through the first time.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    const menu = screen.getByRole('menu');
    // StudioAvatar renders the initial when there is no image; either way it
    // is an element of its own inside the menu, not text on the label.
    expect(
      menu.querySelector('[data-testid="account-menu-avatar"]'),
    ).not.toBeNull();
  });

  it('names who is signed in, by display name and handle', async () => {
    // The handle is the personal studio's slug — the identifier other people
    // use to find this account — so seeing it is the point, not decoration.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    const menu = screen.getByRole('menu');
    expect(menu).toHaveTextContent('Alex');
    expect(menu).toHaveTextContent('@alex');
    // The name is the account's own, so it takes the foreground; the label
    // wrapping it is muted, and a name that does not say otherwise inherits
    // that and paints identically to the handle beneath it.
    const name = screen.getByText('Alex');
    expect(name.className).toContain('text-foreground');
  });

  it('writes the handle left to right with its @ at the front, whatever the interface language (inner#2466)', async () => {
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);
    const leftToRight = [...screen.getByRole('menu').querySelectorAll('[dir="ltr"]')].map((one) => one.textContent);
    expect(leftToRight).toContain('@alex');
  });

  it('lists the account entries settings first, then membership, then credits', async () => {
    // The order reads from the account outwards: who you are, what you are on,
    // what you have. Nothing enforced it before, so the entries had drifted
    // into the reverse of it and only a person looking at the menu could tell.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    // Sign out is last and sits below a separator; it is part of the order
    // this asserts, because "last" is where a destructive action belongs.
    // Signing out of other devices comes just before it (inner#1548).
    const labels = screen
      .getAllByRole('menuitem')
      .map((entry) => entry.textContent ?? '');
    // BYOK settings is account-level too, so it joins the account group, after settings (inner#1953).
    expect(labels).toHaveLength(9);
    expect(labels[0]).toContain('Account settings');
    expect(labels[1]).toBe('BYOK settings');
    expect(labels[2]).toBe('Local Agents');
    expect(labels[3]).toBe('Promoter program');
    expect(labels[4]).toContain('Membership');
    expect(labels[5]).toContain('Credits');
    expect(labels[6]).toBe('Licenses and notices');
    expect(labels[7]).toBe('Sign out of other devices');
    expect(labels[8]).toBe('Sign out');
  });

  it('opens the licence, the trademark policy and the third-party notices in the public repository, each in a new tab (inner#2183)', async () => {
    // LICENSE section 12: the applicable licence and attribution notices stay reachable.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Licenses and notices' }));

    const links = await screen.findAllByRole('menuitem', { name: /license|trademark|third-party/i });
    const hrefs = links
      .filter((link) => link.tagName === 'A')
      .map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]);
    expect(hrefs).toEqual([
      ['Breatic license', 'https://github.com/orime-org/breatic/blob/main/LICENSE', '_blank', 'noopener noreferrer'],
      ['Trademark and branding policy', 'https://github.com/orime-org/breatic/blob/main/TRADEMARKS.md', '_blank', 'noopener noreferrer'],
      ['Third-party notices', 'https://github.com/orime-org/breatic/blob/main/THIRD-PARTY.md', '_blank', 'noopener noreferrer'],
    ]);
    // Each row ends with the external-link glyph the Help menu uses, so the
    // new tab is announced before the click.
    for (const link of links.filter((l) => l.tagName === 'A')) {
      expect(link.lastElementChild?.getAttribute('class')).toContain('lucide-external-link');
    }
  });

  describe('BYOK settings entry (#1618)', () => {
    it('is not offered where the deployment has not turned BYOK on', async () => {
      byokViewMock.mockResolvedValue(byokView(false));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);

      await waitFor(() => expect(byokViewMock).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'BYOK settings' })).toBeNull());
      expect(screen.getByRole('menuitem', { name: 'Promoter program' })).toBeInTheDocument();
    });

    it('is offered where the deployment turned BYOK on', async () => {
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);

      await waitFor(() => expect(byokViewMock).toHaveBeenCalled());
      expect(screen.getByRole('menuitem', { name: 'BYOK settings' })).toBeInTheDocument();
    });
  });

  describe('promoter program entry (inner#1868)', () => {
    it('is not offered where the deployment takes no payments', async () => {
      referralMock.mockRejectedValue(new ApiException({ status: 404, message: 'off', fromServer: true }));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);

      await waitFor(() => expect(referralMock).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.queryByRole('menuitem', { name: 'Promoter program' })).toBeNull(),
      );
    });

    it('only says the program is not open when nobody has applied and applications are closed', async () => {
      referralMock.mockResolvedValue(referral({ program: { open: false, termsVersion: '' } }));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Promoter program' }));

      await waitFor(() =>
        expect(toastMock.info).toHaveBeenCalledWith('Promoter applications are not open yet.'),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens the promoter dialog with the apply button while applications are open', async () => {
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Promoter program' }));

      const dialog = await screen.findByRole('dialog', { name: 'Promoter program' });
      expect(dialog).toHaveTextContent('Apply to become a promoter');
      expect(toastMock.info).not.toHaveBeenCalled();
    });

    it('still shows an approved promoter their code after applications close', async () => {
      referralMock.mockResolvedValue(referral({
        program: { open: false, termsVersion: '' },
        promoter: { state: 'approved', code: 'ALICE', link: 'https://example.test/register?ref=ALICE', codeStatus: 'active' },
      }));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Promoter program' }));

      const dialog = await screen.findByRole('dialog', { name: 'Promoter program' });
      expect(dialog).toHaveTextContent('ALICE');
      expect(toastMock.info).not.toHaveBeenCalled();
    });

    it('waits for a read still on its way before deciding', async () => {
      let answer: (view: AccountReferral) => void = () => undefined;
      referralMock.mockReturnValue(new Promise<AccountReferral>((resolve) => { answer = resolve; }));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Promoter program' }));
      expect(screen.queryByRole('dialog')).toBeNull();

      answer(referral({ program: { open: false, termsVersion: '' } }));
      await waitFor(() =>
        expect(toastMock.info).toHaveBeenCalledWith('Promoter applications are not open yet.'),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens the dialog with a retry when the read fails', async () => {
      referralMock.mockRejectedValue(new Error('network down'));
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await openMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Promoter program' }));

      const dialog = await screen.findByRole('dialog', { name: 'Promoter program' });
      expect(await within(dialog).findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });
  });

  it('takes Credits to the credits overlay, over the page below', async () => {
    // 它不再是占位。开的是覆盖层不是页面：查余额是「看一眼」不是「去一趟」，
    // 所以地址栏不动，底下那一层原样留着。
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    await user.click(screen.getByRole('menuitem', { name: /Credits/ }));

    expect(await screen.findByTestId('credits-index')).toBeInTheDocument();
    // 精确比：这个菜单能去的每个地址都以 /studio 开头，子串断言无论它干了
    // 什么都成立。
    expect(screen.getByTestId('location').textContent).toBe('/studio');
  });

  it('marks Credits with the star the balance pill uses', async () => {
    // 顶栏那个余额 pill 已经是这颗星。同一样东西在两处用两个图标，读的人
    // 得自己认出它们说的是一回事。
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    const entry = screen.getByRole('menuitem', { name: /Credits/ });
    expect(entry.querySelector('.lucide-star')).not.toBeNull();
    // 它可以按了，所以既不该说自己不可用，也不该拒绝鼠标。
    expect(entry).not.toHaveAttribute('aria-disabled');
    expect(entry.className).not.toContain('cursor-not-allowed');
  });

  it('takes account settings to the personal studio settings tab', async () => {
    // A personal studio's settings ARE the account's: the avatar and the
    // handle are edited there, so the menu points at that tab rather than at
    // a second settings page that would hold the same two fields.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    await user.click(
      screen.getByRole('menuitem', { name: 'Account settings' }),
    );

    expect(screen.getByTestId('location')).toHaveTextContent(
      '/studio/alex/settings',
    );
  });

  it('closes itself once account settings is chosen', async () => {
    // The top bar is mounted by the layout route, so navigating swaps only
    // the content below it — nothing unmounts this menu. Left to itself it
    // would sit open on top of the page it just sent the user to.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    await user.click(
      screen.getByRole('menuitem', { name: 'Account settings' }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('menu')).not.toBeInTheDocument(),
    );
  });

  it('signs out — calls the logout API then clears the user', async () => {
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(authApi.logout).toHaveBeenCalledTimes(1);
    // Clearing the local user is what drives ProtectedRoute to /login.
    await waitFor(() =>
      expect(useCurrentUserStore.getState().user).toBeNull(),
    );
    expect(accountChannel.announceSignedOut).toHaveBeenCalled();
  });

  it('会员条目直接显示当前档位，而不只是「会员」两个字', async () => {
    // user 2026-08-11：「会员项将直接显示等级，点进去是会员详情」。
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser({ ...ALEX, membershipTier: 'pro' });
    setup();
    await openMenu(user);

    expect(
      screen.getByRole('menuitem', { name: /Membership/ }),
    ).toHaveTextContent('PRO');
  });

  describe('coming back from a membership checkout (#307 A5, A6, A9)', () => {
    /**
     * What the confirm endpoint answers once the purchase is stored.
     * @param state - The subscription situation.
     * @param tier - The tier in force.
     * @returns The panel's answer.
     */
    function settled(state: string, tier: string): unknown {
      return {
        tier,
        limits: {},
        usage: {},
        catalog: { selling: true, tiers: [] },
        subscription: {
          state,
          tier,
          period: 'year',
          cancelAtPeriodEnd: false,
          currentPeriodEnd: null,
          payableInvoiceUrl: null,
        },
      };
    }

    const RETURNED = '/studio?membership=1&session_id=cs_1';

    it('confirms the named checkout and names what the account now holds', async () => {
      confirmMock.mockResolvedValue(settled('active', 'pro'));
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, RETURNED);

      await waitFor(() => {
        expect(toastMock.success).toHaveBeenCalledWith('PRO · Yearly is active');
      });
      expect(confirmMock).toHaveBeenCalledWith('cs_1');
      expect(meMock).toHaveBeenCalled();
      expect(membershipMock).not.toHaveBeenCalled();
    });

    it('leaves no checkout marks in the address', async () => {
      confirmMock.mockResolvedValue(settled('active', 'pro'));
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, `${RETURNED}&tab=projects`);

      await waitFor(() => {
        expect(screen.getByTestId('location-search').textContent).toBe('?tab=projects');
      });
    });

    it('says the payment is still going through when Stripe says so', async () => {
      confirmMock.mockResolvedValue(settled('firstPaymentUnsettled', 'base'));
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, RETURNED);

      await waitFor(() => {
        expect(toastMock.info).toHaveBeenCalledWith('Payment is still going through');
      });
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it('says the membership was not activated when the checkout bought nothing', async () => {
      confirmMock.mockResolvedValue(settled('none', 'base'));
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, RETURNED);

      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith('Membership not activated');
      });
    });

    it('says it could not read the membership when the checkout could not be confirmed', async () => {
      // The purchase may well have gone through; what failed is confirming it.
      // Saying "not activated" to someone who just paid would be false.
      confirmMock.mockRejectedValue(new Error('503'));
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, RETURNED);

      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          'We could not read your membership. It may be a network problem — try again in a moment.',
        );
      });
      expect(toastMock.error).not.toHaveBeenCalledWith('Membership not activated');
      expect(meMock).not.toHaveBeenCalled();
    });

    it('says it could not read the membership when the address names no checkout', async () => {
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, '/studio?membership=1');

      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          'We could not read your membership. It may be a network problem — try again in a moment.',
        );
      });
      expect(confirmMock).not.toHaveBeenCalled();
    });

    it('says nothing when the user pressed back on Stripe', async () => {
      // Choosing not to buy is not an outcome to report. Telling somebody
      // they cancelled, right after they cancelled, is noise.
      useCurrentUserStore.getState().setUser(ALEX);
      setup(false, '/studio?membership=1&cancelled=1');

      await waitFor(() => {
        expect(screen.getByTestId('location-search').textContent).toBe('');
      });
      expect(confirmMock).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(toastMock.info).not.toHaveBeenCalled();
      expect(toastMock.error).not.toHaveBeenCalled();
    });

    it('asks nothing on an ordinary page load', async () => {
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      await waitFor(() => {
        expect(screen.getByTestId('location')).toBeInTheDocument();
      });
      expect(confirmMock).not.toHaveBeenCalled();
    });
  });

  it('re-reads the account when the menu opens, so the tier it names is the current one', async () => {
    // The tier reaches this menu with the session payload and is never read
    // again, so a purchase made a minute ago — or in another tab — leaves it
    // naming the tier the account was on when the page loaded. Opening the
    // menu is the moment somebody is looking at it.
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser({ ...ALEX, membershipTier: 'base' });
    meMock.mockResolvedValue({
      id: 'u1',
      email: 'alex@x.example',
      personalStudio: { name: 'Alex', slug: 'alex', avatarUrl: null },
      membershipTier: 'pro',
    });
    setup();
    await openMenu(user);

    await waitFor(() => {
      expect(
        screen.getByRole('menuitem', { name: /Membership/ }),
      ).toHaveTextContent('PRO');
    });
  });

  it('点会员条目在当前页面上打开面板，不导航', async () => {
    // 面板浮在当前 studio 页面上：用户来看会员情况时，他正在做的事不该被
    // 打断，地址栏也始终是底下那个页面的地址。
    const user = userEvent.setup();
    membershipMock.mockReturnValue(new Promise(() => {}));
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    await user.click(screen.getByRole('menuitem', { name: /Membership/ }));

    await waitFor(() => {
      expect(screen.getByTestId('loading-tier-name')).toBeInTheDocument();
    });
    expect(screen.getByTestId('location')).toHaveTextContent('/studio');
  });

  it('opens the credits panel on assigning when the address asks for it, and takes the request off the address (inner#1680)', async () => {
    overviewMock.mockReturnValue(new Promise(() => {}));
    useCurrentUserStore.getState().setUser(ALEX);
    setup(false, '/studio/acme/credits?panel=credits');
    expect(await screen.findByRole('tab', { name: 'Assign' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('location')).toHaveTextContent('/studio/acme/credits');
    expect(screen.getByTestId('location-search')).toBeEmptyDOMElement();
  });

  it('没打开面板时不去请求会员信息', async () => {
    // 这个菜单挂在每个 studio 页面的顶栏上，而那个接口要把该账号管理的
    // 每个 studio 的资产加总一遍。
    const user = userEvent.setup();
    useCurrentUserStore.getState().setUser(ALEX);
    setup();
    await openMenu(user);

    expect(membershipMock).not.toHaveBeenCalled();
  });

  describe('the balance on the Credits entry', () => {
    it('shows what the account holds, the way the membership tier is shown', async () => {
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValue(overview());
      setup();
      await openMenu(user);

      // 3640 assigned + 1790 unassigned, grouped the way every other balance
      // on screen is.
      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,430');
      });

      // Same place, same size as the tier on the row above: the two are the
      // things a person opens this menu to check, and one riding higher or
      // heavier than the other makes it look like the more important of them.
      // The last node in the row, so moving the figure to the other side of
      // the word is a failure — `.ms-auto` would still be found there.
      const trailing = (name: RegExp): string => {
        const last = screen.getByRole('menuitem', { name }).lastChild;
        return last instanceof HTMLElement ? last.className : '';
      };
      expect(trailing(/Credits/)).toBe(trailing(/Membership/));
      expect(trailing(/Credits/)).not.toBe('');
    });

    it('counts a pack that is under refund — it is still the buyer’s', async () => {
      // A refund that has been asked for and not settled leaves the credits
      // where they are. Dropping them would make the figure fall the moment a
      // refund is asked about, with nothing on screen saying where they went.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValue(overview({ underRefundCredits: '500.000000' as CreditDecimal }));
      setup();
      await openMenu(user);

      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,930');
      });
    });

    it('holds the place while the figure is still on its way', async () => {
      // A placeholder, because the wait ends by itself and an empty row reads
      // as a balance of nothing. Asserted on the element, since a skeleton
      // carries no text and a missing one would pass a text assertion.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockReturnValue(new Promise(() => {}));
      setup();
      await openMenu(user);

      const row = screen.getByRole('menuitem', { name: /Credits/ });
      expect(row.querySelector('.skeleton-shimmer')).not.toBeNull();
      expect(creditsTrailing()).toBe('');
    });

    it('says so when the read fails, rather than leaving the row blank', async () => {
      // Whether the request lands is not ours to promise; whether the user
      // knows it did not is. A blank row here reads the same as the one a
      // deployment that does not bill shows.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockRejectedValue(new Error('offline'));
      setup();
      await openMenu(user);

      await waitFor(() => {
        expect(creditsTrailing()).toBe('Unavailable');
      });
    });

    it('keeps one account’s figure away from the next one to sign in', async () => {
      // This client is not wrapped in the app's provider, which also empties
      // the cache on an account change, so the key alone keeps the second
      // user away from the first one's figures here.
      const user = userEvent.setup();
      // One client across both sign-ins, which is what the app has: it is
      // created once at module scope and outlives every session on this tab.
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const show = (): ReturnType<typeof render> =>
        render(
          <MemoryRouter initialEntries={['/studio']}>
            <QueryClientProvider client={qc}>
              <StudioAccountMenu />
              <TierLimitHost />
            </QueryClientProvider>
          </MemoryRouter>,
        );

      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValueOnce(overview());
      const first = show();
      await openMenu(user);
      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,430');
      });

      first.unmount();
      useCurrentUserStore.getState().setUser({ ...ALEX, id: 'u2', name: 'Bo' });
      // Held open, so what the second user sees is whatever the cache had
      // for them — nothing, unless the key forgot whose money it is.
      let answer: (o: CreditOverview) => void = () => {};
      overviewMock.mockImplementationOnce(
        () =>
          new Promise<CreditOverview>((resolve) => {
            answer = resolve;
          }),
      );
      show();
      await openMenu(user);
      expect(creditsTrailing()).toBe('');

      answer(overview({ assignedCredits: '12.000000' as CreditDecimal, unassignedCredits: '0.000000' as CreditDecimal }));
      await waitFor(() => {
        expect(creditsTrailing()).toBe('12');
      });
    });

    it('reads the balance again on every open, because it is spent between them', async () => {
      // Credits move with every generation. A figure cached from the last
      // open is a number the account had, not the one it has, and this row
      // exists to answer the second question.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValue(overview());
      setup(true);

      await openMenu(user);
      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,430');
      });
      await user.keyboard('{Escape}');

      overviewMock.mockResolvedValue(overview({ assignedCredits: '40.000000' as CreditDecimal, unassignedCredits: '0.000000' as CreditDecimal }));
      await openMenu(user);
      await waitFor(() => {
        expect(creditsTrailing()).toBe('40');
      });
    });

    it('asks for nothing until the menu is opened', () => {
      // The studio layout mounts this menu, so it is there from the moment a
      // studio page loads. Without the gate that load spends a request on a
      // figure nobody has asked to see.
      useCurrentUserStore.getState().setUser(ALEX);
      setup();
      expect(overviewMock).not.toHaveBeenCalled();
    });

    it('says nothing but the word when a later read fails, not the stale figure', async () => {
      // The menu reads on open, so a user who opens it twice can have a
      // figure in hand from the first time and a failed read the second. A
      // figure that has gone stale looks exactly like one that is current,
      // and the overlay reads the same query, so it would say the same thing
      // the moment the user opened it.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValueOnce(overview());
      setup();

      await openMenu(user);
      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,430');
      });

      await user.keyboard('{Escape}');
      overviewMock.mockRejectedValue(new Error('offline'));
      await openMenu(user);
      await waitFor(() => {
        expect(overviewMock).toHaveBeenCalledTimes(2);
      });

      expect(creditsTrailing()).toBe('Unavailable');
    });

    it('shows the balance where credits are charged but not sold here', async () => {
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValue(overview({ charging: true, selling: false }));
      setup();
      await openMenu(user);

      await waitFor(() => {
        expect(creditsTrailing()).toBe('5,430');
      });
    });

    it('says nothing but the word where this deployment does not charge', async () => {
      // Three zeros there mean "we do not bill", not "your money is gone", and
      // rendering the 0 says the second one.
      const user = userEvent.setup();
      useCurrentUserStore.getState().setUser(ALEX);
      overviewMock.mockResolvedValue(
        overview({
          assignedCredits: '0.000000' as CreditDecimal,
          unassignedCredits: '0.000000' as CreditDecimal,
          underRefundCredits: '0.000000' as CreditDecimal,
          charging: false,
          selling: false,
        }),
      );
      setup();
      await openMenu(user);

      await waitFor(() => {
        expect(overviewMock).toHaveBeenCalled();
      });
      expect(creditsTrailing()).toBe('');
    });
  });
});
