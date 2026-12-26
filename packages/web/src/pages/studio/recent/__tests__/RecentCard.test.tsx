// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { RecentCard } from '@web/pages/studio/recent/RecentCard';
import type { RecentItem } from '@web/pages/studio/recent/recent-types';
import { expectNoA11yViolations } from '@web/test-utils/a11y';

const project: RecentItem = {
  id: 'id-1',
  slug: 'cyberpunk-alley',
  name: 'Cyberpunk Alley',
  thumbnailUrl: null,
  lastOpenedAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
  studioId: 's-acme',
  studioName: 'Acme Studio',
  myRole: 'owner',
};

function setup(item: RecentItem = project) {
  return render(
    <MemoryRouter>
      <RecentCard item={item} />
    </MemoryRouter>,
  );
}

describe('RecentCard', () => {
  it('renders the item name', () => {
    setup();
    expect(screen.getByText('Cyberpunk Alley')).toBeInTheDocument();
  });

  it('renders the source studio name (cross-studio provenance)', () => {
    setup();
    expect(screen.getByText('Acme Studio')).toBeInTheDocument();
  });

  it('prefixes the time with the "opened" label (disambiguates from "modified")', () => {
    // The fixture was last opened 30 min ago → en renders "Opened 30 minutes ago".
    setup();
    expect(screen.getByText(/^Opened\b/i)).toBeInTheDocument();
  });

  it('gives the source studio a line of its own, above the opened time and the role', () => {
    setup();
    const studio = screen.getByTestId('item-card-subtitle');
    const meta = screen.getByTestId('item-card-meta');
    expect(studio).toHaveTextContent('Acme Studio');
    expect(meta).not.toContainElement(screen.getByText('Acme Studio'));
    expect(meta).toContainElement(screen.getByText(/^Opened\b/));
    expect(meta).toContainElement(screen.getByText('Owner'));
    expect(studio.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the role as plain meta text, not a bordered badge', () => {
    setup();
    const role = screen.getByText('Owner');
    expect(role.tagName).toBe('SPAN');
    expect(role.className).not.toMatch(/\bborder\b/);
  });

  it('lets the studio name and the opened time truncate, so a long role never overlaps the time (inner#2291)', () => {
    setup();
    expect(screen.getByText('Acme Studio').className).toMatch(/\btruncate\b/);
    expect(screen.getByText(/^Opened\b/).className).toMatch(/\btruncate\b/);
  });

  it('moves the role to a line below when the time and the role do not fit side by side (inner#2466)', () => {
    setup();
    const meta = screen.getByTestId('item-card-meta');
    expect(meta).toHaveClass('flex', 'flex-wrap');
    // A zero basis would let the time shrink forever, and the row would never wrap.
    expect(meta.firstElementChild).toContainElement(screen.getByText(/^Opened\b/));
    expect(meta.firstElementChild).not.toHaveClass('flex-1');
  });

  it('links a project to /project/{slug}-{uuid}', () => {
    setup();
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/project/cyberpunk-alley-id-1',
    );
  });

  it('has no a11y violations', async () => {
    const { container } = setup();
    await expectNoA11yViolations(container);
  });
});
