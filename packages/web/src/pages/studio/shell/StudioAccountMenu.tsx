// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Cookie, ExternalLink, FileText, KeyRound, Laptop, LogOut, Megaphone, MonitorSmartphone, Settings, Sparkles, Star } from 'lucide-react';
import { COOKIE_SETTINGS_AVAILABLE, openCookieSettings } from '@web/data/analytics';

import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrailing,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { accountTotal } from '@breatic/shared';
import type { CreditOverview } from '@breatic/shared';
import type { UseQueryResult } from '@tanstack/react-query';

import { authApi } from '@web/data/api/auth';
import { ByokDialog } from '@web/features/byok/ByokDialog';
import { useByokView } from '@web/features/byok/byok-query';
import { CheckoutWaitOverlay } from '@web/features/credits/CheckoutWaitOverlay';
import { CreditsOverlay } from '@web/features/credits/CreditsOverlay';
import { useCheckoutReturn } from '@web/features/credits/use-checkout-return';
import { useCreditOverview } from '@web/features/credits/use-credit-overview';
import { LocalAgentsDialog } from '@web/features/local-agents/LocalAgentsDialog';
import { useChosenProgram } from '@web/features/local-agents/local-agents-query';
import { MembershipPanel } from '@web/features/membership/MembershipPanel';
import { MEMBERSHIP_PANEL_PARAM } from '@web/features/membership/membership-query';
import { PromoterDialog } from '@web/features/referral/PromoterDialog';
import { usePromoterEntry } from '@web/features/referral/use-promoter-entry';
import { LogoutOthersDialog } from '@web/pages/studio/shell/LogoutOthersDialog';
import { useMembershipCheckoutReturn } from '@web/features/membership/use-membership-checkout-return';
import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { studioTabPath } from '@web/pages/studio/container/studio-tabs';
import {
  refreshCurrentUser,
  useCurrentUserStore,
} from '@web/stores/current-user';
import { StudioAvatar } from '@web/ui/StudioAvatar';
import { usePaymentTiers } from '@web/features/credits/use-payment-tiers';

/**
 * The backstop for a wait the server never named.
 *
 * The configured value arrives with the pack list, and the wait is re-armed
 * with it the moment it does. This is what governs the wait while that list
 * has not answered, and what it settles on if it never does — a minute, long
 * enough that a slow answer still gets to replace it. A copy of the
 * configured number here would drift the day somebody changed the file.
 */
const CONFIRM_WAIT_BACKSTOP_MS = 60_000;

/**
 * What sits to the right of the Credits entry, in each of its four states.
 *
 * The figure once it is in hand. While it is on its way, a placeholder: the
 * wait ends by itself, and an empty row would read as a balance of nothing.
 * When the read failed, the word for it — whether the request lands is not
 * ours to promise, whether the user knows it did not is. Where the
 * deployment does not bill, nothing at all: the three figures are zeroes
 * there, and a rendered 0 reads as "your money is gone".
 * @param overview - The account's three figures, as the query holds them.
 * @param t - The translator, so this reads in the language the switch is set to.
 * @returns What to render, or null to leave the row carrying only its word.
 */
function creditsFigure(
  overview: UseQueryResult<CreditOverview>,
  t: ReturnType<typeof useTranslation>,
): React.ReactNode {
  if (overview.isError) return t('studio.topBar.creditsUnavailable');
  if (overview.isPending) return <Skeleton className='h-3 w-10' />;
  if (!overview.data.charging) return null;
  return formatCreditAmount(accountTotal(overview.data));
}

/** The licence and attribution notices LICENSE section 12 keeps reachable, in the public repository (inner#2183). */
const NOTICE_LINKS = [
  { href: 'https://github.com/orime-org/breatic/blob/main/LICENSE', labelKey: 'studio.topBar.noticesLicense' },
  { href: 'https://github.com/orime-org/breatic/blob/main/TRADEMARKS.md', labelKey: 'studio.topBar.noticesTrademarks' },
  { href: 'https://github.com/orime-org/breatic/blob/main/THIRD-PARTY.md', labelKey: 'studio.topBar.noticesThirdParty' },
] as const;

/**
 * Studio account menu — the current-user avatar in the studio top bar, opening
 * the account's own entries: who is signed in, account settings, BYOK
 * settings where the deployment has BYOK on, local Agents, the promoter program, membership,
 * credits, and sign out.
 *
 * A menu rather than a popover. Every entry here either navigates or acts, and
 * Radix's menu closes itself on select; a popover does not, and this one is
 * mounted by the layout route, so navigating swaps the content underneath it
 * and leaves it sitting open over the page it just opened. It is also what the
 * canvas's own menus use — its context menu, node menu, edge menu and
 * floating menu are all `DropdownMenu`. Two menus are still on `Popover`
 * (`MemberRowMenu` and `BellMenu`) and predate this.
 *
 * Credits and membership each open a panel rather than navigating, because
 * both are things a person looks up rather than places they go.
 *
 * Account settings goes to the personal studio's Settings tab: a personal
 * studio's avatar and slug ARE the account's, so a second settings page would
 * hold the same two fields.
 * @returns the avatar button + account menu.
 */
export function StudioAccountMenu(): React.JSX.Element {
  const t = useTranslation();
  const navigate = useNavigate();
  const user = useCurrentUserStore((s) => s.user);
  const signOut = useCurrentUserStore((s) => s.signOut);
  const personalStudio = user?.personalStudio ?? null;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [membershipOpen, setMembershipOpen] = React.useState(false);
  const [logoutOthersOpen, setLogoutOthersOpen] = React.useState(false);
  // BYOK settings open over the page, the way the promoter program does (inner#1953).
  const [byokOpen, setByokOpen] = React.useState(false);
  const openByok = React.useCallback((): void => setByokOpen(true), []);
  const [localAgentsOpen, setLocalAgentsOpen] = React.useState(false);
  const openLocalAgents = React.useCallback((): void => setLocalAgentsOpen(true), []);
  const localProgram = useChosenProgram().data?.name;
  const openLogoutOthers = React.useCallback((): void => setLogoutOthersOpen(true), []);
  const accountButtonRef = React.useRef<HTMLButtonElement>(null);
  // False, or the section the credits panel opens on; null leaves it to the panel.
  const [creditsOpen, setCreditsOpen] = React.useState<false | { section: 'assign' | null }>(false);

  // The balance beside the Credits entry, read from the overlay's own query:
  // designating a pack or asking for a refund invalidates it, so the next
  // open here reads the new figure rather than the one from before.
  const overview = useCreditOverview(menuOpen);
  const promoter = usePromoterEntry(menuOpen);
  // The BYOK view is read while the menu is open, as the promoter entry's is, and the entry leaves the menu only once
  // the view says this deployment has BYOK off (#1618); the dialog opens on the same cached read.
  const byokOff = useByokView(menuOpen).data?.enabled === false;

  // Reports what a membership checkout came to, on the way back from it. It
  // lives beside the credits return for the same reason that one does: the
  // studio layout mounts this menu, so it is on screen whichever page the
  // purchase was started from.
  useMembershipCheckoutReturn();

  // Opening the menu is the moment somebody looks at the tier and the avatar,
  // and both of them arrived with the session payload at boot. A purchase
  // settles server-side after Stripe has already sent the browser home, so
  // without this the menu can go on naming the tier the account left behind.
  React.useEffect(() => {
    if (menuOpen) void refreshCurrentUser();
  }, [menuOpen]);

  // How long the return page may wait comes from the server, on the list the
  // buy screen reads anyway. Until it arrives there is nothing to wait for.
  //
  // Asked for only when there is a return to wait through. This menu is
  // mounted by the studio layout, so every signed-in account reaches it on
  // every page; without the gate each one spends a request on a list nobody is
  // about to look at, and the buy screen's own gate is answered from a cache
  // that was filled whether it asked or not.
  const [params, setParams] = useSearchParams();
  const returningFromPayment = params.get('session_id') !== null;

  // `?panel=membership` opens the membership panel: where the prepaid expiry
  // reminder and the automatic charge reminder lead, from the bell and the
  // mail, and what a completed membership change loads the page with
  // (inner#2158, inner#1058).
  // `?panel=credits` opens the credits panel where packs are assigned: a
  // studio's credits page leads there when it has none left (inner#1680).
  // The parameter is taken off once read, so a refresh does not reopen it.
  const panelFromAddress = params.get(MEMBERSHIP_PANEL_PARAM);
  React.useEffect(() => {
    if (panelFromAddress === 'membership') setMembershipOpen(true);
    else if (panelFromAddress === 'credits') setCreditsOpen({ section: 'assign' });
    else return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(MEMBERSHIP_PANEL_PARAM);
      return next;
    }, { replace: true });
  }, [panelFromAddress, setParams]);
  const packs = usePaymentTiers(returningFromPayment);
  const back = useCheckoutReturn({
    confirmTimeoutMs: packs.data?.confirmTimeoutMs ?? CONFIRM_WAIT_BACKSTOP_MS,
  });
  // Taken out of the object it arrives in: the hook returns a fresh one every
  // render, so a callback depending on the whole thing is rebuilt every time.
  const { close: closeReturn } = back;

  // Two states hold this overlay open — `creditsOpen`, set by the menu entry
  // and `?panel=credits`, and the return from a payment — and closing it has to
  // put both down, or it reopens on the next render from whichever is still set.
  const closeCredits = React.useCallback(
    (next: boolean) => {
      if (next) return;
      setCreditsOpen(false);
      closeReturn();
    },
    [closeReturn],
  );

  /**
   * Sign out: invalidate the server session, then `signOut()`, which clears the
   * local user so `ProtectedRoute` redirects to `/login`. A failed logout still
   * clears locally — the user asked to leave, and the next sign-in in this
   * browser ends the stale server session — except on a page that already left its account,
   * where the account dialog takes over.
   * @returns a promise that resolves once the sign-out is handed on.
   */
  const handleSignOut = async (): Promise<void> => {
    try {
      await authApi.logout();
    } catch {
      // Logout failed or was refused; `signOut()` below still ends this page's
      // sign-in, unless the page already left its account.
    } finally {
      signOut();
    }
  };

  /**
   * Open the account's own settings — the personal studio's Settings tab.
   *
   * Nothing happens while the personal studio is absent, which is the state an
   * account is in between registering and picking a handle. That account is
   * held on the onboarding page by `ProtectedRoute` and cannot reach this menu,
   * so the guard is about not constructing `/studio/undefined/settings` rather
   * than about a path a user can walk.
   */
  const handleAccountSettings = (): void => {
    if (personalStudio === null) return;
    navigate(studioTabPath(personalStudio.slug, 'settings'));
  };

  /**
   * Open the credits overlay over whatever page is showing.
   *
   * It does not navigate, for the reason the membership panel does not:
   * somebody checking their balance is looking something up, and what they
   * were doing is still underneath when they close it.
   */
  const handleCredits = (): void => {
    setCreditsOpen({ section: null });
  };

  /**
   * Open the membership panel over whatever page is showing.
   *
   * It does not navigate: a person checking their tier is looking something
   * up, not going somewhere, and what they were doing stays underneath.
   */
  const handleMembership = (): void => {
    setMembershipOpen(true);
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={accountButtonRef}
            type='button'
            aria-label={t('studio.topBar.account')}
            variant={null}
            size={null}
            // As tall as the language and theme buttons beside it, so the menu
            // hangs from the same edge as theirs (`sideOffset` is measured
            // from the trigger). The avatar inside is the size of the avatars
            // in the project page's top bar, and the keyboard ring hugs it.
            //
            // Hover dims rather than tinting the background: with an avatar set
            // the background is covered by the image, so a background hover is
            // invisible. Opacity also leaves the element's box untouched — this
            // button is the menu's anchor, and anything that resizes it
            // (a scale, a border) makes the menu jump on hover.
            className='group/account ms-1 flex size-[var(--btn-chrome)] shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-0'
          >
            <StudioAvatar
              name={user?.name ?? '?'}
              // The signed-in user is shown through their personal studio —
              // display identity lives there, not on the user row.
              type='personal'
              avatarUrl={user?.avatarUrl ?? null}
              size='sm'
              className='group-focus-visible/account:ring-1 group-focus-visible/account:ring-ring'
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='end'
          // 8, not the primitive's 6: the language and theme popovers sitting
          // beside this one hang 8 below their triggers, and all three
          // triggers are the same height, so the three panels open level.
          sideOffset={8}
          // The rows carry their own highlight, so with nothing between them
          // two adjacent highlights touch and read as one block. The language
          // popover spaces its rows the same way.
          className='w-60'
          rowsClassName='flex flex-col gap-0.5'
          data-testid='account-menu'
        >
          <DropdownMenuLabel className='flex items-center gap-2'>
            <StudioAvatar
              name={user?.name ?? '?'}
              type='personal'
              avatarUrl={user?.avatarUrl ?? null}
              size='sm'
              data-testid='account-menu-avatar'
            />
            <span className='flex min-w-0 flex-col gap-0.5'>
              {/* `text-foreground` explicitly: DropdownMenuLabel sets
                `text-muted-foreground` on the whole block, so a name that only
                overrides size and weight inherits it — and then the handle's
                own muted class says nothing, because both halves paint the
                same grey. Whose account this is should be the loudest thing in
                the header, not the quietest. */}
              <span dir='auto' className='truncate text-sm font-medium text-foreground'>
                {user?.name}
              </span>
              {personalStudio === null ? null : (
              // The handle is how other people find this account, so it is
              // worth being able to read off without going anywhere.
                <span dir='ltr' className='truncate text-xs font-normal text-muted-foreground'>
                @{personalStudio.slug}
                </span>
              )}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={handleAccountSettings}>
            <Settings className='h-4 w-4' />
            {t('studio.topBar.accountSettings')}
          </DropdownMenuItem>
          {byokOff ? null : (
            <DropdownMenuItem onSelect={openByok} data-testid='account-menu-byok'>
              <KeyRound className='h-4 w-4' />
              {t('byok.heading')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={openLocalAgents} data-testid='account-menu-local-agents'>
            <Laptop className='h-4 w-4' />
            {t('localAgents.heading')}
            {localProgram === undefined ? null : <DropdownMenuTrailing><bdi>{localProgram}</bdi></DropdownMenuTrailing>}
          </DropdownMenuItem>
          {promoter.shown ? (
            <DropdownMenuItem onSelect={promoter.select} data-testid='account-menu-promoter'>
              <Megaphone className='h-4 w-4' />
              {t('promoter.heading')}
            </DropdownMenuItem>
          ) : null}
          {/* The two rows that carry a reading are their own block: with the
            settings row among them the right-hand column reads as a list with
            a hole in it. */}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={handleMembership}>
            <Sparkles className='h-4 w-4' />
            {t('studio.topBar.membership')}
            {/* The tier itself, not just the word: this entry is where a person
              checks which one they are on, and reading it off the menu saves
              the trip. */}
            <DropdownMenuTrailing className='font-medium'>
              {user === null ? null : t(`membership.tier.${user.membershipTier}`)}
            </DropdownMenuTrailing>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleCredits}>
            <Star className='h-4 w-4' />
            {t('studio.topBar.credits')}
            {/* What the account holds, the way the tier above is shown: the
              figure is what a person opens this menu to check, and reading it
              here saves opening the overlay.

              Three ways there is no figure, and they do not look alike. On its
              way: a placeholder, because the wait is short and ends by itself.
              Read failed: said out loud — whether the request lands is not
              ours to promise, but whether the user knows it did not is.
              Deployment does not bill: nothing, because there the three
              figures are zeroes and a rendered 0 reads as "your money is gone"
              rather than "we do not charge". */}
            <DropdownMenuTrailing className='font-medium'>
              {creditsFigure(overview, t)}
            </DropdownMenuTrailing>
          </DropdownMenuItem>
          {/* The notices this instance serves, this browser's cookie consent,
            and the account's other sign-ins. */}
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FileText className='h-4 w-4' />
              {t('studio.topBar.notices')}
            </DropdownMenuSubTrigger>
            {/* Rows spaced and new-tab links marked as in the parent menu and the Help menu. */}
            <DropdownMenuSubContent rowsClassName='flex flex-col gap-0.5'>
              {NOTICE_LINKS.map(({ href, labelKey }) => (
                <DropdownMenuItem key={href} asChild>
                  <a href={href} target='_blank' rel='noopener noreferrer'>
                    {t(labelKey)}
                    <ExternalLink className='ms-auto !size-3.5 text-muted-foreground' aria-hidden='true' />
                  </a>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {COOKIE_SETTINGS_AVAILABLE ? (
            <DropdownMenuItem onSelect={openCookieSettings}>
              <Cookie className='h-4 w-4' />
              {t('consent.link')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={openLogoutOthers}>
            <MonitorSmartphone className='h-4 w-4' />
            {t('studio.topBar.logoutOthers')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            data-testid='account-menu-sign-out'
            onSelect={handleSignOut}
          >
            <LogOut className='h-4 w-4 rtl:-scale-x-100' />
            {t('studio.topBar.signOut')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <LogoutOthersDialog
        open={logoutOthersOpen}
        onOpenChange={setLogoutOthersOpen}
        returnFocusTo={accountButtonRef}
      />
      <MembershipPanel open={membershipOpen} onOpenChange={setMembershipOpen} />
      <ByokDialog open={byokOpen} onOpenChange={setByokOpen} />
      <LocalAgentsDialog open={localAgentsOpen} onOpenChange={setLocalAgentsOpen} />
      <PromoterDialog open={promoter.dialogOpen} onOpenChange={promoter.setDialogOpen} />
      <CheckoutWaitOverlay open={back.waiting} onSkip={back.land} />
      <CreditsOverlay
        open={creditsOpen !== false || back.overlayOpen}
        onOpenChange={closeCredits}
        initialSection={creditsOpen === false ? back.initialSection : creditsOpen.section}
      />
    </>
  );
}
