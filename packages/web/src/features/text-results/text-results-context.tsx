// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { TextToolRunDetail } from '@breatic/shared';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';

/** Both entrances select a scope on the same Project-owned record session. */
export type TextResultScope = { readonly kind: 'project' } | { readonly kind: 'document'; readonly spaceId: string };

/** A current Document owns live target coordinates; the Project keeps no old selection. */
export interface TextResultDocumentAdapter {
  readonly spaceId: string;
  canWrite(): boolean;
  bind(run: TextToolRunDetail): 'cursor' | 'range' | null;
  targetKind(): 'cursor' | 'range' | null;
  clear(): void;
  apply(run: TextToolRunDetail, how: 'insert' | 'replace'): Promise<boolean>;
}

/** The narrow bridge between a Project's one record controller and its Documents. */
export interface TextResultsContextValue {
  open(scope: TextResultScope): void;
  registerDocument(adapter: TextResultDocumentAdapter): () => void;
  clearTarget(): void;
}

export const TextResultsContext = React.createContext<TextResultsContextValue | null>(null);

/**
 * Reach this Project's one controller without adding a second list to a Space.
 * @returns The controller, or null outside a Project.
 */
export function useTextResults(): TextResultsContextValue | null { return React.useContext(TextResultsContext); }

/**
 * Open all of the current person's Project records even without a Document.
 * @returns The toolbar entry, or nothing outside a Project.
 */
export function TextResultsOpenButton(): React.JSX.Element | null {
  const controller = useTextResults();
  const t = useTranslation();
  const open = React.useCallback((): void => { controller?.open({ kind: 'project' }); }, [controller]);
  return controller === null ? null : <Button variant='outline' size='sm' onClick={open} data-testid='project-text-records'>{t('spaces.document.records.projectEntry')}</Button>;
}
