// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import { ShareDialog } from '@web/pages/project/chrome/top-bar/ShareDialog';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { useUIStore } from '@web/stores';
import { ApiException } from '@web/data/api/types';

const PID = '11111111-1111-4111-8111-111111111111';

vi.mock('@web/data/api/project-invitations', () => ({
  projectInvitationsApi: {
    inviteMember: vi.fn(),
    listPending: vi.fn().mockResolvedValue([]),
    revoke: vi.fn(),
  },
}));

vi.mock('@web/data/api/studios', () => ({
  studiosApi: { listMembers: vi.fn().mockResolvedValue({ members: [], pendingInvitations: [] }) },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

import { projectInvitationsApi } from '@web/data/api/project-invitations';
import { toast } from 'sonner';

function AllProviders({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

function setup(props: Partial<React.ComponentProps<typeof ShareDialog>> = {}) {
  useUIStore.setState({ shareOpen: true });
  return render(
    <AllProviders>
      <ShareDialog projectId={PID} currentUserRole='owner' studioSlug='lumen' members={[]} {...props} />
    </AllProviders>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ShareDialog — invite by email flow', () => {
  it('gives the role select the width of the role name, over a minimum (inner#2466)', async () => {
    setup();
    const classes = (await screen.findByTestId('share-invite-role')).className.split(' ');
    expect(classes.filter((c) => c.startsWith('w-'))).toEqual(['w-auto']);
    expect(classes.some((c) => c.startsWith('min-w-'))).toBe(true);
  });

  it('rejects an invalid email format inline (does NOT call API)', async () => {
    const user = userEvent.setup();
    setup();
    await user.type(await screen.findByTestId('share-invite-input'), 'not-an-email');
    await user.click(screen.getByTestId('share-send-invite'));
    expect(projectInvitationsApi.inviteMember).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('sends a valid email + role=viewer (default) to the new invitations endpoint', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockResolvedValueOnce({ ok: true, pendingSignup: false });
    setup();
    await user.type(
      await screen.findByTestId('share-invite-input'),
      'new@example.com',
    );
    await user.click(screen.getByTestId('share-send-invite'));

    await waitFor(() => {
      expect(projectInvitationsApi.inviteMember).toHaveBeenCalledWith(PID, {
        email: 'new@example.com',
        role: 'viewer',
      });
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it('confirms a sent invite with a toast and closes the popover', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockResolvedValueOnce({ ok: true, pendingSignup: false });
    setup();
    await user.type(
      await screen.findByTestId('share-invite-input'),
      'new@example.com',
    );
    await user.click(screen.getByTestId('share-send-invite'));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('share-popover')).toBeNull();
    });
    expect(useUIStore.getState().shareOpen).toBe(false);
  });

  it('keeps the popover open with the error when the invite is rejected', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockRejectedValueOnce(
      new ApiException({ status: 409, code: 'CONFLICT', message: 'Already invited', fromServer: true }),
    );
    setup();
    await user.type(
      await screen.findByTestId('share-invite-input'),
      'new@example.com',
    );
    await user.click(screen.getByTestId('share-send-invite'));

    expect(await screen.findByText(/Already invited/)).toBeInTheDocument();
    expect(screen.getByTestId('share-popover')).toBeInTheDocument();
    expect(screen.getByTestId('share-invite-input')).toHaveValue('new@example.com');
  });

  for (const outcome of ['succeeds', 'fails'] as const) {
    it(`reads the send button busy while inviting, and settles after it ${outcome}`, async () => {
      let settle!: () => void;
      vi.mocked(projectInvitationsApi.inviteMember).mockReturnValueOnce(
        new Promise<Awaited<ReturnType<typeof projectInvitationsApi.inviteMember>>>((resolve, reject) => {
          settle = outcome === 'succeeds' ? () => resolve({ ok: true, pendingSignup: false }) : () => reject(new Error('refused'));
        }),
      );
      const user = userEvent.setup();
      setup();
      await user.type(await screen.findByTestId('share-invite-input'), 'new@example.com');
      const send = screen.getByTestId('share-send-invite');
      await user.click(send);

      await waitFor(() => expect(send).toHaveAttribute('aria-busy', 'true'));
      expect(send).toHaveAttribute('aria-disabled', 'true');
      // The spinner takes the send icon's place rather than joining it.
      expect(send.querySelectorAll('svg')).toHaveLength(1);
      settle();
      if (outcome === 'succeeds') {
        // A sent invite closes the popover, taking the button with it.
        await waitFor(() => expect(send).not.toBeInTheDocument());
      } else {
        await waitFor(() => expect(send).not.toHaveAttribute('aria-busy'));
      }
    });
  }

  it('shows ApiException.message inline when the invite is rejected', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockRejectedValueOnce(
      new ApiException({
        status: 409,
        code: 'CONFLICT',
        message: 'Already a member',
        fromServer: true,
      }),
    );
    setup();
    await user.type(
      await screen.findByTestId('share-invite-input'),
      'new@example.com',
    );
    await user.click(screen.getByTestId('share-send-invite'));

    expect(await screen.findByText(/Already a member/)).toBeInTheDocument();
  });
});

describe('ShareDialog — no public / copy-link control', () => {
  it('does not render the public-link generate / copy / view-all controls', () => {
    setup();
    // The whole public-link mode was removed (#1337): the dialog is invite-only.
    expect(screen.queryByTestId('share-generate-link')).toBeNull();
    expect(screen.queryByTestId('share-copy-link')).toBeNull();
    expect(screen.queryByTestId('share-invite-url')).toBeNull();
    expect(screen.queryByTestId('share-view-all-links')).toBeNull();
    expect(screen.queryByTestId('share-email-disabled-hint')).toBeNull();
  });

  it('keeps the invite section enabled regardless of SMTP config', async () => {
    // The bell notification is the always-delivered path; email is best-effort,
    // so the invite controls are never disabled by an email-config flag.
    setup();
    expect(await screen.findByTestId('share-invite-input')).not.toBeDisabled();
    expect(screen.getByTestId('share-invite-input')).toHaveValue('');
  });
});
