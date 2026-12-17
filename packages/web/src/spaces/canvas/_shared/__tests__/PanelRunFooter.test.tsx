// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The run row under a panel: the cost line shows only once there is a cost to read (inner#2262 visual review). */

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PanelRunFooter } from '@web/spaces/canvas/_shared/PanelRunFooter';

describe('PanelRunFooter', () => {
  it('shows the cost line with a figure', () => {
    render(<PanelRunFooter creditText='6' runLabel='Run' disabled={false} loading={false} onRun={vi.fn()} creditTestId='cost' runTestId='run' />);
    expect(screen.getByTestId('cost')).toHaveTextContent('6');
  });

  it('shows no cost line, and no lone star, while there is no figure', () => {
    render(<PanelRunFooter creditText='' runLabel='Run' disabled={false} loading={false} onRun={vi.fn()} creditTestId='cost' runTestId='run' />);
    expect(screen.queryByTestId('cost')).toBeNull();
    expect(document.querySelector('[data-icon="credits"]')).toBeNull();
  });
});
