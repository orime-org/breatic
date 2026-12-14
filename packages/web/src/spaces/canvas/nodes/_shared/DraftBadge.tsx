// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The badge a video node showing a Seedance 2.5 draft carries beside its size (inner#2410): how many days its final can
 * still be made, or that it can no longer be. Pressed, it opens the node's generation panel, where the final is made;
 * for someone who may only view or comment it is text alone.
 */

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DraftInfo } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useCanvasContext, useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { draftDaysLeft } from '@web/spaces/canvas/draft-days';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';

/**
 * The badge.
 * @param root0 - Props.
 * @param root0.draft - The draft the node shows.
 * @param root0.selected - Whether the node is selected, which brightens it as it does the size beside it.
 * @returns The badge, or null until the catalog says how long a draft lasts.
 */
export const DraftBadge = React.memo(function DraftBadge({ draft, selected = false }: { draft: DraftInfo; selected?: boolean }): React.JSX.Element | null {
  const t = useTranslation();
  const nodeId = React.useContext(NodeIdContext);
  const { readOnly } = useCanvasContext();
  const openGeneratePanel = useCanvasSession((s) => s.openGeneratePanel);
  const validDays = useQuery(modelCatalogQuery()).data?.draft_valid_days;
  const onOpen = React.useCallback(() => {
    if (nodeId !== null) openGeneratePanel(nodeId, 'video');
  }, [nodeId, openGeneratePanel]);
  if (validDays === undefined) return null;
  const left = draftDaysLeft(draft, validDays, Date.now());
  const text = left === 0 ? t('canvas.generatePanel.draft.badgeExpired') : t('canvas.generatePanel.draft.badge', { days: left });
  if (readOnly) {
    return (
      <span data-testid='draft-badge' className={cn('whitespace-nowrap px-1 text-xs', selected ? 'text-foreground' : 'text-muted-foreground')}>
        {text}
      </span>
    );
  }
  return (
    <Button
      type='button'
      variant={null}
      size={null}
      data-testid='draft-badge'
      onClick={onOpen}
      className={cn(
        'nodrag whitespace-nowrap rounded-chrome-sm px-1 text-xs transition-colors hover-enabled:bg-accent',
        selected ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      {text}
    </Button>
  );
});
