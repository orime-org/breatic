// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 remove-background result preview: a failed presentation says so, as the video node does, instead of a player
 * that never loads. Restored unchanged for inner#2048 (restore DD row VideoResultPreviewDialog). The dialog shows a ready
 * result only; a failed remove-background run is said on its output node's task row with Clear alone
 * (`tasks/__tests__/TaskRow.video-tool-run-failure.test.tsx`), never here.
 */

import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({
  useResolvedVideoPresentation: () => ({ query: {}, source: null, failure: 'presentation-query-failed' }),
}));

import { expectOnNeighboursSide } from '@web/test-utils/__tests__/one-piece';
import { VideoResultPreviewDialog } from '../video/VideoResultPreviewDialog';

describe('remove-background result preview on a failed presentation', () => {
  it('shows the media error line in place of the player', () => {
    render(<VideoResultPreviewDialog open onOpenChange={vi.fn()} projectId='p' url='https://assets.example.test/alpha.webm' name='BG' />);
    const dialog = screen.getByTestId('video-result-preview');
    const line = screen.getByText('Media unavailable');
    expect(line.className).toContain('text-status-error-foreground');
    expect(dialog.querySelector('[data-testid="media-player"]')).toBeNull();
    expectOnNeighboursSide(dialog, 'BG');
  });
});
