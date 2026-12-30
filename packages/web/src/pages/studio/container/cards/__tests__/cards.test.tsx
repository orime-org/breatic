// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ProjectCard } from '@web/pages/studio/container/cards/ProjectCard';
import type { ContainerProject } from '@web/pages/studio/container/container-types';

const OWNED: ContainerProject = {
  id: 'p1',
  slug: 'secret',
  name: 'Secret Project',
  thumbnailUrl: null,
  myRole: 'owner',
  createdAt: '2026-06-01T00:00:00.000Z',
  archivedAt: null,
  lastOpenedAt: null,
  lastEditedAt: '2026-06-01T00:00:00.000Z',
  canManageMeta: true,
  canDuplicate: true,
  canArchive: false,
  canRestore: false,
  canLeave: false,
  canViewUsage: false,
  copying: false,
};

const SHARED_STUDIO: ContainerProject = {
  id: 'p2',
  slug: 'shared',
  name: 'Shared Project',
  thumbnailUrl: null,
  myRole: 'editor',
  createdAt: '2026-06-01T00:00:00.000Z',
  archivedAt: null,
  lastOpenedAt: null,
  lastEditedAt: '2026-06-01T00:00:00.000Z',
  canManageMeta: false,
  canDuplicate: false,
  canArchive: false,
  canRestore: false,
  canLeave: false,
  canViewUsage: false,
  copying: false,
};

function renderProject(project: ContainerProject) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ProjectCard project={project} timeKind='created' />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const MORE = { name: 'More actions' };

describe('ProjectCard (spec §3.3 + invariant 2 governance gating)', () => {
  it('renders the name and links to /project/{slug}-{uuid}', () => {
    renderProject(SHARED_STUDIO);
    expect(screen.getByText('Shared Project')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/project/shared-p2',
    );
  });

  it('carries no visibility badge', () => {
    // Projects have no visibility.
    renderProject(SHARED_STUDIO);
    expect(screen.queryByText('Studio-visible')).toBeNull();
    expect(screen.queryByText('Private')).toBeNull();
  });

  it('shows the governance menu to the project owner', () => {
    renderProject(OWNED);
    expect(screen.getByRole('button', MORE)).toBeInTheDocument();
  });

  // Which entries the menu holds is the server's answer; a viewer it grants
  // nothing to gets no ⋯ at all.
  it('hides the menu when the server grants the viewer nothing', () => {
    renderProject({ ...SHARED_STUDIO, myRole: 'viewer' });
    expect(screen.queryByRole('button', MORE)).toBeNull();
  });

  it('shows no role and no link for a project the viewer is not on', () => {
    renderProject({ ...SHARED_STUDIO, myRole: null });
    expect(screen.queryByText('Viewer')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('cardmenu overlay matches the neutral mock (chrome radius, 7px inset, 70% black hover)', () => {
    renderProject(OWNED);
    const menu = screen.getByRole('button', MORE);
    // Neutral mock `.cardmenu` was 2px; the design-system rebuild's unified
    // radius scale conforms all chrome affordances to --radius-chrome (6px) via
    // rounded-chrome (see breatic/no-raw-design-values). Inset 7px and the default
    // rgba(0,0,0,.45) -> hover rgba(0,0,0,.7) are unchanged. The 70% black hover
    // is permitted by breatic/hover-pattern (black is a fixed color, not a mode-aware token).
    expect(menu.className).toContain('rounded-chrome');
    expect(menu.className).toContain('inset-e-[7px]');
    expect(menu.className).toContain('top-[7px]');
    expect(menu.className).toContain('bg-black/45');
    expect(menu.className).toContain('hover:bg-black/70');
  });
});

