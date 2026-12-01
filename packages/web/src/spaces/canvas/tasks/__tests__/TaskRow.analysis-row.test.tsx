// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.3: an analysis opens a task row on its host video node whose label is the id of the
 * tool that started it (tracked_mask → `video.erase`, scene_cuts → `video.split`), so the row's badge names the tool
 * through `task-row-kind.ts`'s mini-tool branch; when the analysis fails, the row says one translated sentence for the
 * task row code the worker wrote (`tracking_empty`, `tracking_rejected`, `tool_failed`), and offers only Clear.
 * The same sentence comes from the shared `settledNote` the erase panel uses.
 */

import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t, type NodeTaskEntry } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { TaskRow } from '@web/spaces/canvas/tasks/TaskRow';
import { settledNote } from '@web/spaces/canvas/tasks/settled-note';

/**
 * A failed analysis row on the host video node.
 * @param label - The tool id that started the analysis.
 * @param errorMessage - The task row code the worker wrote.
 * @returns The entry.
 */
function analysisRow(label: string, errorMessage: string): NodeTaskEntry {
  return {
    id: 't-1', taskId: '40000000-0000-4000-8000-000000000001', projectId: 'p-1', spaceId: 's-1', nodeId: 'n-1', kind: 'mini_tool', action: 'mini_tool', status: 'failed',
    startedByUserId: 'u-1', startedAt: '2026-11-27T00:00:00.000Z', settledAt: '2026-11-27T00:01:00.000Z', budgetMs: 7_200_000,
    label, errorMessage, nodeHistoryId: null, content: null, coverUrl: null, mediaWidth: null,
    mediaHeight: null, duration: null, mimeType: null, size: null,
  } as NodeTaskEntry;
}

/**
 * Renders one row.
 * @param entry - The row.
 */
function mount(entry: NodeTaskEntry): void {
  render(<TooltipProvider><TaskRow entry={entry} now={Date.parse('2026-11-27T00:02:00.000Z')} canRetry={false} readOnly={false} retrying={false} dismissing={false}
    medium='video' onView={vi.fn()} onRetry={vi.fn()} onDismiss={vi.fn()} /></TooltipProvider>);
}

beforeEach(() => { setLocale('en'); });
afterEach(cleanup);

describe('the host task row of a failed analysis (execution design §12.3)', () => {
  it.each([
    ['video.erase', 'canvas.miniTool.video.erase.label', 'tracking_empty'],
    ['video.erase', 'canvas.miniTool.video.erase.label', 'tracking_rejected'],
    ['video.erase', 'canvas.miniTool.video.erase.label', 'tool_failed'],
    ['video.split', 'canvas.miniTool.video.split.label', 'tool_failed'],
  ] as const)('a %s analysis names the tool and says the %s sentence translated', (label, nameKey, code) => {
    const entry = analysisRow(label, code);
    mount(entry);
    const name = t(nameKey);
    expect(name).not.toBe(nameKey);
    expect(screen.getByTestId('task-kind').textContent).toBe(name);
    const sentence = settledNote(entry, t, 'video', undefined);
    expect(sentence).toBe(t(`canvas.task.failure.${code}`));
    expect(sentence).not.toBe(`canvas.task.failure.${code}`);
    expect(sentence).not.toBe(code);
    expect(screen.getByTestId('node-task-row').textContent).toContain(sentence);
    expect(screen.queryByTestId('task-action-retry')).toBeNull();
    expect(screen.getByTestId('task-action-clear')).toBeInTheDocument();
  });

  it('says the expired sentence for an analysis that ran out of time', () => {
    const entry = { ...analysisRow('video.erase', 'expired'), status: 'expired' as const, errorMessage: null };
    mount(entry);
    expect(settledNote(entry, t, 'video', undefined)).toBe(t('canvas.task.expired'));
    expect(screen.getByTestId('node-task-row').textContent).toContain(t('canvas.task.expired'));
  });
});
