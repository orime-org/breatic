// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lines of several facts in the Motion Space's two panels (inner#2466):
 * who wrote an annotation beside how many replies it has, and an execution's
 * frame, length and date. In Arabic each fact stays in one piece.
 */

import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadData } from '@blocknote/core/comments';
import type { WebAnimationRowView } from '@breatic/shared/space-content';
import { getLocale, setLocale, t } from '@breatic/shared';

import { usersApi } from '@web/data/api/users';
import { MotionAnnotationsPanel } from '@web/spaces/web-animation/MotionAnnotationsPanel';
import { MotionExecutionsPanel } from '@web/spaces/web-animation/MotionExecutionsPanel';
import type { MotionLists } from '@web/spaces/web-animation/use-motion-lists';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

const RESULT = '90000000-0000-4000-8000-000000000001';
const MADE = '2026-11-15T08:00:00.000Z';
const row = {
  id: RESULT, kind: 'web_animation_create', status: 'succeeded', request: 'Logo spin', createdAt: MADE,
  input: { prompt: 'Logo spin', engine: 'deepseek', aspect: '16:9', durationSeconds: 4, fps: { num: 24, den: 1 } },
} as unknown as WebAnimationRowView;

/**
 * A comment.
 * @param id - Its id.
 * @returns The comment.
 */
const comment = (id: string): object => ({
  id, userId: 'u1', createdAt: new Date(0), updatedAt: new Date(0), reactions: [], metadata: {}, body: [{ type: 'paragraph', content: 'too fast' }],
});
const thread = {
  id: 't1', resolved: false, createdAt: new Date(0), updatedAt: new Date(0), deletedAt: undefined, reactions: [],
  metadata: { webAnimationAnchor: { executionId: RESULT, timeSeconds: 1, point: { x: 0.5, y: 0.5 } } },
  comments: ['c1', 'c2', 'c3', 'c4'].map(comment),
} as unknown as ThreadData;

/**
 * Draw a panel.
 * @param panel - The panel.
 */
function show(panel: React.JSX.Element): void {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{panel}</QueryClientProvider>);
}

/** The annotation panel with one annotation of three replies on a point. */
function showAnnotations(): void {
  show(<MotionAnnotationsPanel threads={[thread]} sending={[]} openCount={1} order={[RESULT]} rowOf={() => row} activeThreadId={null}
    filter='open' onFilter={() => undefined} viewportRef={null} onOpen={() => undefined} onClose={() => undefined} />);
}

/** The execution list with one finished result. */
function showExecutions(): void {
  const list = (rows: WebAnimationRowView[]): MotionLists['succeeded'] => {
    const query = { data: { pages: [{ rows }] }, isPending: false, isLoadingError: false, hasNextPage: false };
    return { own: query, legacy: { ...query, data: { pages: [] } }, rows, retry: () => undefined } as unknown as MotionLists['succeeded'];
  };
  const lists: MotionLists = { succeeded: list([row]), running: list([]), failed: list([]), byId: new Map(), totals: { running: 0, succeeded: 1, failed: 0 } };
  show(<MotionExecutionsPanel lists={lists} tab='succeeded' selectedId={null} markedId={null} spaceId='s1' readOnly waitingLimits={false}
    onTab={() => undefined} onPick={() => undefined} onCancel={() => undefined} onRetry={() => undefined} onClose={() => undefined} />);
}

/** The facts under an annotation, in order. */
const annotationFacts = (): string[] => ['Anna Lee', t('spaces.webAnimation.replies', { count: 3 }), t('spaces.webAnimation.hasPoint')];
/** The facts under an execution, in order. */
const executionFacts = (): string[] => [
  '16:9', t('timeline.webAnimation.durationShort', { seconds: 4 }),
  new Date(MADE).toLocaleString(getLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
];

beforeEach(() => {
  vi.spyOn(usersApi, 'getByIds').mockResolvedValue([{ id: 'u1', name: 'Anna Lee', email: 'anna@example.com' }]);
});

describe('a Motion line of several facts (inner#2466)', () => {
  it('keeps an annotation\'s author, replies and point in one piece each in Arabic', async () => {
    setLocale('ar');
    showAnnotations();
    const line = await within(screen.getByTestId('motion-annotation-t1')).findByText(/Anna Lee/);
    expect(pulledApart(line.closest('.truncate')!, annotationFacts())).toEqual([]);
  });

  it('keeps an execution\'s frame, length and date in one piece each in Arabic', () => {
    setLocale('ar');
    showExecutions();
    expect(pulledApart(screen.getByTestId(`motion-row-${RESULT}`), executionFacts())).toEqual([]);
  });

  it('writes both as plain lines in English', async () => {
    showAnnotations();
    const line = await within(screen.getByTestId('motion-annotation-t1')).findByText(annotationFacts().join(' · '));
    // The author stands first, so the line is cut at the end of the author's own words.
    expect(line).toHaveClass('truncate');
    expect(line).toHaveAttribute('dir', 'auto');
    showExecutions();
    expect(screen.getByTestId(`motion-row-${RESULT}`).textContent).toBe(`Logo spin${executionFacts().join(' · ')}`);
  });
});
