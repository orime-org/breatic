// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, a guard: of what is open when the right to edit is lost, Motion's card on the frame stays, so
 * a user whose role goes down to Commenter goes on reading and writing in it.
 */
import type * as React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { MotionFrameCard } from '@web/spaces/web-animation/MotionFrameCard';

afterEach(() => vi.restoreAllMocks());

describe('MotionFrameCard once the right to edit is lost (inner#2291)', () => {
  it('guard: stays open, is not asked to close, and says nothing', () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
    const onClose = vi.fn();
    const tree = (mayEdit: boolean): React.JSX.Element => (
      <EditRightProvider value={mayEdit}>
        <MotionFrameCard testId='card' point={null} boundary={null} container={null} onClose={onClose}><textarea aria-label='Annotation' defaultValue='Slower here' /></MotionFrameCard>
      </EditRightProvider>
    );
    const { rerender } = render(tree(true));
    expect(screen.getByTestId('card')).toBeInTheDocument();
    rerender(tree(false));
    expect(screen.getByTestId('card')).toBeInTheDocument();
    expect(screen.getByLabelText('Annotation')).toHaveValue('Slower here');
    expect(onClose).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });
});
