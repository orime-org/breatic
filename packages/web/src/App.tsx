// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { DirectionProvider } from '@radix-ui/react-direction';
import type * as React from 'react';

import { AppRouter } from '@web/app/AppRouter';
import AuthBootstrap from '@web/app/AuthBootstrap';
import { useInterfaceDirection } from '@web/components/DirectionRegion';
import { LoadingScreenHost } from '@web/components/LoadingScreen';
import { StaleReleaseDialog } from '@web/app/StaleReleaseDialog';
import { AccountSwitchDialog } from '@web/app/AccountSwitchDialog';
import { AccountWatcher } from '@web/app/AccountWatcher';
import { Toaster } from '@web/components/ui/sonner';
import { DownloadPanel } from '@web/features/desktop-downloads/DownloadPanel';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { QueryClientProvider } from '@web/app/providers/QueryClientProvider';
import { router } from '@web/app/routes';

/**
 * App root — providers stack (outer to inner):
 *   DirectionProvider (the interface language's direction, for Radix)
 *     → QueryClientProvider (TanStack Query)
 *       → TooltipProvider (Radix tooltip context)
 *         → AuthBootstrap (pings /auth/me once, populates useCurrentUserStore)
 *           → AppRouter (the data router; the one shared loading screen is a
 *             route inside it, see `LoadingBoundary.tsx`)
 *
 * `AppRouter` sits inside `AuthBootstrap` so the boot ping and the toast
 * surface both stay mounted while a route's chunk is on the wire.
 *
 * Authentication is cookie-based since 2026-05-26 — there is no
 * dev-user injection on mount. AuthBootstrap fires the single
 * `/auth/me` ping that converts the httpOnly session cookie into a
 * populated `useCurrentUserStore.user`; ProtectedRoute (wired in
 * `routes.tsx`) bounces unauthenticated visitors of protected pages
 * to `/login` once the boot ping completes.
 *
 * Future providers (Theme / Yjs context / I18n) layer around the same
 * shell as needed.
 * @returns The full provider stack wrapping the data router and toast surface.
 */
export default function App(): React.JSX.Element {
  const direction = useInterfaceDirection();
  return (
    <DirectionProvider dir={direction}>
      <QueryClientProvider>
        <TooltipProvider delayDuration={100}>
          <AuthBootstrap>
            <AppRouter router={router} />
            <LoadingScreenHost />
            <StaleReleaseDialog />
            <AccountWatcher />
            <AccountSwitchDialog />
            {/* Toast surface mounts at the top-center of the viewport so
                critical / interaction-blocking messages (lock notice,
                RPC failures, rename refusals) sit in the user's primary
                sight line — the bottom-right corner was easy to miss
                during canvas-focused work (2026-05-25 user spec).
                `duration={3000}` shortens the sonner default (4000ms)
                because top-center toasts hover over the user's primary
                content; 3s is long enough to read a short message and
                short enough not to linger on the canvas.
                No `closeButton` — top-center toasts auto-dismiss; the X
                in the corner only added clutter without helping.
                No `richColors`: type is signalled by a colored start border +
                icon (design B), styled by `data-type` in index.css using the
                design status tokens — a quieter accent than sonner's full-color
                fill, and consistent with the app's status palette.
                `expand`: every toast stays open on a row of its own. Each toast
                is as wide as its text, and sonner's collapsed stack assumes one
                width — older, wider toasts showed past the newest as empty
                edges. Sonner shows three at a time; a fourth hides the oldest. */}
            <Toaster dir={direction} position='top-center' duration={3000} expand />
            <DownloadPanel />
          </AuthBootstrap>
        </TooltipProvider>
      </QueryClientProvider>
    </DirectionProvider>
  );
}
