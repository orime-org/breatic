// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.6 `expandLayout` row (§10.5 geometry row): the expansion layout lives once, in shared,
 * where video expand admission and the panel read it; web's `expand-frame.ts` re-exports it rather than keeping a second
 * copy that drifts (main's copy lacks the `|| 0` that keeps an unpadded side at 0 rather than -0).
 */

import { describe, expect, it } from 'vitest';
import { expandLayout as sharedExpandLayout, isExpanded as sharedIsExpanded } from '@breatic/shared/mini-tools';
import { expandLayout, isExpanded, UNIT_FRAME } from '@web/spaces/canvas/mini-tool/expand-frame';

describe('expand-frame re-exports the shared expansion layout', () => {
  it('is the very function shared exports, for the layout and for isExpanded', () => {
    expect(expandLayout).toBe(sharedExpandLayout);
    expect(isExpanded).toBe(sharedIsExpanded);
  });

  it('lays an unexpanded source at 0, never -0', () => {
    const layout = expandLayout(UNIT_FRAME, { width: 3, height: 3 });
    expect(Object.is(layout.sourceX, 0)).toBe(true);
    expect(Object.is(layout.sourceY, 0)).toBe(true);
    expect(layout).toEqual({ width: 3, height: 3, sourceX: 0, sourceY: 0 });
  });
});
