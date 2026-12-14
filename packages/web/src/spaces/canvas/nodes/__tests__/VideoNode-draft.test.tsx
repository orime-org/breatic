// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The draft badge on a video node (inner#2410, acceptance 2 and 4, design 5.4 and 6.6).
 *
 * While the node's `data.draft` is present, the node carries `draft-badge` saying it is a draft and how many days are
 * left to make its final, counted from the draft's `createdAt` and the `draft_valid_days` the model catalog serves
 * (14); past that it says the draft has expired. A node without `data.draft` has no badge. Pressing the badge opens
 * the node's generation panel, where the final is made.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelCatalog } from '@breatic/shared';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { VideoNode } from '@web/spaces/canvas/nodes/VideoNode';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { modelsApi } from '@web/data/api';
import { canvasSessions } from '@web/stores/canvas-session';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import type { VideoNodeView } from '@web/data/yjs/node-view';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1, draft_valid_days: 14 } as unknown as ModelCatalog;

beforeAll(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  canvasSessions.of('').setState({ pickSession: null, panelKind: null, panelHostId: null, miniTool: null });
});

/** A canvas its user can edit, whose session is the one these cases read. */
const EDITABLE: CanvasContextValue = { projectId: '', spaceId: '', readOnly: false, myRole: 'editor', caretProvider: null };

/**
 * Renders a video node holding a medium and, when given, a draft made at `createdAt`, on a canvas its user can edit.
 * @param createdAt - When the draft's result finished; undefined for a node that holds no draft.
 */
function renderNode(createdAt: number | undefined): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(modelCatalogQuery().queryKey, CATALOG);
  const data = {
    handling: false,
    content: 'https://assets.example.test/draft.mp4',
    ...(createdAt !== undefined && {
      draft: { taskId: 'task-d', resultIndex: 0, createdAt, duration: 8, aspectRatio: '16:9', videoSeconds: 0 },
    }),
  } as unknown as VideoNodeView;
  renderWithTooltips(
    <QueryClientProvider client={client}>
      <CanvasContext.Provider value={EDITABLE}>
        <NodeIdContext.Provider value='n1'>
          <VideoNode data={data} />
        </NodeIdContext.Provider>
      </CanvasContext.Provider>
    </QueryClientProvider>,
  );
}

describe('the draft badge', () => {
  it('says how many days are left, counted from when the draft was made', async () => {
    renderNode(NOW - 3 * DAY);
    const badge = await screen.findByTestId('draft-badge');
    expect(badge.textContent).toMatch(/\b11 days left\b/);
  });

  it('says one day is left on the draft\'s last day', async () => {
    renderNode(NOW - 13 * DAY);
    expect((await screen.findByTestId('draft-badge')).textContent).toMatch(/\b1 day left\b/);
  });

  it('says 14 days are left on a draft made just now', async () => {
    renderNode(NOW);
    expect((await screen.findByTestId('draft-badge')).textContent).toMatch(/\b14 days left\b/);
  });

  it('says the draft has expired once 14 days have passed', async () => {
    renderNode(NOW - 14 * DAY - 60_000);
    const badge = await screen.findByTestId('draft-badge');
    expect(badge.textContent).toMatch(/expired/i);
    expect(badge.textContent).not.toMatch(/left/);
  });

  it('is absent on a node that holds no draft', async () => {
    renderNode(undefined);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('draft-badge')).toBeNull();
    expect(screen.getByTestId('media-element')).toBeInTheDocument();
  });

  it('opens the node\'s generation panel when pressed', async () => {
    renderNode(NOW - DAY);
    fireEvent.click(await screen.findByTestId('draft-badge'));
    const session = canvasSessions.of('').getState();
    expect(session.panelHostId).toBe('n1');
    expect(session.panelKind).toBe('generateVideo');
  });
});
