// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1790 v2 web test spec 21.4 and W7-34: how long the body takes on a
 * 10 MiB document (design 5.3 line 220, design 8 line 354). The fixture
 * `BIG(n)` is n paragraph blocks of about 460 characters each, built on
 * another document with `prosemirrorJSONToYXmlFragment` and loaded into the
 * mounted production body as a remote update; `BIG(16000)` encodes to about
 * 10.8 MiB, `BIG(4000)` to about 2.7 MiB.
 *
 * Each case measures the same operation first in warning, then full (or over
 * the ceiling), and asserts a ratio, never an absolute time. A case that
 * deletes the whole body (PF-02, PF-04) opens a fresh `BIG(n)` for every
 * measurement and closes it after; the others measure on one document.
 * Mounting `BIG(16000)` takes about 20 s in jsdom, so every case has a
 * ten-minute timeout. The cases are split across `space-size-perf*.test.ts`
 * so CI's shards can run the slow ones side by side; each file mocks
 * `space-delete-executor` and `@web/lib/toast` itself, and this module reads
 * those mocks.
 */

import { afterEach, beforeEach, vi } from 'vitest';
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';
import { changeLocale } from '@web/i18n/locale-bootstrap';
import { planSpaceDelete } from '@web/features/collab-editor/space-delete-executor';
import { clearToasts, flush, mountBody, posOf, resetHarness, type OpenBody } from '@web/features/collab-editor/__tests__/helpers/space-editor-harness';

export const TEN_MINUTES = 600_000;

const LOREM = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';

/**
 * The text of block i of `BIG(n)`.
 * @param i - The block's index.
 * @returns Its text.
 */
export function bigText(i: number): string {
  return `b${i} ${LOREM.repeat(4)}`;
}

/**
 * Mounts the body and loads `BIG(n)` into it as a remote update.
 * @param n - Blocks.
 * @param emptyAt - Indices before which an empty paragraph block is inserted.
 * @returns The open body.
 */
export function openBig(n: number, emptyAt: readonly number[] = []): OpenBody {
  const body = mountBody();
  const schema = body.view.state.schema;
  const empties = new Set(emptyAt);
  const containers: unknown[] = [];
  for (let i = 0; i < n; i += 1) {
    if (empties.has(i)) containers.push({ type: 'blockContainer', attrs: { id: `e${i}` }, content: [{ type: 'paragraph' }] });
    containers.push({ type: 'blockContainer', attrs: { id: `b${i}` }, content: [{ type: 'paragraph', content: [{ type: 'text', text: bigText(i) }] }] });
  }
  const source = new Y.Doc();
  prosemirrorJSONToYXmlFragment(schema, { type: 'doc', content: [{ type: 'blockGroup', content: containers }] }, documentBodyFragment(source));
  Y.applyUpdate(body.doc, Y.encodeStateAsUpdate(source), 'remote');
  source.destroy();
  body.view.dom.focus();
  return body;
}

/**
 * Runs an operation and waits for the executor's microtask and any zero-delay timer.
 * @param op - The operation.
 * @returns Milliseconds from the operation to the flush.
 */
export async function timed(op: () => void): Promise<number> {
  const start = performance.now();
  op();
  await flush();
  return performance.now() - start;
}

/**
 * The fastest of the samples: a collection pause or a busy machine only ever
 * adds time, so the fastest run is the one that measures the code.
 * @param values - Samples.
 * @returns The smallest.
 */
export function fastest(values: readonly number[]): number {
  return Math.min(...values);
}

/**
 * The position of a character of block i's text.
 * @param body - The open body.
 * @param i - The block.
 * @param offset - Characters into its text.
 * @returns The position.
 */
export function charPos(body: OpenBody, i: number, offset: number): number {
  return posOf(body.view.state.doc, `b${i} Lorem`) + offset;
}

/**
 * The number of top-level blocks.
 * @param body - The open body.
 * @returns The count.
 */
export function blockCount(body: OpenBody): number {
  return body.view.state.doc.firstChild!.childCount;
}

/**
 * Tears down the open body and drops the calls the executor spy recorded:
 * each call keeps its transaction and sync binding, and with them the whole
 * body, so a test that opens several bodies would hold every one of them.
 */
export function closeBody(): void {
  resetHarness();
  vi.mocked(planSpaceDelete).mockClear();
}

/**
 * Resets the locale, the toasts and the executor spy before each case, and
 * closes the open body after it.
 */
export function registerSizePerfHooks(): void {
  beforeEach(() => {
    changeLocale('en');
    clearToasts();
    vi.mocked(planSpaceDelete).mockClear();
  });

  afterEach(() => {
    closeBody();
  });
}
