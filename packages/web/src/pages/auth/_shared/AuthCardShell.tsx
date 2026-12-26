// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Link } from 'react-router-dom';

import { LangSwitcher } from '@web/features/preferences/LangSwitcher';
import { ThemeToggle } from '@web/features/preferences/ThemeToggle';
import { useTranslation } from '@web/i18n/use-translation';
import { Button } from '@web/components/ui/button';
import { COOKIE_SETTINGS_AVAILABLE, openCookieSettings } from '@web/data/analytics';
import { PRIVACY_URL, SUPPORT_EMAIL, TERMS_URL, TUTORIALS_URL } from '@web/lib/official-home';
import { cn } from '@web/lib/utils';
import { BrandHomeLink } from '@web/ui/BrandHomeLink';
import { TopBar } from '@web/ui/TopBar';

/** Links in the page footer: muted until hovered, with the app's focus ring. */
const FOOTER_LINK_CLASS =
  'rounded-chrome-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/**
 * Shared frame for the sign-in, sign-up and account-recovery pages and the
 * signed-in pages that look like them (slug setup, decision landing).
 *
 * A page header (brand, language, theme) and a page footer (terms,
 * privacy) around a centered card on the project background — same
 * surface tokens as the rest of the app so a redirect from `/studio` to
 * `/login` feels seamless. In the card, title + optional subtitle sit in a
 * tight header above the form body; a footer slot below carries
 * cross-links ("Don't have an account? Sign up" etc.).
 */
interface AuthCardShellProps {
  title: string;
  /** Show the release identity on login and registration cards. */
  showVersion?: boolean;
  subtitle?: React.ReactNode;
  /** Context shown above the card title, such as an invitation preview. */
  intro?: React.ReactNode;
  footer?: React.ReactNode;
  /** A line under the footer — the terms line on the sign-in and sign-up cards. */
  notice?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Auth page: page header, a centered card framing a form with a title, body,
 * and footer, then the page footer.
 * @param root0 - component props
 * @param root0.title - heading shown at the top of the card
 * @param root0.showVersion - whether the card shows the product build identity
 * @param root0.subtitle - optional supporting line beneath the title
 * @param root0.intro - contextual content shown above the title
 * @param root0.footer - optional footer slot for cross-page links
 * @param root0.notice - optional line rendered under the footer
 * @param root0.children - the form (or other body content) inside the card
 * @returns the page header, the centered auth card, and the page footer.
 * @throws {Error} If React cannot render the card.
 */
export function AuthCardShell({
  title,
  showVersion = false,
  subtitle,
  intro,
  footer,
  notice,
  children,
}: AuthCardShellProps): React.JSX.Element {
  // The release manifest and Vite's bundle share this build-time version.
  const releaseVersion = import.meta.env.VITE_RELEASE_VERSION;
  const versionLabel = import.meta.env.PROD && releaseVersion && releaseVersion !== '0.0.0-dev'
    ? `Beta v${releaseVersion}`
    : 'Dev';
  return (
    <div className='flex min-h-screen flex-col bg-background'>
      <AuthPageHeader />
      <main className='flex flex-1 items-center justify-center p-6'>
        <div className='w-full max-w-sm rounded-overlay border border-border bg-card p-6 text-card-foreground shadow-sm'>
          {intro}
          <header className='mb-4 flex flex-col gap-1 last:mb-0'>
            <div className='flex items-baseline justify-between gap-3'>
              <h1 className='text-xl font-semibold tracking-tight'>{title}</h1>
              {showVersion ? <span className='shrink-0 text-xs text-muted-foreground'>{versionLabel}</span> : null}
            </div>
            {subtitle ? (
              <p className='text-sm text-muted-foreground'>{subtitle}</p>
            ) : null}
          </header>
          {children}
          {footer ? (
            <footer className='mt-6 text-center text-sm text-muted-foreground'>
              {footer}
            </footer>
          ) : null}
          {notice}
        </div>
      </main>
      <AuthPageFooter />
    </div>
  );
}

/**
 * The page header above the card, on the Studio's top bar: the brand on the
 * left, the language and theme switches on the right.
 * @returns the page header.
 */
function AuthPageHeader(): React.JSX.Element {
  return (
    <TopBar testId='auth-page-header'>
      <BrandHomeLink />
      <div className='flex items-center gap-1'>
        <LangSwitcher />
        <ThemeToggle />
      </div>
    </TopBar>
  );
}

/**
 * The page footer below the card: the terms, the privacy policy and the user
 * manual on the official website, each in a new tab so the form keeps what
 * was typed, and a link to write to the support mailbox.
 * @returns the page footer.
 */
function AuthPageFooter(): React.JSX.Element {
  const t = useTranslation();
  return (
    <footer
      data-testid='auth-page-footer'
      className='flex shrink-0 justify-center gap-4 py-4 text-xs text-muted-foreground'
    >
      <a href={TERMS_URL} target='_blank' rel='noreferrer' className={FOOTER_LINK_CLASS}>
        {t('auth.terms.termsLink')}
      </a>
      <a href={PRIVACY_URL} target='_blank' rel='noreferrer' className={FOOTER_LINK_CLASS}>
        {t('auth.terms.privacyLink')}
      </a>
      <a href={TUTORIALS_URL} target='_blank' rel='noreferrer' className={FOOTER_LINK_CLASS}>
        {t('chrome.help.manual')}
      </a>
      <a href={`mailto:${SUPPORT_EMAIL}`} target='_blank' rel='noreferrer' className={FOOTER_LINK_CLASS}>
        {t('chrome.help.contact')}
      </a>
      {COOKIE_SETTINGS_AVAILABLE ? (
        <Button type='button' variant={null} size={null} onClick={openCookieSettings} className={cn('text-xs font-normal', FOOTER_LINK_CLASS)}>
          {t('consent.link')}
        </Button>
      ) : null}
    </footer>
  );
}

/**
 * Convenience link for the auth footer ("Sign up" / "Sign in" etc.).
 * @param root0 - component props
 * @param root0.to - the route path the link navigates to
 * @param root0.children - the visible link text
 * @returns an underline-on-hover router link styled for the auth footer.
 */
export function AuthLink({
  to,
  children,
}: {
  to: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Link
      to={to}
      className='rounded-chrome-sm text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
    >
      {children}
    </Link>
  );
}

/**
 * A card's standalone way onward ("Back to sign in", "Back to your Studio",
 * "Go there"), drawn as an outline button so it reads as an action. A link
 * inside a sentence ("Don't have an account? Sign up") stays an
 * {@link AuthLink}.
 * @param root0 - component props
 * @param root0.to - the route path the button navigates to
 * @param root0.children - the visible button text
 * @returns a full-width outline button that navigates with the router.
 */
export function AuthCardButton({
  to,
  children,
}: {
  to: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Button asChild variant='outline' className='w-full text-foreground'>
      <Link to={to}>{children}</Link>
    </Button>
  );
}
