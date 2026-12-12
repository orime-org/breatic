// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import {
  planAnnotationOpen,
  readAnnotationOpen,
  useAnnotationOpenStore,
  type AnnotationOpenRequest,
} from '@web/features/annotation-mentions/annotation-open';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';

/**
 * Opens the annotation a bell notice points at (inner#2342). The notice arrives in the navigation state; it is taken
 * off the history entry at once, so going back and forth does not open it again. Once the Space list has synced, a
 * Space that is gone is said to be gone; a live one is opened and the target left for it to take.
 * @param spaces - The Project's Spaces.
 * @param open - Opens a Space and brings it to the front.
 * @param ready - Whether the Space list has synced.
 * @throws {never} Never.
 */
export function useAnnotationOpenRouting(spaces: readonly ProjectSpace[], open: (spaceId: string) => void, ready: boolean): void {
  const location = useLocation();
  const navigate = useNavigate();
  const t = useTranslation();
  const [pending, setPending] = React.useState<AnnotationOpenRequest | null>(null);

  React.useEffect(() => {
    const request = readAnnotationOpen(location.state);
    if (request === null) return;
    setPending(request);
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
  }, [location, navigate]);

  React.useEffect(() => {
    if (!ready || pending === null) return;
    setPending(null);
    const plan = planAnnotationOpen(pending, new Set(spaces.map((space) => space.id)));
    if (plan.kind === 'space-gone') {
      toast.warning(t('annotation.mention.spaceGone'));
      return;
    }
    useAnnotationOpenStore.getState().request({ spaceId: plan.spaceId, target: plan.target });
    open(plan.spaceId);
  }, [ready, pending, spaces, open, t]);
}
