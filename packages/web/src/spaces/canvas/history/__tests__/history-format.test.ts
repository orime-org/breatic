// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';

import type { NodeResultCell } from '@breatic/shared';

import type { NodeHistoryEntry } from '@web/data/api/canvas';
import {
  currentEntryId,
  entryCredits,
  entryFilename,
  entryModel,
  isRestorable,
} from '@web/spaces/canvas/history/history-format';

/** The fields every result carries beside its address. */
const RESULT = { content: '', coverUrl: null, width: null, height: null, duration: null, size: null, mimeType: null };

/**
 * Builds a history-entry fixture.
 * @param over - Field overrides merged onto a successful-generation default.
 * @returns A {@link NodeHistoryEntry}.
 */
function entry(over: Partial<NodeHistoryEntry> = {}): NodeHistoryEntry {
  return {
    id: 'h-1',
    operatorName: null,
    entryType: 'generation',
    status: 'success',
    content: 'a.png',
    thumbnailUrl: null,
    errorMessage: null,
    metadata: {},
    mediaWidth: null,
    mediaHeight: null,
    duration: null,
    mimeType: null,
    size: null,
    createdAt: '2026-07-21T00:00:00.000Z',
    ...over,
  };
}

describe('history-format (#1619 pure derivations)', () => {
  describe('isRestorable', () => {
    it('true for a successful entry with content', () => {
      expect(isRestorable(entry())).toBe(true);
    });
    it('false for a failed entry', () => {
      expect(isRestorable(entry({ status: 'failed', content: null }))).toBe(
        false,
      );
    });
    it('false for a success entry with null content', () => {
      expect(isRestorable(entry({ content: null }))).toBe(false);
    });
  });

  describe('currentEntryId', () => {
    it('returns the first (newest) matching entry id', () => {
      const list = [
        entry({ id: 'new', content: 'x.png' }),
        entry({ id: 'old', content: 'y.png' }),
      ];
      expect(currentEntryId(list, 'x.png', false)).toBe('new');
    });
    it('returns null when nothing matches', () => {
      expect(currentEntryId([entry({ content: 'x.png' })], 'z.png', false)).toBeNull();
    });
    it('returns null when currentContent is null (failed-only node never mis-marks a failed row)', () => {
      const list = [entry({ id: 'f', status: 'failed', content: null })];
      expect(currentEntryId(list, null, false)).toBeNull();
    });
    // A node's history holds each content once (#2186), so the row holding
    // what the node holds is the current one wherever it sits in the list —
    // an older row the user restored included.
    it('names the older row once the node holds what that row holds', () => {
      const list = [
        entry({ id: 'newer', content: 'b' }),
        entry({ id: 'older', content: 'a' }),
      ];
      expect(currentEntryId(list, 'a', false)).toBe('older');
    });

    // inner#2467: a mini-tool run whose one node takes every result has one row, whichever of the set the node shows.
    it('names the row whose set holds what the node shows', () => {
      const cell = (content: string): NodeResultCell => ({ status: 'done', result: { ...RESULT, content } });
      const list = [
        entry({ id: 'other', content: 'x' }),
        entry({ id: 'set', content: 'a', metadata: { results: [cell('a'), { status: 'failed', reason: 'no' }, cell('b')] } }),
      ];
      expect(currentEntryId(list, 'b', true)).toBe('set');
      expect(currentEntryId(list, 'c', true)).toBeNull();
    });

    // Each result of a run that asked for several has a row of its own, all carrying the same set (inner#2037).
    it('prefers the row whose own content it is over a row whose set holds it', () => {
      const results = ['a', 'b'].map((content): NodeResultCell => ({ status: 'done', result: { ...RESULT, content } }));
      const list = [entry({ id: 'first', content: 'a', metadata: { results } }), entry({ id: 'second', content: 'b', metadata: { results } })];
      expect(currentEntryId(list, 'b', true)).toBe('second');
    });

    // The set's row is the way back to the set, so it stays restorable once the node shows one picture alone (inner#2467).
    it('leaves the row of a set restorable once the node holds no set', () => {
      const cell = (content: string): NodeResultCell => ({ status: 'done', result: { ...RESULT, content } });
      const list = [entry({ id: 'set', content: 'a', metadata: { results: [cell('a'), cell('b')] } })];
      expect(currentEntryId(list, 'a', false)).toBeNull();
      expect(currentEntryId(list, 'b', false)).toBeNull();
      expect(currentEntryId(list, 'a', true)).toBe('set');
    });

    it('names the row of a run that returned one result, set or no set on the node', () => {
      const list = [entry({ id: 'one', content: 'a', metadata: { results: [{ status: 'done', result: { ...RESULT, content: 'a' } }] } })];
      expect(currentEntryId(list, 'a', false)).toBe('one');
      expect(currentEntryId(list, 'a', true)).toBe('one');
    });

    // Exactly one row is current; every other successful row stays a row the
    // user can restore.
    it('marks exactly one of several successful rows', () => {
      const list = [
        entry({ id: 'c', content: 'third' }),
        entry({ id: 'b', content: 'second' }),
        entry({ id: 'f', status: 'failed', content: null }),
        entry({ id: 'a', content: 'first' }),
      ];
      const current = currentEntryId(list, 'second', false);
      expect(current).toBe('b');
      const restorable = list.filter((e) => isRestorable(e) && e.id !== current);
      expect(restorable.map((e) => e.id)).toEqual(['c', 'a']);
    });
  });

  describe('entryModel', () => {
    it('returns the model string', () => {
      expect(entryModel(entry({ metadata: { model: 'Nano Banana' } }))).toBe(
        'Nano Banana',
      );
    });
    it('undefined when absent or empty', () => {
      expect(entryModel(entry({ metadata: {} }))).toBeUndefined();
      expect(entryModel(entry({ metadata: { model: '' } }))).toBeUndefined();
    });
  });

  describe('entryCredits', () => {
    it('returns a finite credit figure, including 0', () => {
      expect(entryCredits(entry({ metadata: { credits: 58 } }))).toBe(58);
      expect(entryCredits(entry({ metadata: { credits: 0 } }))).toBe(0);
    });
    // The chip is labelled in credits, and `cost` is what the service
    // charged us in dollars. Reading it here printed a figure a hundred
    // times too small beside a word that said credits.
    it('ignores the dollar figure the row also carries', () => {
      expect(entryCredits(entry({ metadata: { cost: 0.58 } }))).toBeUndefined();
    });
    it('undefined when absent or non-finite (no NaN chip)', () => {
      expect(entryCredits(entry({ metadata: {} }))).toBeUndefined();
      expect(
        entryCredits(entry({ metadata: { credits: Number.NaN } })),
      ).toBeUndefined();
    });
  });

  describe('entryFilename', () => {
    it('returns the filename', () => {
      expect(
        entryFilename(entry({ metadata: { filename: 'cover.png' } })),
      ).toBe('cover.png');
    });
    it('undefined when absent', () => {
      expect(entryFilename(entry({ metadata: {} }))).toBeUndefined();
    });
  });
});
