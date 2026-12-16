// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A draft's row in the node history (inner#2410, acceptance 3 and 5, design 5.4): the row whose `metadata.draft` is
 * present says "Draft" beside its model, so the user tells the draft from the final that replaced it; a row without it
 * says nothing of the kind. Rendered with the real English catalog, so the mark is the word the user reads.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen, within } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import type { NodeHistoryEntry } from '@web/data/api/canvas';
import { NodeHistoryRow } from '@web/spaces/canvas/history/NodeHistoryRow';

import type * as RequestModule from '@web/data/api/request';
// A video row's preview reads its presentation (frames-split §7.8); the read stays pending.
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof RequestModule>()),
  apiGet: vi.fn(() => new Promise<never>(() => undefined)),
}));

beforeAll(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

/**
 * A successful video generation row.
 * @param metadata - Its metadata.
 * @returns The row.
 */
function generation(metadata: Record<string, unknown>): NodeHistoryEntry {
  return {
    id: 'h1',
    operatorName: null,
    entryType: 'generation',
    status: 'success',
    content: 'https://assets.example.test/v.mp4',
    thumbnailUrl: 'https://assets.example.test/v.jpg',
    errorMessage: null,
    metadata,
    mediaWidth: 854,
    mediaHeight: 480,
    duration: 8,
    mimeType: 'video/mp4',
    size: 4096,
    createdAt: '2026-12-14T00:00:00.000Z',
  };
}

/**
 * Renders one row.
 * @param entry - The row.
 */
function renderRow(entry: NodeHistoryEntry): void {
  renderWithTooltips(
    <NodeHistoryRow projectId='p' entry={entry} modality='video' isCurrent={false} isFocused={false} onRestore={() => {}} />,
  );
}

const DRAFT = { taskId: 'task-d', resultIndex: 0, createdAt: 1_765_000_000_000, duration: 8, aspectRatio: '16:9', videoSeconds: 0 };

describe('a draft\'s history row', () => {
  it('says Draft beside the model', () => {
    renderRow(generation({ model: 'Seedance 2.5', credits: 2, draft: DRAFT }));
    const row = screen.getByTestId('node-history-row');
    expect(row.textContent).toContain('Seedance 2.5');
    // The label is an element of its own beside the model; the row's text runs its parts together.
    expect(within(row).getByText('Draft')).toBeInTheDocument();
  });

  it('says nothing of a draft on the final\'s row', () => {
    renderRow(generation({ model: 'Seedance 2.5', credits: 9 }));
    const row = screen.getByTestId('node-history-row');
    expect(row.textContent).toContain('Seedance 2.5');
    expect(within(row).queryByText('Draft')).toBeNull();
  });
});
