// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The title of a text node open full screen is the node's name, which the user
 * wrote (inner#2466): the box that cuts it takes its direction, so in Arabic a
 * Latin name is cut at its end and not its beginning.
 */

import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { TextFullscreen } from '@web/spaces/canvas/nodes/_shared/TextFullscreen';

it('cuts the node’s name in its own direction', () => {
  render(<TooltipProvider><TextFullscreen title='Dock at night, second draft' onClose={vi.fn()}><p>Body</p></TextFullscreen></TooltipProvider>);
  expect(screen.getByText('Dock at night, second draft').closest('.truncate')).toHaveAttribute('dir', 'auto');
});
