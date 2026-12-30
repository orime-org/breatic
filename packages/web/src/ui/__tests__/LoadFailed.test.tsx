// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What says that a block, or a list's next page, could not be read (inner#1045). */

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LoadFailed } from '@web/ui/LoadFailed';
import { NextPageFailed } from '@web/ui/NextPageFailed';

describe('LoadFailed', () => {
  it('draws a frame only where it stands alone', () => {
    const { rerender } = render(<LoadFailed message='down' onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).not.toHaveClass('border');
    rerender(<LoadFailed framed message='down' onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveClass('border');
  });

  it('keeps the button in the text colour inside muted text', () => {
    render(<div className='text-muted-foreground'><LoadFailed message='down' onRetry={vi.fn()} /><NextPageFailed testId='next' onRetry={vi.fn()} /></div>);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toHaveClass('text-foreground');
  });
});
