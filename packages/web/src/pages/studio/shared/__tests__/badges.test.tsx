// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import {
  RoleBadge,
  StudioTypePill,
} from '@web/pages/studio/shared/badges';

// Boot locale is English (vitest.setup seeds en + setLocale('en')). Every
// badge must carry TEXT, not color alone (spec §3.5 a11y).
describe('studio badges (spec §3.5)', () => {
  it('role badge labels the role', () => {
    const { rerender } = render(<RoleBadge itemRole='owner' />);
    expect(screen.getByText('Owner')).toBeInTheDocument();
    rerender(<RoleBadge itemRole='viewer' />);
    expect(screen.getByText('Viewer')).toBeInTheDocument();
  });

  it('role badge labels a commenter Commenter, not Viewer', () => {
    render(<RoleBadge itemRole='commenter' />);
    expect(screen.getByText('Commenter')).toBeInTheDocument();
    expect(screen.queryByText('Viewer')).toBeNull();
  });

  it('studio type pill labels personal and team', () => {
    const { rerender } = render(<StudioTypePill type='team' />);
    expect(screen.getByText('Team')).toBeInTheDocument();
    rerender(<StudioTypePill type='personal' />);
    expect(screen.getByText('Personal')).toBeInTheDocument();
  });
});
