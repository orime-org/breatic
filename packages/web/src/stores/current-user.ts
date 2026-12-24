// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ProjectRole } from '@breatic/shared';
import * as Sentry from '@sentry/react';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';

import { getLocale, type MembershipTier, type PersonalStudioRef } from '@breatic/shared';

import { authApi, deriveDisplayName, type AuthUser } from '@web/data/api/auth';
import { identifyUser, resetUser } from '@web/data/analytics';
import { announceSignedIn, announceSignedOut } from '@web/data/session/account-channel';
import { readAccountState } from '@web/data/session/account-switch';
import { rememberSession } from '@web/lib/session-seen';

/**
 * Current user store — auth identity + role + boot/loading flags.
 *
 * Session token used to live here as `token` + `setToken`, exposed
 * to JS so axios / SSE / WS could attach it as a Bearer / URL param.
 * Removed 2026-05-26 (cookie migration) — the token is now an
 * httpOnly cookie set by the server and never reachable from JS.
 * `user` is non-null after a successful `/auth/me` ping (cookie was
 * valid). A null `user` alone does not mean signed out:
 *
 * - `!bootstrapped` — the boot ping has not completed. ProtectedRoute
 *   shows a loading shell; redirecting here would flash the login page
 *   on a fresh load before the cookie check returned.
 * - `bootFailed` — it completed without an answer about the session
 *   (server restarting, network error, timeout). ProtectedRoute shows a
 *   load error with a retry.
 * - neither — signed out. ProtectedRoute redirects to `/login`.
 */
export type UserRole = ProjectRole | null;

export interface CurrentUser {
  id: string;
  /** Display name, derived via `deriveDisplayName` (personal-studio name → email fallback). */
  name: string;
  email: string;
  avatarUrl?: string;
  /**
   * The user's personal studio (`{ name, slug }`), or `null` when the
   * account has not yet completed onboarding (the slug step that
   * creates it). `ProtectedRoute` reads this null as the onboarding
   * gate — a non-null personal studio is required to enter the app.
   */
  personalStudio: PersonalStudioRef | null;
  /**
   * Which membership tier the account is on.
   *
   * The avatar menu names it, and the membership panel opens from there.
   * It arrives with the session payload and is read again each time the
   * avatar menu opens (`refreshCurrentUser`), so a tier changed in another tab
   * shows here the next time the menu is opened.
   */
  membershipTier: MembershipTier;
}

/**
 * Project an `/auth/*` response user onto the store shape.
 *
 * Every writer that populates the store from a server response goes through
 * here — boot, login, register. Before #1882 each one hand-built the object
 * and they disagreed: none of them carried the avatar at all, so the only
 * code that ever set it was the studio-settings save handler and a reload
 * dropped it. One projection means adding a field is one edit, not four.
 * @param u - The user as returned by `/auth/me`, `/auth/login` or `/auth/register`.
 * @returns The store shape, with the display name and avatar resolved from the personal studio.
 */
export function toCurrentUser(u: AuthUser): CurrentUser {
  return {
    id: u.id,
    name: deriveDisplayName({
      personalStudioName: u.personalStudio?.name ?? null,
      email: u.email,
    }),
    email: u.email,
    // `?? undefined` and not `?? ''`: StudioAvatar picks between the image and
    // the initials fallback on this value, and an empty string reads as a
    // present-but-broken source.
    avatarUrl: u.personalStudio?.avatarUrl ?? undefined,
    personalStudio: u.personalStudio,
    membershipTier: u.membershipTier,
  };
}

/**
 * Re-derive the identity fields of an already-populated store user from a
 * personal studio that just changed.
 *
 * Used where the studio itself is the news rather than the user: finishing
 * onboarding (the slug step creates the studio) and saving personal-studio
 * settings (a rename or a new avatar). Display name and avatar both follow
 * the studio, so they are re-derived together — updating one without the
 * other is how they drifted apart in the first place.
 * @param user - The current store user.
 * @param ref - The personal studio as it now stands.
 * @returns A new store user carrying the studio's name and avatar.
 */
export function applyPersonalStudio(
  user: CurrentUser,
  ref: PersonalStudioRef,
): CurrentUser {
  return {
    ...user,
    name: deriveDisplayName({ personalStudioName: ref.name, email: user.email }),
    avatarUrl: ref.avatarUrl ?? undefined,
    personalStudio: ref,
  };
}

/**
 * Read the account again and put what comes back in the store.
 *
 * The store's copy is a snapshot of `/auth/me` from whenever the page last
 * booted. Two things change the account after that and neither of them passes
 * through here: a purchase settles server-side some moments after Stripe sends
 * the browser home, and another tab can move the same account. So everywhere
 * that is about to show one of these fields calls this first — the account
 * menu when it opens, the checkout return when it lands.
 *
 * A failed read leaves the store alone. It is a refresh of something already
 * on screen: showing the tier from a minute ago beats replacing the menu with
 * an error because one request did not land.
 * @returns Nothing; the store is where the answer goes.
 */
export async function refreshCurrentUser(): Promise<void> {
  try {
    const fresh = await authApi.me();
    // Only over the account the read was about. Somebody can sign out, or
    // sign in as someone else, while it is out; an answer landing after that
    // would put the previous account back on screen.
    const { user, setUser } = useCurrentUserStore.getState();
    if (user?.id === fresh.id) setUser(toCurrentUser(fresh));
  } catch {
    // Nothing to do here and nothing to say: the fields on screen are the
    // ones from the last successful read, which is what they already were.
  }
}

interface CurrentUserState {
  user: CurrentUser | null;
  role: UserRole;
  loading: boolean;
  bootstrapped: boolean;
  /** The boot ping got no answer about the session, so nobody knows yet whether this browser is signed in. */
  bootFailed: boolean;
  setUser: (user: CurrentUser | null) => void;
  setRole: (role: UserRole) => void;
  setLoading: (loading: boolean) => void;
  setBootstrapped: (bootstrapped: boolean) => void;
  clear: () => void;
  /** The boot ping failed without saying anything about the session. */
  failBoot: () => void;
  /** Ask about the session again; `AuthBootstrap` pings whenever the boot is not done. */
  retryBoot: () => void;
  /**
   * This page signed in: set the user and tell the other pages of the site,
   * whose own account changed with the shared cookie (inner#2399). Reading
   * the account (boot, refresh, settings) uses `setUser`, which tells nobody.
   */
  signIn: (user: CurrentUser) => void;
  /** This page signed out: clear the user and tell the other pages; nothing once the page left its account. */
  signOut: () => void;
}

export const useCurrentUserStore = create<CurrentUserState>()(
  immer((set, get) => ({
    user: null,
    role: null,
    loading: false,
    bootstrapped: false,
    bootFailed: false,
    setUser: (user) =>
      set((s) => {
        s.user = user;
        s.bootFailed = false;
        // The persisted mirror of this fact, read on the next cold load before
        // `/auth/me` can answer (design §6.2, the preload gate).
        rememberSession(user !== null);
        // Errors raised from here on carry the account id and nothing else.
        Sentry.setUser(user === null ? null : { id: user.id });
        // Product analytics names the account the same way (inner#1442 §4.5).
        if (user === null) resetUser();
        else identifyUser({ id: user.id, membershipTier: user.membershipTier, language: getLocale() });
      }),
    setRole: (role) =>
      set((s) => {
        s.role = role;
      }),
    setLoading: (loading) =>
      set((s) => {
        s.loading = loading;
      }),
    setBootstrapped: (bootstrapped) =>
      set((s) => {
        s.bootstrapped = bootstrapped;
      }),
    clear: () =>
      set((s) => {
        s.user = null;
        s.bootFailed = false;
        s.role = null;
        s.loading = false;
        rememberSession(false);
        Sentry.setUser(null);
        resetUser();
        // bootstrapped intentionally preserved — see store docstring.
      }),
    failBoot: () =>
      set((s) => {
        s.bootFailed = true;
      }),
    retryBoot: () =>
      set((s) => {
        s.bootstrapped = false;
        s.bootFailed = false;
      }),
    signIn: (user) => {
      get().setUser(user);
      announceSignedIn({ userId: user.id, email: user.email });
    },
    signOut: () => {
      // A page that left its account, before or while its logout was out,
      // leaves the store to the account dialog, which says what the browser is
      // signed in as now.
      if (readAccountState().kind !== 'matching') return;
      get().clear();
      announceSignedOut();
    },
  })),
);
