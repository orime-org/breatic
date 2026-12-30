// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { tellTierLimit } from '@web/data/tier-limit/tier-limit-prompt';
import { withTierLimits } from '@web/data/tier-limit/tier-room';
import type { StudioOption } from '@web/pages/studio/container/dialogs/StudioSelectField';

/** What the New Project dialog is given, and the press that opens it. */
export interface NewProjectEntry {
  /** The entry was pressed. */
  press: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The studios to choose from, the full ones marked. */
  studios: readonly StudioOption[];
  /** The studio chosen as the dialog opens: the usual default, or the first with room when that one is full. */
  defaultStudioId: string | undefined;
}

/**
 * The New Project entries (inner#1040): a press reads which studios are full, then opens the dialog with those rows
 * unavailable, or the prompt when nothing can be created. From a studio's own page only that studio decides; from
 * anywhere else all of them have to be full.
 * @param creatable - The studios the user may create in.
 * @param usual - The studio chosen while it has room.
 * @param here - The studio whose page the entry is on, if any.
 * @returns The dialog's props and the press.
 */
export function useNewProjectEntry(creatable: readonly StudioOption[], usual: string | undefined, here?: string): NewProjectEntry {
  const [open, setOpen] = React.useState(false);
  const [full, setFull] = React.useState<ReadonlySet<string | undefined>>(new Set());
  const press = React.useCallback((): void => {
    void withTierLimits({ limit: 'projects' }, (reached) => {
      const ids = new Set(reached.map(({ studioId }) => studioId));
      const refusal = here !== undefined
        ? reached.find(({ studioId }) => studioId === here)
        : creatable.length > 0 && creatable.every(({ id }) => ids.has(id)) ? reached.find(({ studioId }) => studioId === usual) ?? reached[0] : undefined;
      if (refusal !== undefined) {
        tellTierLimit(refusal, { everyStudio: here === undefined && creatable.length > 1 });
        return;
      }
      setFull(ids);
      setOpen(true);
    });
  }, [creatable, usual, here]);
  const studios = React.useMemo(() => creatable.map((studio) => ({ ...studio, full: full.has(studio.id) })), [creatable, full]);
  const defaultStudioId = usual !== undefined && !full.has(usual) ? usual : studios.find((studio) => !studio.full)?.id;
  return { press, open, setOpen, studios, defaultStudioId };
}
