// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What stands in the place of a part of the scene editor whose code cannot be fetched (inner#2214). */

import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';

/**
 * Says the properties did not load, in their place.
 * @returns The sentence.
 */
export function SceneInspectorUnavailable(): React.JSX.Element {
  return <p className='p-4 text-sm text-muted-foreground'>{useTranslation()('common.partUnavailable')}</p>;
}

/**
 * Says importing did not load each time Import is pressed, and lets go of the overlay the dialog would hold.
 * @param props - The dialog's switch.
 * @param props.open - Whether Import was pressed.
 * @param props.onOpenChange - Closes it.
 * @returns Nothing.
 */
export function SceneModelImportUnavailable({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }): null {
  const t = useTranslation();
  React.useEffect(() => {
    if (!open) return;
    toast.error(t('spaces.threeD.importModel.unavailable'));
    onOpenChange(false);
  }, [open, onOpenChange, t]);
  return null;
}
