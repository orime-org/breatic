// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Timings of one-character, empty-block and cross-block deletes on a 10 MiB body (helpers/space-size-perf.ts). */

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
  DOCUMENT_NAME,
  backspaceChar,
  capture,
  caretIntoEmpty,
  enterState,
  expectBodyInStep,
  expectWarnings,
  nodesOf,
  press,
  select,
} from '@web/features/collab-editor/__tests__/helpers/space-editor-harness';
import {
  TEN_MINUTES,
  bigText,
  openBig,
  timed,
  fastest,
  charPos,
  blockCount,
  registerSizePerfHooks,
} from '@web/features/collab-editor/__tests__/helpers/space-size-perf';

registerSizePerfHooks();

describe('21.4 timings on a 10 MiB body', () => {
  it('PF-01 / W7-34: BIG(16000), a one-character Backspace in the first block: fastest full at most 1.5 times fastest warning, one pure delete and one plan each', async () => {
    const body = openBig(16000);
    enterState(DOCUMENT_NAME, 'W');
    const warning: number[] = [];
    for (const offset of [100, 90, 80, 70, 60]) {
      select(body.view, charPos(body, 0, offset));
      warning.push(await timed(() => { backspaceChar(body.view); }));
    }
    enterState(DOCUMENT_NAME, 'F');
    const full: number[] = [];
    for (const offset of [50, 40, 30, 20, 10]) {
      select(body.view, charPos(body, 0, offset));
      vi.mocked(planSpaceDelete).mockClear();
      const cap = capture(body.doc);
      full.push(await timed(() => { backspaceChar(body.view); }));
      expect(cap.updates).toHaveLength(1);
      expect(cap.shape()).toBe('D');
      expect(vi.mocked(planSpaceDelete)).toHaveBeenCalledTimes(1);
      cap.stop();
    }
    expectWarnings();
    expect(fastest(full)).toBeLessThanOrEqual(1.5 * fastest(warning));
  }, TEN_MINUTES);

  it('PF-05: BIG(16000) with 20 empty blocks, Backspace in an empty block: fastest full at most 1.5 times fastest warning; the block goes whole (R)', async () => {
    const empties = Array.from({ length: 20 }, (_, k) => 100 + k * 790);
    const body = openBig(16000, empties);
    enterState(DOCUMENT_NAME, 'W');
    const warning: number[] = [];
    for (let k = 0; k < 3; k += 1) {
      caretIntoEmpty(body.view, 'paragraph', 0);
      warning.push(await timed(() => { press(body.view, 'Backspace'); }));
    }
    enterState(DOCUMENT_NAME, 'F');
    const full: number[] = [];
    for (let k = 0; k < 3; k += 1) {
      caretIntoEmpty(body.view, 'paragraph', 0);
      const count = blockCount(body);
      const cap = capture(body.doc);
      full.push(await timed(() => { press(body.view, 'Backspace'); }));
      expect(cap.updates).toHaveLength(1);
      expect(cap.shape()).toBe('R');
      expect(blockCount(body)).toBe(count - 1);
      cap.stop();
    }
    expectBodyInStep(body);
    expectWarnings();
    expect(fastest(full)).toBeLessThanOrEqual(1.5 * fastest(warning));
  }, TEN_MINUTES);

  it('PF-06: BIG(16000), a selection from the 6th character of block i to the 6th of block i+1 deleted: fastest full at most 1.5 times fastest warning; no merge, one pure delete', async () => {
    const body = openBig(16000);
    enterState(DOCUMENT_NAME, 'W');
    const warning: number[] = [];
    for (const i of [1000, 3000, 5000]) {
      const from = charPos(body, i, 6);
      const to = charPos(body, i + 1, 6);
      warning.push(await timed(() => { select(body.view, from, to); press(body.view, 'Backspace'); }));
    }
    enterState(DOCUMENT_NAME, 'F');
    const full: number[] = [];
    for (const i of [8000, 10000, 12000]) {
      const keep = charPos(body, i, 0);
      const from = keep + 6;
      const to = charPos(body, i + 1, 6);
      const count = blockCount(body);
      const cap = capture(body.doc);
      full.push(await timed(() => { select(body.view, from, to); press(body.view, 'Backspace'); }));
      expect(cap.updates).toHaveLength(1);
      expect(cap.shape()).toBe('D');
      expect(blockCount(body)).toBe(count);
      // Block i keeps its first 6 characters and was not merged with block i+1.
      expect(body.view.state.doc.nodeAt(keep - 1)?.textContent).toBe(bigText(i).slice(0, 6));
      cap.stop();
    }
    expect(nodesOf(body.view.state.doc, 'blockContainer')).toHaveLength(16000 - 3);
    expectBodyInStep(body);
    expectWarnings();
    expect(fastest(full)).toBeLessThanOrEqual(1.5 * fastest(warning));
  }, TEN_MINUTES);
});
