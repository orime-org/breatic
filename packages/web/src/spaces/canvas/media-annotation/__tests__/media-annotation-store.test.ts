// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's thread store follows its thread map (inner#2222 A12): a dialog opened before
 * collab gave an older node its map gets a store once the map arrives.
 */

import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY } from '@breatic/shared';

import { useMediaAnnotationStore } from '@web/spaces/canvas/media-annotation/media-annotation-store';

/**
 * A canvas document with one image node and no thread map.
 * @returns The document and the node's data map.
 */
function unseeded(): { doc: Y.Doc; data: Y.Map<unknown> } {
  const doc = new Y.Doc();
  const node = new Y.Map<unknown>();
  const data = new Y.Map<unknown>();
  doc.transact(() => {
    doc.getMap(CANVAS_NODES_KEY).set('n1', node);
    node.set('type', 'image');
    node.set('data', data);
  });
  return { doc, data };
}

const readWho = (): { role: 'editor'; viewerId: string } => ({ role: 'editor', viewerId: 'u1' });

describe('useMediaAnnotationStore', () => {
  it('has no store while the node has no thread map, and one once the map arrives', () => {
    const { doc, data } = unseeded();
    const { result, rerender } = renderHook(() => useMediaAnnotationStore(doc, 'n1', readWho));
    expect(result.current).toBeNull();
    data.set(MEDIA_ANNOTATION_THREADS_KEY, new Y.Map<unknown>());
    rerender();
    expect(result.current).not.toBeNull();
  });

  it('keeps one store across renders while the map stays', () => {
    const { doc, data } = unseeded();
    data.set(MEDIA_ANNOTATION_THREADS_KEY, new Y.Map<unknown>());
    const { result, rerender } = renderHook(() => useMediaAnnotationStore(doc, 'n1', readWho));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
