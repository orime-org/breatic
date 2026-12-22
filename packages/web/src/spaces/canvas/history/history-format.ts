// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pure derivations for the node-history panel (#1619) — kept out of the
 * components so the display rules (restorable? which row is "current"? which
 * chips render?) are unit-testable without a DOM. Relative-time formatting is
 * NOT here — it reuses the shared `@web/lib/format-relative-time`.
 */

import type { NodeResultCell } from '@breatic/shared';
import { miniToolById, type MiniToolSpec } from '@breatic/shared/mini-tools';
import { asFiniteCredits } from '@web/lib/as-finite-credits';
import type { NodeHistoryEntry } from '@web/data/api/canvas';
import { validResultCells } from '@web/data/yjs/node-view';

/**
 * Whether a history entry can be restored onto the node — a successful result
 * that actually has content. A failed generation (`status: 'failed'`, or
 * `content == null`) is listed but never restorable.
 * @param entry - The history row.
 * @returns True when the entry has a restorable result.
 */
export function isRestorable(entry: NodeHistoryEntry): boolean {
  return entry.status === 'success' && entry.content != null;
}

/**
 * The id of the entry to mark "current" — the row holding what the node holds.
 *
 * A node's history holds each content once (#2186), so at most one successful
 * row matches the node's content and it names the row the node is on, wherever
 * it sits in the list. Null-guarded on BOTH sides so a node with only failed
 * history (`currentContent == null`) never matches a failed row
 * (`content == null`) via `null === null`.
 *
 * A mini-tool run whose one node takes every result has one row for all of it
 * (inner#2467), so a node showing another of the set is on the row that
 * carries it; a row whose own content it is goes first. A row carrying a set
 * is what a node holds only while the node holds a set too: with one picture
 * left on the node, that row is the way back to the others.
 * @param entries - The loaded history rows, newest first.
 * @param currentContent - The node's live content (may be null).
 * @param holdsSet - Whether the node holds a set of results.
 * @returns The current entry's id, or null.
 */
export function currentEntryId(
  entries: ReadonlyArray<NodeHistoryEntry>,
  currentContent: string | null | undefined,
  holdsSet: boolean,
): string | null {
  if (currentContent == null) return null;
  /**
   * The results a row carries.
   * @param e - The row.
   * @returns Its run's cells, or none.
   */
  const cellsOf = (e: NodeHistoryEntry): NodeResultCell[] => validResultCells(e.metadata?.results) ?? [];
  const candidates = entries.filter((e) => holdsSet || cellsOf(e).length <= 1);
  return (
    candidates.find((e) => e.content === currentContent) ??
    candidates.find((e) => cellsOf(e).some((cell) => cell.status === 'done' && cell.result.content === currentContent))
  )?.id ?? null;
}

/**
 * The model label to render for a generation row, or undefined to hide the
 * chip (a generation with no recorded model, or a non-string value).
 * @param entry - The history row.
 * @returns The model label, or undefined.
 */
export function entryModel(entry: NodeHistoryEntry): string | undefined {
  const m = entry.metadata.model;
  return typeof m === 'string' && m.length > 0 ? m : undefined;
}

/**
 * The credits to render, or undefined to hide the chip. Guards against an
 * absent or non-finite value (an upload is charged nothing; a failed
 * generation records nothing) so the chip never shows `undefined` / `NaN`.
 * Delegates to the shared {@link asFiniteCredits} gate so this row and the
 * activity-feed row can never diverge (spec §6.4).
 *
 * Reads `credits`, which is what was charged. A row may also carry `cost` —
 * dollars, what the service charged us — and the two differ by a factor of a
 * hundred and the deployment's multiplier.
 * @param entry - The history row.
 * @returns The credits charged, or undefined.
 */
export function entryCredits(entry: NodeHistoryEntry): number | undefined {
  return asFiniteCredits(entry.metadata.credits);
}

/**
 * Whether a generation's credits are what is known so far: its task was delivered before its upstream billed it,
 * and the billed amount replaces them (inner#1743).
 * @param entry - The history row.
 * @returns True while it is still being billed.
 */
export function entryBillingPending(entry: NodeHistoryEntry): boolean {
  return entry.metadata.billing === 'pending';
}

/**
 * The original filename to render for an upload row, or undefined when it was
 * not recorded (falls back to a generic label in the UI).
 * @param entry - The history row.
 * @returns The filename, or undefined.
 */
export function entryFilename(entry: NodeHistoryEntry): string | undefined {
  const f = entry.metadata.filename;
  return typeof f === 'string' && f.length > 0 ? f : undefined;
}

/**
 * The mini-tool that made a history row's result, when one did. The row is
 * named by it, as its task row is (inner#888 A20), whether the result landed
 * as an upload (a browser export) or as a generation.
 * @param entry - The history row.
 * @returns The tool, or undefined for a row no mini-tool made.
 */
export function entryTool(entry: NodeHistoryEntry): MiniToolSpec | undefined {
  const id = entry.metadata.toolId;
  return typeof id === 'string' ? miniToolById(id) : undefined;
}
