// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';

/**
 * Says over the preview that the handles of the selected layer did not load (inner#2214); the side panel's fields still move it.
 * @returns The note.
 */
export function TimelineLayerHandlesUnavailable(): React.JSX.Element {
  return <p data-testid='timeline-handles-unavailable' className='pointer-events-none absolute inset-s-3 bottom-3 rounded-chrome border border-border bg-background px-2 py-1 text-xs text-foreground'>
    {useTranslation()('common.partUnavailable')}
  </p>;
}
