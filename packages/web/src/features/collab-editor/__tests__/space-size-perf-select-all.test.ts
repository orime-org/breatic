// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Timing of a select-all delete on a 10 MiB body (helpers/space-size-perf.ts). */

import { describe, expect, it, vi } from 'vitest';

vi.mock('@web/features/collab-editor/space-delete-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof Executor>();
  return { ...actual, planSpaceDelete: vi.fn(actual.planSpaceDelete) };
});
vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import type * as Executor from '@web/features/collab-editor/space-delete-executor';
import {
  DOCUMENT_NAME,
  capture,
  enterState,
  expectWarnings,
  rows,
  select,
  selectAllAndDelete,
} from '@web/features/collab-editor/__tests__/helpers/space-editor-harness';
import {
  TEN_MINUTES,
  openBig,
  timed,
  fastest,
  charPos,
  closeBody,
  registerSizePerfHooks,
} from '@web/features/collab-editor/__tests__/helpers/space-size-perf';

registerSizePerfHooks();

describe('21.4 timings on a 10 MiB body', () => {
  it('PF-02: BIG(16000), select all and Backspace: fastest full at most 2 times fastest warning; one update, R, the X-06 result', async () => {
    const warning: number[] = [];
    const full: number[] = [];
    // Each measurement deletes a body opened for it, so every run starts from
    // BIG(16000) and at most one body is open at a time.
    for (let run = 0; run < 3; run++) {
      const warned = openBig(16000);
      enterState(DOCUMENT_NAME, 'W');
      warning.push(await timed(() => { selectAllAndDelete(warned); }));
      closeBody();
      const body = openBig(16000);
      enterState(DOCUMENT_NAME, 'F');
      select(body.view, charPos(body, 0, 1));
      const cap = capture(body.doc);
      full.push(await timed(() => { selectAllAndDelete(body); }));
      expect(cap.updates).toHaveLength(1);
      expect(cap.shape()).toBe('R');
      expect(rows(body.view.state.doc)).toEqual([['paragraph', '']]);
      cap.stop();
      expectWarnings();
      closeBody();
    }
    expect(fastest(full)).toBeLessThanOrEqual(2 * fastest(warning));
  }, TEN_MINUTES);
});
