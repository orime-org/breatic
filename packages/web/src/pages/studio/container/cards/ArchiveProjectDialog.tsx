// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@web/components/ui/alert-dialog';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';

interface ArchiveProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The project's name, quoted in the question. */
  name: string;
  /** Called when the archive is confirmed; the dialog stays open, the caller closes it on success. */
  onConfirm: () => void;
  /** True while the archive request is in flight. */
  pending: boolean;
}

/**
 * Confirm before archiving: archiving disconnects whoever is editing, so it is
 * asked once rather than done on the menu click.
 * @param props - Open state, the project name and the confirm callback.
 * @param props.open - Whether the dialog is shown.
 * @param props.onOpenChange - Called when the dialog asks to open or close.
 * @param props.name - The project's name.
 * @param props.onConfirm - Called when the archive is confirmed.
 * @param props.pending - Whether the archive request is in flight.
 * @returns The confirmation dialog.
 */
export function ArchiveProjectDialog({
  open,
  onOpenChange,
  name,
  onConfirm,
  pending,
}: ArchiveProjectDialogProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid='archive-project-dialog'>
        <AlertDialogHeader>
          <AlertDialogTitle>{withNames(t, 'studio.container.card.archiveTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('studio.container.card.archiveBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('studio.container.card.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            loading={pending}
            onClick={(event) => {
              // Stay open while the archive is out; a failure toasts and
              // leaves this to press again.
              event.preventDefault();
              onConfirm();
            }}
          >
            {t('studio.container.card.archive')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
