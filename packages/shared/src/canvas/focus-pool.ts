// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one sanitizer every reader of a node's `data.focusImages` agrees on, and
 * its ceilings (#1782). The field is collaborative Yjs data, so a reader trusts
 * nothing in it: an entry counts only when it carries the full five-field
 * shape inside the bounds below.
 *
 * It holds no Yjs value, so the package's main entry carries it; the append
 * collab writes with lives at `@breatic/shared/canvas/focus-images`, which
 * imports Yjs and stays out of web's entry chunk.
 */

import type { FocusImage } from '@shared/types/canvas-node.js';

/** Bounds of each field (#1782 round-4); a url mirrors the server ledger's `.max(2048)`. */
const MAX_ID = 128;
const MAX_URL = 2048;
const MAX_DIM = 100000;

/**
 * The most entries a reader keeps, and the most the writer appends to: above
 * the configurable pool cap, and a hard ceiling against a hostile write of
 * many valid-shaped entries.
 */
export const MAX_FOCUS_ENTRIES = 200;

/** The longest source-name snapshot an entry may carry. */
export const MAX_FOCUS_NAME = 300;

/**
 * Narrow an untrusted `focusImages` value to its valid entries, each projected
 * onto a fresh five-field object; the first entry with a given id wins.
 * @param raw - The raw `data.focusImages` value, as a plain array.
 * @returns The valid entries, at most {@link MAX_FOCUS_ENTRIES}.
 */
export function validFocusImages(raw: unknown): FocusImage[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: FocusImage[] = [];
  for (const entry of raw as unknown[]) {
    if (kept.length >= MAX_FOCUS_ENTRIES) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const f = entry as Partial<Record<keyof FocusImage, unknown>>;
    if (
      typeof f.id !== 'string' || f.id.length === 0 || f.id.length > MAX_ID ||
      typeof f.url !== 'string' || f.url.length === 0 || f.url.length > MAX_URL ||
      typeof f.name !== 'string' || f.name.length > MAX_FOCUS_NAME ||
      !validDimension(f.width) || !validDimension(f.height) ||
      seen.has(f.id)
    ) {
      continue;
    }
    seen.add(f.id);
    kept.push({ id: f.id, url: f.url, name: f.name, width: f.width, height: f.height });
  }
  return kept;
}

/**
 * Whether a value is a usable pixel dimension.
 * @param value - The raw value.
 * @returns True for a finite number above zero and within bounds.
 */
function validDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_DIM;
}
