// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { projectsApi } from '@web/data/api';
import { ApiException } from '@web/data/api/types';
import type { ProjectDetail } from '@web/data/api/projects';
import ProjectPage from '../ProjectPage';

vi.mock('@web/data/api', async original => {
  const real = await original<typeof import('@web/data/api')>();
  return { ...real, projectsApi: { ...real.projectsApi, get: vi.fn() } };
});
vi.mock('@web/data/api/project-join-requests', () => ({
  projectJoinRequestsApi: {
    mine: () =>
      Promise.resolve({
        project: { id: '11111111-1111-4111-8111-111111111111', name: 'Resource test', studioSlug: 'acme', archivedAt: null },
        pendingRequest: null,
      }),
    request: vi.fn(),
    cancelMine: vi.fn(),
  },
}));
// An editor/collab sentinel: reaching this means the resource gate opened.
vi.mock('@web/data/yjs/collab-socket', async original => ({
  ...await original<typeof import('@web/data/yjs/collab-socket')>(),
  CollabSocketProvider: () => <div data-testid='editor'>Editor</div>,
}));
const id = '11111111-1111-4111-8111-111111111111';
const project: ProjectDetail = {
  id, name: 'Resource test', description: null, thumbnailUrl: null, createdAt: '', updatedAt: '',
  studioId: 'studio', studioSlug: 'studio', createdByUserId: 'user', myRole: 'owner', deletedAt: null, archivedAt: null, canManageMeta: true, canRestore: false, canLeave: false, canViewUsage: false, copying: false,
};
function Location() { return <p data-testid='address'>{useLocation().pathname}</p>; }
function setup(suffix = '') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/project/example-${id}${suffix}`]}>
    <Routes><Route path='/project/:projectId/*' element={<ProjectPage />} /><Route path='/studio/:slug/:tab' element={<p>Studio tab</p>} /></Routes>
    <Location />
  </MemoryRouter></QueryClientProvider>);
  return client;
}
beforeEach(() => vi.clearAllMocks());
describe('Project resource entry', () => {
  it('waits for the real resource before mounting the editor', async () => {
    let resolve!: (value: ProjectDetail) => void;
    vi.mocked(projectsApi.get).mockReturnValue(new Promise(done => { resolve = done; }));
    setup('/ignored/nested');
    expect(screen.queryByTestId('editor')).toBeNull();
    await act(async () => resolve(project));
    expect(await screen.findByTestId('editor')).toBeVisible();
    expect(projectsApi.get).toHaveBeenCalledExactlyOnceWith(id);
    expect(screen.getByTestId('address').textContent).toBe(`/project/example-${id}/ignored/nested`);
  });
  it('shows 404 without mounting the editor or rewriting the address', async () => {
    vi.mocked(projectsApi.get).mockRejectedValue(new ApiException({ status: 404, message: 'missing' }));
    setup();
    expect(await screen.findByTestId('not-found-page')).toBeVisible();
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(projectsApi.get).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('address').textContent).toBe(`/project/example-${id}`);
  });
  it('offers to join in place on 403, keeping the address, and cancel goes back to the studio', async () => {
    vi.mocked(projectsApi.get).mockRejectedValue(new ApiException({ status: 403, message: 'forbidden' }));
    setup();
    expect(await screen.findByTestId('join-project-dialog')).toBeVisible();
    expect(screen.queryByTestId('not-found-page')).toBeNull();
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(projectsApi.get).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('address').textContent).toBe(`/project/example-${id}`);

    await screen.findByText(/Resource test/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/studio/acme/projects'));
  });
  it.each([0, 500])('keeps status %s separate from 404 and supports retry', async status => {
    vi.mocked(projectsApi.get).mockRejectedValue(new ApiException({ status, message: 'failed' }));
    setup();
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByTestId('not-found-page')).toBeNull();
    expect(screen.queryByTestId('editor')).toBeNull();
    vi.mocked(projectsApi.get).mockResolvedValue(project);
    expect(screen.getByRole('main')).toHaveClass('grid', 'min-h-screen');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('editor')).toBeVisible();
  });
  it('does not remove a loaded editor on a background server failure', async () => {
    vi.mocked(projectsApi.get).mockResolvedValue(project);
    const client = setup();
    expect(await screen.findByTestId('editor')).toBeVisible();
    vi.mocked(projectsApi.get).mockRejectedValue(new ApiException({ status: 500, message: 'failed' }));
    await act(async () => { await client.invalidateQueries({ queryKey: ['project', id] }); });
    await waitFor(() => expect(client.getQueryState(['project', id])?.status).toBe('error'));
    expect(screen.getByTestId('editor')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
