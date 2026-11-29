// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import {
  deriveActiveNodeIds,
  sameIdList,
} from '@web/spaces/canvas/active-node-ids';

describe('deriveActiveNodeIds', () => {
  describe('with no pick session', () => {
    it('reports the whole selection', () => {
      expect(
        deriveActiveNodeIds({
          selectedIds: ['a'],
          pickSession: null,
        }),
      ).toEqual(['a']);
    });

    it('keeps every id of a multi-selection', () => {
      expect(
        deriveActiveNodeIds({
          selectedIds: ['a', 'b', 'c'],
          pickSession: null,
        }),
      ).toEqual(['a', 'b', 'c']);
    });

    it('reports null when the selection is empty', () => {
      expect(
        deriveActiveNodeIds({
          selectedIds: [],
          pickSession: null,
        }),
      ).toBeNull();
    });
  });

  describe('with a pick session', () => {
    it('reports only the host', () => {
      expect(
        deriveActiveNodeIds({
          selectedIds: [],
          pickSession: { nodeId: 'host', purpose: 'reference' },
        }),
      ).toEqual(['host']);
    });

    it('discards the selection the pick froze', () => {
      // Selection is switched off canvas-wide during a pick (`elementsSelectable`),
      // so `selectedIds` still holds whatever was selected when the pick began.
      expect(
        deriveActiveNodeIds({
          selectedIds: ['stale', 'older'],
          pickSession: { nodeId: 'host', purpose: 'reference' },
        }),
      ).toEqual(['host']);
    });
  });
});

describe('sameIdList', () => {
  it('treats two empty holdings as unchanged', () => {
    expect(sameIdList(null, null)).toBe(true);
  });

  it('treats the same single id as unchanged', () => {
    expect(sameIdList(['a'], ['a'])).toBe(true);
  });

  it('sees a different id', () => {
    expect(sameIdList(['a'], ['b'])).toBe(false);
  });

  it('sees a grown set', () => {
    expect(sameIdList(['a'], ['a', 'b'])).toBe(false);
  });

  it('sees a shrunk set', () => {
    expect(sameIdList(['a', 'b'], ['a'])).toBe(false);
  });

  it('sees the field being cleared', () => {
    expect(sameIdList(['a'], null)).toBe(false);
  });

  it('sees the field being filled', () => {
    expect(sameIdList(null, ['a'])).toBe(false);
  });

  it('sees a reorder', () => {
    // Order-sensitive, matching `useStableList` upstream: the ids arrive in
    // node order, so a reorder means the previous value is stale even though
    // the set is the same. Republishing costs one awareness frame.
    expect(sameIdList(['a', 'b'], ['b', 'a'])).toBe(false);
  });
});
