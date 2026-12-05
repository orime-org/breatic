// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Deletes refused over the ceiling on a 10 MiB body (helpers/space-size-perf.ts). */

import { describe, expect, it, vi } from 'vitest';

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
  COPY,
  DOCUMENT_NAME,
  backspaceChar,
  capture,
  clearToasts,
  enterState,
  expectUntouched,
  expectWarnings,
  flush,
  select,
} from '@web/features/collab-editor/__tests__/helpers/space-editor-harness';
import {
  TEN_MINUTES,
  openBig,
  charPos,
  registerSizePerfHooks,
} from '@web/features/collab-editor/__tests__/helpers/space-size-perf';

registerSizePerfHooks();

describe('21.4 timings on a 10 MiB body', () => {
  it('PF-03: BIG(16000) over the ceiling, five one-character Backspaces: each refused with the over-ceiling toast, nothing written, no planning', async () => {
    const body = openBig(16000);
    enterState(DOCUMENT_NAME, 'O');
    for (const offset of [50, 40, 30, 20, 10]) {
      clearToasts();
      select(body.view, charPos(body, 0, offset));
      const cap = capture(body.doc);
      backspaceChar(body.view);
      await flush();
      expectUntouched(body.doc, cap);
      expectWarnings(COPY.T_OVER);
      cap.stop();
    }
    expect(vi.mocked(planSpaceDelete)).toHaveBeenCalledTimes(0);
  }, TEN_MINUTES);
});
