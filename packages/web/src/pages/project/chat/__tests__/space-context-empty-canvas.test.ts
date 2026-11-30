// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas whose fitted text is still past what may go is sent with no
 * content (inner#2258): what it says was done must then match what went,
 * nothing listed, whatever the fit said of the text it gave back.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChatCanvasDetail } from '@breatic/shared';

const PARTIAL: ChatCanvasDetail = {
  selected_total: 2,
  selected_whole: 1,
  slim: true,
  texts_cut: 3,
  names_only: 1,
  edges_not_listed: 0,
  nodes_not_listed: 0,
  groups_not_listed: 0,
};

vi.mock('@web/pages/project/chat/canvas-fit', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fitCanvas: () => ({ text: 'x'.repeat(40), total: 400, detail: PARTIAL }),
}));

const { fitCanvasContent } = await import('@web/pages/project/chat/space-context');

/**
 * A node as the fit takes it.
 * @param id - Its id.
 * @param group - Whether it is a group.
 * @returns The node.
 */
function node(id: string, group: boolean): never {
  return { id, createdAt: 1, group, selected: false, whole: {}, slim: {}, texts: [] } as never;
}

describe('a canvas past the limit even when fitted', () => {
  it('goes empty, saying every node, group and link was left out and nothing went whole, slim or cut', () => {
    const canvas = {
      nodes: [node('g', true), node('a', false), node('b', false)],
      edges: [{ id: 'a->b', source: 'a', target: 'b', createdAt: 1 }, { id: 'b->a', source: 'b', target: 'a', createdAt: 2 }],
    };

    const got = fitCanvasContent(canvas, 10);

    expect(got).toEqual({
      content: '',
      total_chars: 400,
      detail: {
        selected_total: 2,
        selected_whole: 0,
        slim: false,
        texts_cut: 0,
        names_only: 0,
        nodes_not_listed: 2,
        groups_not_listed: 1,
        edges_not_listed: 2,
      },
    });
  });
});
