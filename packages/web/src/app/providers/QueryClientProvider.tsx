// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { QueryClientProvider as RqProvider } from '@tanstack/react-query';
import * as React from 'react';

import { AppQueryClient } from '@web/app/providers/app-query-client';
import { ApiException } from '@web/data/api/types';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * Global TanStack Query client.
 *
 * Defaults tuned for an SPA backed by REST + Yjs:
 *   - 30s stale time — most lists / details are fine for half a minute
 *     before re-fetching (Yjs handles real-time canvas state separately).
 *   - 3 retries on transient failures; skip retry on 4xx (caller error).
 *   - Throw on 401 (caller decides whether to logout / redirect).
 */
const client = new AppQueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (failureCount, error) => {
        if (error instanceof ApiException && error.status >= 400 && error.status < 500) {
          return false;
        }
        return failureCount < 3;
      },
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * Empties the cache whenever the signed-in account changes.
 *
 * A query key names what was asked for, never who asked, and signing out
 * ends a session without touching the cache — so on this browser the next
 * account reads the previous one's answers, for as long as the stale time
 * above says those answers are fresh. Scoping the whole cache to the account
 * makes that unreachable; keying each query by the account would instead be a
 * list every future query has to remember to join.
 *
 * Only a change AWAY from a signed-in account clears. The first account of a
 * page load arrives as a change from nobody, and the cache it would drop is
 * the one that same boot just filled.
 * @param onChange - Called once per change, with the account being left.
 */
function useAccountChange(onChange: () => void): void {
  const accountId = useCurrentUserStore((s) => s.user?.id ?? null);
  const signedInAs = React.useRef(accountId);
  React.useEffect(() => {
    const before = signedInAs.current;
    signedInAs.current = accountId;
    if (before !== null && before !== accountId) {
      onChange();
    }
  }, [accountId, onChange]);
}

/**
 * Provides the shared TanStack Query `client` to the subtree.
 * @param root0 - The component props.
 * @param root0.children - The subtree that gains access to the query client.
 * @returns The `children` wrapped in the TanStack Query provider.
 */
export function QueryClientProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  useAccountChange(
    React.useCallback(() => {
      client.clear();
    }, []),
  );
  return <RqProvider client={client}>{children}</RqProvider>;
}

/** Exposed for test fixtures that need to seed cache or invalidate keys. */
export const queryClient = client;
