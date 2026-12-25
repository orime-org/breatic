// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@web/components/ui/alert-dialog';
import { useAccountState } from '@web/data/session/account-switch';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { reloadForUpdate, useUpdatePending } from '@web/stores/reload-for-update';

/**
 * The page no longer runs as the account it shows, because another window of
 * the browser signed in or out (inner#2399). It covers the page with one way
 * on, a reload: as the account now signed in, with the unsent Agent draft
 * when the same account signed in again, or to the sign-in page once nobody
 * is signed in. Escape and the backdrop do not close it.
 * @returns The dialog, open once the page left its account.
 */
export function AccountSwitchDialog(): React.JSX.Element | null {
  const t = useTranslation();
  const state = useAccountState();
  const updating = useUpdatePending();
  const [reloading, setReloading] = React.useState(false);
  // The browser's leave prompt can keep the page; the next press or key then
  // counts as giving up on that reload, as `reload-for-update` does for Update.
  React.useEffect(() => {
    if (!reloading) return;
    /**
     * Forget the reload the leave prompt cancelled.
     * @returns Nothing.
     */
    const keptPage = (): void => setReloading(false);
    window.addEventListener('pointerdown', keptPage, true);
    window.addEventListener('keydown', keptPage, true);
    return () => {
      window.removeEventListener('pointerdown', keptPage, true);
      window.removeEventListener('keydown', keptPage, true);
    };
  }, [reloading]);
  if (state.kind === 'matching') return null;
  const key = `app.accountSwitch.${state.kind}` as const;
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`${key}.title`)}</AlertDialogTitle>
          {/* Balanced so the closing instruction is not left as one word on a line;
              an address of any length breaks inside the dialog, and Japanese and
              Korean break between phrases. */}
          <AlertDialogDescription className='text-balance wrap-anywhere [word-break:auto-phrase] [&:lang(ko)]:break-keep'>
            {state.kind === 'switched' ? withNames(t, `${key}.description`, { email: state.email }) : t(`${key}.description`)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction
            loading={state.kind === 'reSignedIn' ? updating : reloading}
            data-testid='account-switch-action'
            onClick={(event) => {
              // Held open: the page stays covered until the next one replaces it.
              event.preventDefault();
              if (state.kind === 'reSignedIn') {
                reloadForUpdate();
                return;
              }
              // Signed out, the reload lands on the sign-in page and comes back here after.
              setReloading(true);
              window.location.reload();
            }}
          >
            {t(`${key}.action`)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
