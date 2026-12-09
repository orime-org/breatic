// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where an opened file goes, once it is read (inner#2351 design §3.2): at the
 * end of the body, over the whole body after a confirmation that says what it
 * does as the snapshot restore's does, or nowhere.
 */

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
import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { useTranslation } from '@web/i18n/use-translation';

interface DocumentOpenDialogProps {
  /** The read file's name, or null while no file waits. */
  readonly fileName: string | null;
  /** Writes nothing. */
  readonly onCancel: () => void;
  /** Writes the file at the end of the body. */
  readonly onInsert: () => void;
  /** Writes the file over the whole body. */
  readonly onReplace: () => void;
}

/**
 * The choice, and the confirmation an overwrite asks for.
 * @param props - The file and what each choice does.
 * @param props.fileName - The read file's name, or null while no file waits.
 * @param props.onCancel - Writes nothing.
 * @param props.onInsert - Writes the file at the end of the body.
 * @param props.onReplace - Writes the file over the whole body.
 * @returns The dialogs.
 */
export function DocumentOpenDialog({ fileName, onCancel, onInsert, onReplace }: DocumentOpenDialogProps): React.JSX.Element {
  const t = useTranslation();
  const [confirming, setConfirming] = React.useState(false);
  const file = fileName ?? '';

  /** Ends the choice without writing. */
  const cancel = (): void => {
    setConfirming(false);
    onCancel();
  };

  return (
    <>
      <Dialog open={fileName !== null && !confirming} onOpenChange={(open) => { if (!open) cancel(); }}>
        <DialogContent data-testid='doc-open-choose' aria-describedby={undefined} onCloseAutoFocus={(event) => event.preventDefault()}>
          <DialogHeader>
            <DialogTitle className='truncate'>{t('spaces.document.open.chooseTitle', { file })}</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button variant='outline' onClick={cancel}>{t('common.cancel')}</Button>
            <Button variant='outline' data-testid='doc-open-replace' onClick={() => setConfirming(true)}>
              {t('spaces.document.open.replace')}
            </Button>
            <Button data-testid='doc-open-insert' onClick={onInsert}>{t('spaces.document.open.insert')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={fileName !== null && confirming} onOpenChange={(open) => { if (!open) cancel(); }}>
        <AlertDialogContent data-testid='doc-open-replace-dialog' onCloseAutoFocus={(event) => event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('spaces.document.open.replaceTitle')}</AlertDialogTitle>
            <AlertDialogDescription className='wrap-anywhere'>{t('spaces.document.open.replaceBody', { file })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              data-testid='doc-open-replace-confirm'
              onClick={() => {
                setConfirming(false);
                onReplace();
              }}
            >
              {t('spaces.document.open.replaceConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
