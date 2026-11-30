// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { getLocale } from '@breatic/shared';
import { ExternalLink } from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@web/components/ui/alert-dialog';
import { Button, buttonVariants } from '@web/components/ui/button';
import { useStaleRelease } from '@web/data/deployment/stale-release';
import { useAppUpdate } from '@web/data/deployment/use-app-update';
import type { ConnectionStatus } from '@web/data/yjs/use-socket';
import { changelogUrl } from '@web/lib/official-home';
import { useTranslation } from '@web/i18n/use-translation';
import { reloadForUpdate, useUpdatePending } from '@web/stores/reload-for-update';
import { useSpaceOperationsStore } from '@web/stores/space-operations';

/**
 * A new release, offered while this page still works: the dialog opens by
 * itself unless this release was postponed in the tab session. The top-bar
 * notice stays until the page reloads. Connection errors take precedence,
 * and the forced dialog of an out-of-date page replaces it.
 * @param props - The notice's inputs.
 * @param props.status - The collaboration connection's state.
 * @returns The notice, or nothing when there is no release to offer.
 */
export const ProjectUpdateNotice = React.memo(function ProjectUpdateNotice({
  status,
}: { status: ConnectionStatus }): React.JSX.Element | null {
  const { version, releaseVersion, autoOpen, dismiss } = useAppUpdate();
  const stale = useStaleRelease();
  if (!version || stale || status === 'disconnected' || status === 'authFailed') return null;
  return <UpdateNotice key={version} releaseVersion={releaseVersion} autoOpen={autoOpen} onPostpone={dismiss} />;
});

/**
 * The top-bar notice and the dialog it opens, for one release.
 * @param props - The notice's inputs.
 * @param props.releaseVersion - The target manifest's display version.
 * @param props.autoOpen - Open the dialog on mount; false for a postponed release.
 * @param props.onPostpone - Stop opening this release by itself in this tab.
 * @returns The notice and its dialog.
 */
function UpdateNotice({
  releaseVersion,
  autoOpen,
  onPostpone,
}: { releaseVersion: string | null; autoOpen: boolean; onPostpone: () => void }): React.JSX.Element {
  const t = useTranslation();
  const busy = useSpaceOperationsStore((state) => state.hasAnyOperations());
  const updating = useUpdatePending();
  const [open, setOpen] = React.useState(autoOpen);
  /**
   * Hold focus on the dialog itself: it opens without being asked, and Radix
   * would otherwise focus Later and draw its ring as if it were the pick.
   * @param event - Radix's auto-focus event.
   */
  const focusDialog = React.useCallback((event: Event): void => {
    event.preventDefault();
    (event.currentTarget as HTMLElement).focus();
  }, []);
  const onOpenChange = React.useCallback((next: boolean): void => {
    // Closing is Later or Escape; Update keeps the dialog open.
    if (!next) onPostpone();
    setOpen(next);
  }, [onPostpone]);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogTrigger asChild>
        <Button variant='outline' size='sm' className='shrink-0 gap-1.5' data-testid='project-update-trigger'>
          <span className='size-1.5 rounded-full bg-status-info' aria-hidden />
          {t('project.update.available')}
        </Button>
      </AlertDialogTrigger>
      {/* The dialog holds focus only to keep it off Later; the browser's outline
          on it would cover the border, and the buttons keep their own ring. */}
      <AlertDialogContent tabIndex={-1} onOpenAutoFocus={focusDialog} className='outline-none'>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('project.update.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(busy ? 'project.update.busy' : 'project.update.description')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <a
          href={changelogUrl(getLocale(), releaseVersion)}
          target='_blank'
          rel='noopener noreferrer'
          className='inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground'
        >
          {t('project.update.changelog')}
          <ExternalLink className='size-3.5' aria-hidden='true' />
        </a>
        <AlertDialogFooter>
          {/* The solid button is the one the text recommends: waiting, while an operation runs. */}
          <AlertDialogCancel className={busy ? buttonVariants() : undefined}>
            {t('project.update.later')}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={busy ? 'outline' : undefined}
            loading={updating}
            data-testid='project-update-refresh'
            onClick={(event) => {
              // Held open: the leave prompt may be cancelled, and the choice
              // has to still be in reach when it is.
              event.preventDefault();
              reloadForUpdate();
            }}
          >
            {t('project.update.refresh')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
