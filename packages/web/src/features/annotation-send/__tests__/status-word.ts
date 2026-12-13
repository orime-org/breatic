// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Reading where a sent annotation's Sending or Not sent word stands in its header row, beside its author's name. */

import { within } from '@testing-library/react';
import { t } from '@breatic/shared';

/** A height that matches a written sticky's header row, whose menu button (`size='compact'`, 24px) sets it. */
const COMPACT_HEIGHT = /(?:^|\s)(?:min-)?h-(?:6|\[24px\]|\[var\(--btn-compact\)\])(?:\s|$)/;

/** Where the word stands. */
export interface StatusWordPlace {
  /** The classes of the word's cell in the row that also holds the name. */
  classes: string[];
  /** Whether that row, or something in it, keeps the height a menu button gives a written sticky's row. */
  keepsHeight: boolean;
}

/**
 * Find the word's cell in its header row.
 * @param entry - What holds the annotation, its header included.
 * @param status - Which word.
 * @param name - The author's name, which the same row shows.
 * @returns Where it stands.
 * @throws {Error} When no row holds both the word and the name.
 */
export function statusWordPlace(entry: HTMLElement, status: 'sending' | 'failed', name: string): StatusWordPlace {
  let cell = within(entry).getByText(t(status === 'failed' ? 'annotationSend.failed' : 'annotationSend.sending'));
  while (cell !== entry && !(cell.parentElement!.textContent ?? '').includes(name)) cell = cell.parentElement!;
  if (cell === entry) throw new Error('no row holds the status word and the name');
  const row = cell.parentElement!;
  return { classes: [...cell.classList], keepsHeight: [row, ...row.querySelectorAll('*')].some((el) => COMPACT_HEIGHT.test(el.getAttribute('class') ?? '')) };
}
