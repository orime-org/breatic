// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The erase selection drawn with the shared selection frame (inner#2263 design §5.1, §5.3): eight handles, the same
 * line as crop and expand, the outside left as it is, the inside tinted, and the tint in the success colour once the
 * selection is tracked.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleProps, pointerGesture, resetMoveableMock } from '@web/spaces/timeline/__tests__/helpers/moveable-mock';
import { VideoToolNodeOverlay } from '@web/spaces/canvas/mini-tool/video/VideoToolNodeOverlay';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);
// The overlay lays the selection out in its own pixels, which jsdom does not measure.
vi.mock('@web/lib/use-box-size', () => ({ useBoxSize: () => ({ width: 100, height: 100 }) }));

const selected = { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, points: [] };
const props = { region: selected, revision: 'revision-a', sourceEpoch: 1, seekEpoch: 1, disabled: false, onRegion: vi.fn() };

beforeEach(() => resetMoveableMock());
afterEach(() => cleanup());

describe('the erase selection uses the shared frame', () => {
  it('gives the box eight handles', () => {
    render(<VideoToolNodeOverlay {...props} />);
    expect(handleProps().renderDirections).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
  });

  it('tints the inside and leaves the outside as it is', () => {
    render(<VideoToolNodeOverlay {...props} />);
    expect(screen.getByTestId('video-tool-region-tint')).toHaveClass('bg-status-selected/10');
    expect(screen.queryByTestId('video-tool-region-dim')).toBeNull();
  });

  it('tints in the success colour while the box follows the tracked object', () => {
    render(<VideoToolNodeOverlay {...props} trackedBoxAt={() => ({ x: 0.5, y: 0.25, width: 0.25, height: 0.5 })} />);
    expect(screen.getByTestId('video-tool-region-tint')).toHaveClass('bg-status-success/10');
  });
  // The shared frame hands every release to the tool; erase keeps no box without an area, as its overlay always did.
  it('keeps no box resized to no width', () => {
    const onRegion = vi.fn();
    render(<VideoToolNodeOverlay {...props} onRegion={onRegion} />);
    vi.spyOn(screen.getByTestId('video-tool-node-overlay'), 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}) });
    pointerGesture.resizeStart([1, 0], [30, 20]);
    pointerGesture.resize([1, 0], [10, 20]);
    pointerGesture.resizeEnd();
    expect(onRegion).not.toHaveBeenCalled();
  });
});
