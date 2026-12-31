// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The Share popover of a Project with no seat left, and an invitation refused after it was open (inner#1040 L1, L8). */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { TierLimitReached } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { projectInvitationsApi } from '@web/data/api/project-invitations';
import { studiosApi } from '@web/data/api/studios';
import { ApiException } from '@web/data/api/types';
import { useTierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { readTierLimits } from '@web/data/tier-limit/tier-room';
import { rereadMembership } from '@web/features/membership/membership-query';
import { ShareDialog } from '@web/pages/project/chrome/top-bar/ShareDialog';
import { useMembershipPanel } from '@web/stores/membership-panel';
import { useUIStore } from '@web/stores';

const PENDING = {
  invitationId: 'i1', invitedUserId: 'u1', name: 'Recipient', email: 'pending@example.test', avatarUrl: null, role: 'viewer',
  invitedByName: 'Owner', expiresAt: '2099-01-01T00:00:00.000Z', awaitingSignup: false,
};
vi.mock('@web/data/api/project-invitations', () => ({
  projectInvitationsApi: { inviteMember: vi.fn(), listPending: vi.fn(), revoke: vi.fn() },
}));
vi.mock('@web/data/api/studios', () => ({
  studiosApi: { listMembers: vi.fn().mockResolvedValue({ members: [], pendingInvitations: [] }) },
}));
vi.mock('@web/stores/current-user', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshCurrentUser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@web/data/tier-limit/tier-room', () => ({ readTierLimits: vi.fn() }));

const FULL: TierLimitReached = { limit: 'project_members', max: 3, remedy: 'upgrade' };

/**
 * Open the popover as the Project's owner, beside something else on the page.
 * @returns The query client under it.
 */
function setup(): QueryClient {
  // The app's own stale time: a seat read on the last opening must not answer this one.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  useUIStore.setState({ shareOpen: true });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ShareDialog projectId='p1' currentUserRole='owner' studioSlug='lumen' members={[]} />
        <button type='button'>elsewhere</button>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readTierLimits).mockResolvedValue([]);
  vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([PENDING] as never);
  useTierLimitPrompt.setState({ prompt: null });
  useMembershipPanel.setState({ open: false });
});

describe('ShareDialog and the collaborator ceiling', () => {
  it('puts the ceiling and the upgrade in place of the form, and keeps the pending invitations', async () => {
    vi.mocked(readTierLimits).mockResolvedValue([FULL]);
    setup();
    expect(await screen.findByTestId('share-full')).toHaveTextContent('3');
    expect(screen.queryByTestId('share-invite-input')).toBeNull();
    expect(screen.queryByTestId('share-send-invite')).toBeNull();
    expect(await screen.findByText(PENDING.email)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Upgrade' }));
    expect(useMembershipPanel.getState().open).toBe(true);
    expect(screen.getByTestId('share-popover')).toBeInTheDocument();
  });

  it('shows neither the form nor the ceiling until the answer is in, on every opening', async () => {
    let answer!: (full: TierLimitReached[]) => void;
    vi.mocked(readTierLimits).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    setup();
    expect(await screen.findByText(PENDING.email)).toBeInTheDocument();
    expect(screen.queryByTestId('share-invite-input')).toBeNull();
    expect(screen.queryByTestId('share-send-invite')).toBeNull();
    await act(async () => answer([]));
    expect(await screen.findByTestId('share-invite-input')).toHaveFocus();
    act(() => useUIStore.setState({ shareOpen: false }));
    await waitFor(() => expect(screen.queryByTestId('share-popover')).toBeNull());
    act(() => useUIStore.setState({ shareOpen: true }));
    expect(await screen.findByTestId('share-popover')).toBeInTheDocument();
    expect(screen.queryByTestId('share-invite-input')).toBeNull();
    // The caret waits with the popover: on the pending row it would show that row's address.
    expect(screen.getByTestId('share-popover')).toHaveFocus();
    await act(async () => answer([FULL]));
    expect(await screen.findByTestId('share-full')).toBeInTheDocument();
  });

  it('gives the form as soon as a plan change under it leaves room', async () => {
    vi.mocked(readTierLimits).mockResolvedValue([FULL]);
    const client = setup();
    await screen.findByTestId('share-full');
    vi.mocked(readTierLimits).mockResolvedValue([]);
    await act(() => rereadMembership(client, 'u1'));
    expect(await screen.findByTestId('share-invite-input')).toBeInTheDocument();
    expect(screen.queryByTestId('share-full')).toBeNull();
  });

  it('leaves the keyboard to the membership panel when the form comes in under it', async () => {
    vi.mocked(readTierLimits).mockResolvedValue([FULL]);
    const client = setup();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Upgrade' }));
    vi.mocked(readTierLimits).mockResolvedValue([]);
    await act(() => rereadMembership(client, 'u1'));
    expect(await screen.findByTestId('share-invite-input')).not.toHaveFocus();
  });

  it('leaves a form being filled in place while a plan change has the seats read again', async () => {
    const user = userEvent.setup();
    const client = setup();
    const input = await screen.findByTestId('share-invite-input');
    await user.type(input, 'new@example.test');
    let answer!: (full: TierLimitReached[]) => void;
    vi.mocked(readTierLimits).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await act(() => rereadMembership(client, 'u1'));
    await waitFor(() => expect(readTierLimits).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('share-invite-input')).toBe(input);
    await act(async () => answer([]));
    expect(screen.getByTestId('share-invite-input')).toBe(input);
    expect(input).toHaveValue('new@example.test');
    expect(input).toHaveFocus();
  });

  it('keeps the form and what is typed while the member list is read again', async () => {
    vi.mocked(studiosApi.listMembers).mockRejectedValueOnce(new Error('unreachable'));
    const user = userEvent.setup();
    setup();
    await user.type(await screen.findByTestId('share-invite-input'), 'new@example.test');
    vi.mocked(readTierLimits).mockImplementation(() => new Promise(() => undefined));
    await user.click(await screen.findByTestId('share-candidates-retry'));
    await waitFor(() => expect(studiosApi.listMembers).toHaveBeenCalledTimes(2));
    expect(readTierLimits).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('share-invite-input')).toHaveValue('new@example.test');
  });

  it('shows the form offline, and keeps it when the connection is back', async () => {
    onlineManager.setOnline(false);
    try {
      setup();
      expect(await screen.findByTestId('share-invite-input')).toBeInTheDocument();
      vi.mocked(readTierLimits).mockImplementation(() => new Promise(() => undefined));
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(projectInvitationsApi.listPending).toHaveBeenCalled());
      expect(screen.getByTestId('share-invite-input')).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('asks about this Project, and shows the form while there is a seat', async () => {
    setup();
    await waitFor(() => expect(readTierLimits).toHaveBeenCalledWith({ limit: 'project_members', projectId: 'p1' }));
    expect(await screen.findByTestId('share-invite-input')).toBeInTheDocument();
  });

  it('keeps the address and says nothing under the form when the last seat went meanwhile', async () => {
    vi.mocked(projectInvitationsApi.inviteMember).mockRejectedValue(
      new ApiException({ status: 409, message: 'Project is full', reason: 'tier_limit_reached' }),
    );
    const user = userEvent.setup();
    setup();
    await user.type(await screen.findByTestId('share-invite-input'), 'new@example.test');
    await user.click(screen.getByTestId('share-send-invite'));
    await waitFor(() => expect(screen.getByTestId('share-send-invite')).not.toHaveAttribute('aria-busy'));
    expect(screen.getByTestId('share-invite-input')).toHaveValue('new@example.test');
    expect(screen.queryByText('Project is full')).toBeNull();
  });

  it('stays open under the plan prompt and closes on a press elsewhere once it is gone', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    setup();
    await screen.findByText(PENDING.email);
    act(() => useTierLimitPrompt.setState({ prompt: { reached: FULL, doing: 'upload', everyStudio: false } }));
    await user.click(screen.getByText('elsewhere'));
    expect(screen.getByTestId('share-popover')).toBeInTheDocument();
    act(() => useTierLimitPrompt.setState({ prompt: null }));
    await user.click(screen.getByText('elsewhere'));
    await waitFor(() => expect(screen.queryByTestId('share-popover')).toBeNull());
  });
});
