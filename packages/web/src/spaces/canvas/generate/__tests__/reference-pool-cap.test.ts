// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reference-pool cap math (#1782): incoming reference edges, gated per
 * target node against the config knob.
 */

import { describe, it, expect } from 'vitest';

import {
  referencePoolCount,
  isReferencePoolFull,
} from '@web/spaces/canvas/generate/reference-pool-cap';

const edge = (source: string, target: string) => ({
  id: `${source}->${target}`,
  source,
  target,
});
const srcNodes = [{ id: 'a' }, { id: 'b' }, { id: 'gen' }, { id: 'other' }];

describe('referencePoolCount', () => {
  it('counts incoming edges of the target only', () => {
    const edges = [edge('a', 'gen'), edge('b', 'gen'), edge('gen', 'other')];
    expect(referencePoolCount(edges, srcNodes, 'gen')).toBe(2);
  });

  it('excludes dangling edges whose source is gone — the rail renders none (adversarial R2)', () => {
    // Concurrent connect + source-delete merges into an edge with no source
    // node: deriveReferences skips it (no row, no ✕), so the count must too
    // or the phantom occupies an invisible, UI-unremovable cap slot.
    const edges = [edge('a', 'gen'), edge('ghost-src', 'gen')];
    expect(referencePoolCount(edges, srcNodes, 'gen')).toBe(1);
  });

  it('is 0 for a missing node with no edges', () => {
    expect(referencePoolCount([], [], 'ghost')).toBe(0);
  });

});

describe('isReferencePoolFull', () => {
  it('is false below the cap and true at the cap', () => {
    const edges = [edge('a', 'gen'), edge('b', 'gen')];
    expect(isReferencePoolFull(edges, srcNodes, 'gen', 3)).toBe(false);
    expect(isReferencePoolFull(edges, srcNodes, 'gen', 2)).toBe(true);
  });
});
