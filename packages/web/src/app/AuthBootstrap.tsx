// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import React from 'react';

import { authApi } from '@web/data/api/auth';
import { ApiException } from '@web/data/api/types';
import { changeLocale } from '@web/i18n/locale-bootstrap';
// The store's own module, not the `@web/stores` barrel. `App` mounts this
// file above the router and the route table imports `ProtectedRoute`
// statically, so both land in the chunk every user downloads — and the
// barrel would put the canvas, project and toast stores in there with them.
import {
  toCurrentUser,
  useCurrentUserStore,
} from '@web/stores/current-user';

interface AuthBootstrapProps {
  children: React.ReactNode;
}

/**
 * AuthBootstrap — on mount, pings `/auth/me` to check whether the
 * httpOnly session cookie corresponds to a valid session
 * and, if so, populates `useCurrentUserStore`. Either way, flips
 * `bootstrapped=true` so ProtectedRoute knows the boot ping has
 * completed and can decide between rendering the protected page,
 * bouncing to `/login` and, when the ping got no answer about the
 * session (`bootFailed`), offering a retry.
 *
 * Lives outside `<RouterProvider>` so the single boot fetch runs
 * once per app load (StrictMode double-mount is guarded by the
 * `cancelled` flag) instead of restarting on every route change;
 * `retryBoot`, which puts `bootstrapped` back to false, runs it again.
 *
 * Renders `children` unconditionally — the loading shell is not
 * this component's concern; ProtectedRoute owns it. That split lets
 * public routes (`/login`, `/register`, etc.) mount without waiting
 * on the ping, which would otherwise add a hundreds-of-ms flash to
 * every cold-start visit to the auth pages.
 * @param root0 - The component props.
 * @param root0.children - The subtree rendered unconditionally beneath the boot ping.
 * @returns The `children` subtree, rendered while the `/auth/me` boot ping runs.
 */
export default function AuthBootstrap({
  children,
}: AuthBootstrapProps): React.ReactElement {
  const setUser = useCurrentUserStore((s) => s.setUser);
  const setBootstrapped = useCurrentUserStore((s) => s.setBootstrapped);
  const clear = useCurrentUserStore((s) => s.clear);
  const failBoot = useCurrentUserStore((s) => s.failBoot);
  const bootstrapped = useCurrentUserStore((s) => s.bootstrapped);

  React.useEffect(() => {
    if (bootstrapped) return undefined;
    let cancelled = false;
    authApi
      .me()
      // Both branches answer about the session this ping was sent with, and a
      // sign-in that completed while it was out makes that answer stale — on a
      // slow link that ordering is reachable either way. A user signed in as
      // someone else would be signed out by a 401 about the session they no
      // longer have, or renamed to the previous account by a 200 about it
      // while every request carries the new cookie. So both speak only when
      // nobody has spoken first, and `clear()` also clears the persisted
      // mirror the next cold load reads (design §6.2, the preload gate).
      .then((u) => {
        if (cancelled) return;
        if (useCurrentUserStore.getState().user === null) {
          setUser(toCurrentUser(u));
          void changeLocale(u.locale);
        }
      })
      // Only a 401 says this browser is not signed in. A server that is
      // restarting, a lost connection or a timeout says nothing about the
      // session, so the page keeps its address and offers a retry.
      .catch((err: unknown) => {
        if (cancelled) return;
        if (useCurrentUserStore.getState().user !== null) return;
        if (err instanceof ApiException && err.status === 401) clear();
        else failBoot();
      })
      .finally(() => {
        if (cancelled) return;
        setBootstrapped(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrapped, setUser, setBootstrapped, clear, failBoot]);

  return <>{children}</>;
}
