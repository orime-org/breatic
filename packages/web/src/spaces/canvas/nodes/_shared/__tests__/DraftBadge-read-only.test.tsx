// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The draft badge on a canvas the user cannot edit (inner#2410, design 5.4 "node badge"): it still says the video is a
 * draft and how long its final can be made, but a press opens no generation panel, which a read-only user cannot run.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftInfo, ModelCatalog } from '@breatic/shared';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { DraftBadge } from '@web/spaces/canvas/nodes/_shared/DraftBadge';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { modelsApi } from '@web/data/api';
import { canvasSessions } from '@web/stores/canvas-session';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1, draft_valid_days: 14 } as unknown as ModelCatalog;
const DRAFT: DraftInfo = { taskId: 'task-d', resultIndex: 0, createdAt: new Date(NOW - 3 * DAY).toISOString(), duration: 8, aspectRatio: '16:9', videoSeconds: 0 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  canvasSessions.of('s').setState({ pickSession: null, panelKind: null, panelHostId: null, miniTool: null });
});

/**
 * Renders the badge of node n1 on a canvas.
 * @param readOnly - Whether the user can no longer edit the canvas.
 */
function renderBadge(readOnly: boolean): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(modelCatalogQuery().queryKey, CATALOG);
  const canvas: CanvasContextValue = { projectId: 'p', spaceId: 's', readOnly, myRole: readOnly ? 'viewer' : 'editor', caretProvider: null };
  renderWithTooltips(
    <QueryClientProvider client={client}>
      <CanvasContext.Provider value={canvas}>
        <NodeIdContext.Provider value='n1'>
          <DraftBadge draft={DRAFT} />
        </NodeIdContext.Provider>
      </CanvasContext.Provider>
    </QueryClientProvider>,
  );
}

describe('the draft badge on a read-only canvas', () => {
  it('still says the video is a draft and how many days are left', async () => {
    renderBadge(true);
    expect((await screen.findByText(/11 days left/)).textContent).toMatch(/Draft/);
  });

  it('opens no generation panel when pressed', async () => {
    renderBadge(true);
    fireEvent.click(await screen.findByText(/11 days left/));
    const session = canvasSessions.of('s').getState();
    expect(session.panelHostId).toBeNull();
    expect(session.panelKind).toBeNull();
  });

  it('opens the generation panel when pressed on a canvas the user can edit', async () => {
    renderBadge(false);
    fireEvent.click(await screen.findByText(/11 days left/));
    const session = canvasSessions.of('s').getState();
    expect(session.panelHostId).toBe('n1');
    expect(session.panelKind).toBe('generateVideo');
  });
});

describe('the draft badge on a node that is not selected', () => {
  it('reads at full strength as a button, never muted', async () => {
    renderBadge(false);
    const badge = await screen.findByTestId('draft-badge');
    expect(badge.tagName).toBe('BUTTON');
    expect(badge).toHaveClass('text-foreground');
    expect(badge).not.toHaveClass('text-muted-foreground');
  });

  it('reads at full strength as text on a read-only canvas, never muted', async () => {
    renderBadge(true);
    const badge = await screen.findByTestId('draft-badge');
    expect(badge.tagName).toBe('SPAN');
    expect(badge).toHaveClass('text-foreground');
    expect(badge).not.toHaveClass('text-muted-foreground');
  });
});
