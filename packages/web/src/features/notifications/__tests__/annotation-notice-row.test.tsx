// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: the two annotation notices in the bell. Each names who wrote and in which Space, shows the words written,
 * and opens the annotation: the row is marked read and the user is taken to the Project, carrying which annotation to
 * open.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type * as ReactRouter from 'react-router-dom';

import { BellMenu } from '@web/features/notifications/BellMenu';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { useCurrentUserStore } from '@web/stores';

const navigateMock = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof ReactRouter>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock('@web/data/api/notifications', () => ({
  notificationsApi: { list: vi.fn(), count: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() },
  EMPTY_RESOLVED: { users: {}, studios: {}, projects: {} },
}));

import { notificationsApi } from '@web/data/api/notifications';
import type { NotificationType } from '@web/data/api/notifications';

const PID = '11111111-1111-4111-8111-111111111111';
const SPACE = '33333333-3333-4333-8333-333333333333';
const ALEX = '44444444-4444-4444-8444-444444444444';

/**
 * One annotation notice.
 * @param id - Its id.
 * @param type - Mention or reply.
 * @returns The notice.
 */
function notice(
  id: string,
  type: NotificationType,
  target: Record<string, string> = { surface: 'document', threadId: 't1' },
): Record<string, unknown> {
  return {
    id,
    userId: 'u-self',
    type,
    payload: {
      fromUserId: ALEX,
      space: { id: SPACE, name: 'Script', type: target.surface === 'document' ? 'document' : 'canvas' },
      target,
      excerpt: 'please look at @Bo',
    },
    projectId: PID,
    readAt: null,
    expiresAt: null,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    deletedAt: null,
  };
}

/**
 * Opens the bell over the given notices.
 * @param items - The notices.
 * @param projects - The Projects the notices name, as the list resolves them.
 * @returns The user driving it.
 */
async function openBell(items: Array<Record<string, unknown>>, projects: Record<string, { slug: string; name: string; deleted: boolean }> = {}): Promise<ReturnType<typeof userEvent.setup>> {
  vi.mocked(notificationsApi.list).mockResolvedValue({
    items: items as never,
    resolved: { users: { [ALEX]: { slug: 'alex', name: 'Alex', deleted: false } }, studios: {}, projects },
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <BellMenu />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByTestId('bell-trigger'));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  useCurrentUserStore.setState({ user: { id: 'u-self', name: 'Self', email: 'self@x.example', personalStudio: null, membershipTier: 'base' } });
  vi.mocked(notificationsApi.markRead).mockResolvedValue(undefined as never);
});

describe('annotation notices in the bell', () => {
  it('says who mentioned you in which Space, with the words written', async () => {
    await openBell([notice('n1', 'annotation.mention')]);
    const headline = await screen.findByTestId('bell-notification-headline-n1');
    expect(headline).toHaveTextContent('Alex');
    expect(headline).toHaveTextContent('Script');
    expect(screen.getByText('please look at @Bo')).toBeInTheDocument();
    expect(screen.getByTestId('bell-notification-n1')).toHaveTextContent('@');
  });

  it('cuts the words written at the end of their own direction (inner#2466)', async () => {
    await openBell([notice('n1', 'annotation.mention')]);
    const words = await screen.findByText('please look at @Bo');
    expect(words).toHaveClass('truncate');
    expect(words).toHaveAttribute('dir', 'auto');
  });

  it('says who replied in which Space', async () => {
    await openBell([notice('n2', 'annotation.reply')]);
    const headline = await screen.findByTestId('bell-notification-headline-n2');
    expect(headline).toHaveTextContent('Alex');
    expect(headline).toHaveTextContent('Script');
  });

  it('calls a reply in a Document a comment, as the Document itself does', async () => {
    await openBell([notice('n2', 'annotation.reply')]);
    const headline = await screen.findByTestId('bell-notification-headline-n2');
    expect(headline).toHaveTextContent('replied to a comment in');
  });

  it('calls a reply on the canvas an annotation, as the canvas does', async () => {
    await openBell([notice('n3', 'annotation.reply', { surface: 'canvas-sticky', nodeId: 'node-1' })]);
    const headline = await screen.findByTestId('bell-notification-headline-n3');
    expect(headline).toHaveTextContent('replied to an annotation in');
  });

  it('draws Open as an outline button, as weighty as Mark read; a filled one is for requests waiting on the user (inner#2342 visual 6)', async () => {
    await openBell([notice('n1', 'annotation.mention')]);
    const open = await screen.findByTestId('bell-open-annotation-n1');
    expect(open.className).toContain('border-border');
    expect(open.className).not.toContain('bg-primary');
  });

  it('marks the notice read and takes the user to the Project with the annotation to open', async () => {
    const user = await openBell([notice('n1', 'annotation.mention')]);
    await user.click(await screen.findByTestId('bell-open-annotation-n1'));
    await waitFor(() => expect(notificationsApi.markRead).toHaveBeenCalledWith('n1'));
    expect(navigateMock).toHaveBeenCalledWith(`/project/${PID}`, {
      state: { annotationOpen: { spaceId: SPACE, target: { surface: 'document', threadId: 't1' } } },
    });
  });

  it('opens the Project at the address it is known by elsewhere', async () => {
    const user = await openBell([notice('n3', 'annotation.reply')], { [PID]: { slug: 'shorts', name: 'Shorts', deleted: false } });
    await user.click(await screen.findByTestId('bell-open-annotation-n3'));
    expect(navigateMock).toHaveBeenCalledWith(`/project/shorts-${PID}`, expect.anything());
  });
});
