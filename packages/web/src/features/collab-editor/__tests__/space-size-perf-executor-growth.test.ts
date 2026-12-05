// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** How the executor's own work for a select-all delete grows with the body (helpers/space-size-perf.ts). */

import { describe, expect, it, vi } from 'vitest';
import type * as Y from 'yjs';

vi.mock('@web/features/collab-editor/space-delete-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof Executor>();
  return { ...actual, planSpaceDelete: vi.fn(actual.planSpaceDelete) };
});
vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import type * as Executor from '@web/features/collab-editor/space-delete-executor';
import { planSpaceDelete } from '@web/features/collab-editor/space-delete-executor';
import {
  DOCUMENT_NAME,
  capture,
  enterState,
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
  it('PF-04: the executor\'s own work for a full select-all delete grows at most 8 times from BIG(4000) to BIG(16000)', async () => {
    /**
     * Times the executor's planning and Yjs write for a full select-all
     * delete on BIG(n). The editor's DOM update is left out: jsdom rebuilds a
     * parent's live childNodes list on every removal, which makes removing
     * many blocks quadratic there and not in a browser (the warning path, which
     * never reaches the executor, grows the same way).
     * @param n - Blocks.
     * @returns Milliseconds.
     */
    const { planSpaceDelete: actualPlan } = await vi.importActual<typeof Executor>('@web/features/collab-editor/space-delete-executor');
    const measure = async (n: number): Promise<number> => {
      const body = openBig(n);
      enterState(DOCUMENT_NAME, 'F');
      select(body.view, charPos(body, 0, 1));
      let planMs = 0;
      vi.mocked(planSpaceDelete).mockImplementation((...args) => {
        const start = performance.now();
        const plan = actualPlan(...args);
        planMs += performance.now() - start;
        return plan;
      });
      let writeStart = 0;
      let writeMs = 0;
      const onBefore = (tr: Y.Transaction): void => { if (tr.local) writeStart = performance.now(); };
      const onAfter = (tr: Y.Transaction): void => { if (tr.local) writeMs += performance.now() - writeStart; };
      body.doc.on('beforeTransaction', onBefore);
      body.doc.on('afterTransaction', onAfter);
      const cap = capture(body.doc);
      await timed(() => { selectAllAndDelete(body); });
      body.doc.off('beforeTransaction', onBefore);
      body.doc.off('afterTransaction', onAfter);
      vi.mocked(planSpaceDelete).mockImplementation(actualPlan);
      expect(cap.updates).toHaveLength(1);
      expect(cap.shape()).toBe('R');
      cap.stop();
      closeBody();
      return planMs + writeMs;
    };
    const runs = async (n: number): Promise<number[]> => [await measure(n), await measure(n), await measure(n)];
    const small = fastest(await runs(4000));
    const large = fastest(await runs(16000));
    expect(large).toBeLessThanOrEqual(8 * small);
  }, TEN_MINUTES);
});
