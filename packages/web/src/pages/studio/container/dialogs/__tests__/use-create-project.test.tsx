// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@web/data/api/projects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/projects')>()),
  projectsApi: { create: vi.fn() },
}));
vi.mock('@web/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
import { projectsApi } from '@web/data/api/projects';
import { ApiException } from '@web/data/api/types';
import { toast } from '@web/lib/toast';
import { useCreateProject } from '@web/pages/studio/container/dialogs/use-create-project';

/** Told when the dialog gets the refusal it stays open on. */
const rejected = vi.fn();

function Harness(): React.JSX.Element {
  const create = useCreateProject([]);
  const location = useLocation();
  return (
    <div>
      <button
        type='button'
        onClick={() => {
          void create({
            name: 'My Project',
            slug: 'my-proj',
            spaceType: 'canvas',
            studioId: 's-1',
          }).catch(rejected);
        }}
      >
        go
      </button>
      <div data-testid='loc'>{location.pathname}</div>
    </div>
  );
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/studio/acme']}>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useCreateProject — navigates INTO the new project (decision B)', () => {
  it('on success, routes to /project/{slug}-{id} (not back to the studio)', async () => {
    vi.mocked(projectsApi.create).mockResolvedValue({
      id: 'new-proj',
      studioId: 's-1',
      name: 'My Project',
      description: null,
      thumbnailUrl: null,
      createdByUserId: 'u-1',
      createdAt: '2026-06-16T00:00:00.000Z',
      updatedAt: '2026-06-16T00:00:00.000Z',
      deletedAt: null, archivedAt: null, canManageMeta: true, canRestore: false, canLeave: false, canViewUsage: false, copying: false,
    });
    setup();
    expect(screen.getByTestId('loc')).toHaveTextContent('/studio/acme');

    screen.getByRole('button', { name: 'go' }).click();

    await waitFor(() =>
      expect(screen.getByTestId('loc')).toHaveTextContent(
        '/project/my-proj-new-proj',
      ),
    );
    expect(projectsApi.create).toHaveBeenCalledWith(
      expect.objectContaining({ studioId: 's-1', slug: 'my-proj' }),
      expect.any(String),
    );
  });

  it('leaves a full Studio to the plan prompt, and toasts any other refusal', async () => {
    const full = new ApiException({ status: 409, message: 'Studio is full', reason: 'tier_limit_reached', fromServer: true });
    vi.mocked(projectsApi.create).mockRejectedValueOnce(full).mockRejectedValueOnce(new ApiException({ status: 409, message: 'Not now', fromServer: true }));
    setup();
    screen.getByRole('button', { name: 'go' }).click();
    await waitFor(() => expect(rejected).toHaveBeenCalledWith(full));
    expect(toast.error).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'go' }).click();
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
  });

  it('toasts the headline alone for an answer our server did not write', async () => {
    vi.mocked(projectsApi.create).mockRejectedValueOnce(new ApiException({ status: 403, message: 'Request failed with status code 403', fromServer: false }));
    setup();
    screen.getByRole('button', { name: 'go' }).click();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Couldn\'t create the project', { description: undefined }));
  });

  // inner#1490: one press, one project, however often it is pressed while
  // the first is out.
  it('creates one project for presses made while the first is out', async () => {
    vi.mocked(projectsApi.create).mockReturnValue(new Promise(() => {}));
    setup();
    screen.getByRole('button', { name: 'go' }).click();
    await waitFor(() => expect(projectsApi.create).toHaveBeenCalledTimes(1));
    screen.getByRole('button', { name: 'go' }).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(projectsApi.create).toHaveBeenCalledTimes(1);
  });
});
