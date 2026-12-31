// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { authApi } from '@web/data/api/auth';
import { accountCheckRequest } from '@web/data/api/request';
import { onAccountMessage } from '@web/data/session/account-channel';
import { applyAccountEvent, recheckAccount } from '@web/data/session/account-switch';
import { onSessionEnded, readSessionEnded } from '@web/data/session/session-ended';
import { getDesktopBridge } from '@web/lib/desktop-bridge';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * Keeps a signed-in page checking which account it still runs as
 * (inner#2399 design §5.1).
 *
 * The session cookie is shared by every page of the browser. Another page of
 * the site says when it signs in or out; collab says when this page's session
 * ended, which reaches pages on other sites too; and every return to the page
 * (visible again, focused, back from the back/forward cache) asks `/auth/me` before
 * anything else the page sends. Nothing is listened to while nobody is signed
 * in: this page's own sign-in happens there, and it is not a switch.
 * @returns Nothing visible.
 */
export function AccountWatcher(): null {
  const user = useCurrentUserStore((s) => s.user);
  const userId = user?.id;
  // Whether anyone is signed in is known only once the boot ping has answered.
  const known = useCurrentUserStore((s) => s.bootstrapped && !s.bootFailed);

  // The desktop client runs local Agents for whoever is signed in (inner#2487).
  React.useEffect(() => {
    if (known) void getDesktopBridge()?.localAgents?.signedIn(userId ?? null);
  }, [known, userId]);

  React.useEffect(() => {
    if (userId === undefined) return;
    /** Ask which account the cookie names now, holding this page's requests meanwhile. */
    const recheck = (): void => {
      void recheckAccount({
        userId,
        sessionEnded: readSessionEnded,
        ask: () => authApi.me(accountCheckRequest()),
      });
    };
    /** Recheck when the page comes back into view, not when it leaves it. */
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') recheck();
    };
    /**
     * Recheck when the page comes back from the back/forward cache, not on an ordinary load.
     * @param event - The page transition.
     */
    const onPageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) recheck();
    };
    const stopMessages = onAccountMessage((message) => {
      if (message.type === 'signed-out') applyAccountEvent({ kind: 'signed-out' });
      else if (message.userId === userId) applyAccountEvent({ kind: 'same-signed-in' });
      else applyAccountEvent({ kind: 'other-signed-in', email: message.email });
    });
    const stopSessionEnded = onSessionEnded(recheck);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', recheck);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      stopMessages();
      stopSessionEnded();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', recheck);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [userId]);

  return null;
}
