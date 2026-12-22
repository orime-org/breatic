// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where an opened file goes, once it is read (inner#2351 design §3.2): at the
 * end of the body, over the whole body, or nowhere. The choice is the user's
 * decision, so an overwrite runs at once; one Cmd/Ctrl+Z takes it back.
 */

import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';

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
 * The choice of where an opened file goes.
 * @param props - The file and what each choice does.
 * @param props.fileName - The read file's name, or null while no file waits.
 * @param props.onCancel - Writes nothing.
 * @param props.onInsert - Writes the file at the end of the body.
 * @param props.onReplace - Writes the file over the whole body.
 * @returns The dialog.
 */
export function DocumentOpenDialog({ fileName, onCancel, onInsert, onReplace }: DocumentOpenDialogProps): React.JSX.Element {
  const t = useTranslation();
  // The dialog fades out after fileName turns null; it keeps the name it showed.
  const [file, setFile] = React.useState(fileName ?? '');
  if (fileName !== null && fileName !== file) setFile(fileName);

  return (
    <Dialog open={fileName !== null} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent data-testid='doc-open-choose' aria-describedby={undefined} onCloseAutoFocus={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle className='wrap-anywhere'>{withNames(t, 'spaces.document.open.chooseTitle', { file })}</DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button variant='outline' onClick={onCancel}>{t('common.cancel')}</Button>
          <Button variant='outline' data-testid='doc-open-replace' onClick={onReplace}>
            {t('spaces.document.open.replace')}
          </Button>
          <Button data-testid='doc-open-insert' onClick={onInsert}>{t('spaces.document.open.insert')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
