// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The share popover lists the members of the Studio that houses the Project, so the Owner can pick several of them
 * and invite them without typing addresses (inner#2290).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';
import { setLocale, t, type PendingProjectInvitationSummary, type StudioMemberSummary } from '@breatic/shared';

import { ShareDialog } from '@web/pages/project/chrome/top-bar/ShareDialog';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { useUIStore } from '@web/stores';
import { ApiException } from '@web/data/api/types';
import type { Member } from '@web/data/api/members';
import { expectOnlyValueCut } from '@web/test-utils/__tests__/one-piece';
import { expectCutAtItsEnd } from '@web/test-utils/__tests__/own-direction-layout';

const PID = '11111111-1111-4111-8111-111111111111';
const SLUG = 'lumen';

vi.mock('@web/data/api/project-invitations', () => ({
  projectInvitationsApi: {
    inviteMember: vi.fn(),
    listPending: vi.fn(),
    revoke: vi.fn(),
  },
}));

vi.mock('@web/data/api/studios', () => ({
  studiosApi: { listMembers: vi.fn() },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

import { projectInvitationsApi } from '@web/data/api/project-invitations';
import { studiosApi } from '@web/data/api/studios';
import { toast } from 'sonner';

function studioMember(userId: string, name: string, email: string): StudioMemberSummary {
  return { userId, name, email, avatarUrl: null, role: 'guest', addedAt: '2026-12-01T00:00:00.000Z' };
}

const OWNER = studioMember('u-owner', 'Owner Person', 'owner@studio.test');
const EDITOR = studioMember('u-editor', 'Lin Xiaoyu', 'lin@studio.test');
const INVITED = studioMember('u-invited', 'Chen Wei', 'chen@studio.test');
const ZHOU = studioMember('u-zhou', 'Zhou Ke', 'zhou@studio.test');
const MAYA = studioMember('u-maya', 'Maya Patel', 'maya@studio.test');
const TEAM = [OWNER, EDITOR, INVITED, ZHOU, MAYA];

const MEMBERS: Member[] = [
  { id: 'u-owner', userId: 'u-owner', name: 'Owner Person', email: 'owner@studio.test', role: 'owner' },
  { id: 'u-editor', userId: 'u-editor', name: 'Lin Xiaoyu', email: 'lin@studio.test', role: 'editor' },
];

function pending(invitedUserId: string | null, name: string, email: string): PendingProjectInvitationSummary {
  return {
    invitationId: `inv-${email}`, invitedUserId, awaitingSignup: invitedUserId === null, name, email,
    avatarUrl: null, role: 'viewer', invitedByName: 'Owner Person', expiresAt: '2026-12-13T00:00:00.000Z',
  };
}

let client: QueryClient;

function setup(studio: StudioMemberSummary[] = TEAM) {
  vi.mocked(studiosApi.listMembers).mockResolvedValue({ members: studio, pendingInvitations: [] });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  useUIStore.setState({ shareOpen: true });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ShareDialog projectId={PID} currentUserRole='owner' studioSlug={SLUG} members={MEMBERS} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const row = (key: string): HTMLElement => screen.getByTestId(`share-candidate-${key}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([pending('u-invited', 'Chen Wei', 'chen@studio.test')]);
});

describe('ShareDialog — Studio member list', () => {
  it('lists every member of the Studio the Project lives in', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    expect(studiosApi.listMembers).toHaveBeenCalledWith(SLUG);
    for (const m of TEAM) {
      expect(within(row(m.userId)).getByText(m.name)).toBeInTheDocument();
      expect(within(row(m.userId)).getByText(m.email)).toBeInTheDocument();
    }
  });

  it('cuts a long name and address at their end (inner#2466)', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    for (const words of [ZHOU.name, ZHOU.email]) expectCutAtItsEnd(within(row(ZHOU.userId)).getByText(words));
  });

  it('marks Project members and invited people and does not let them be picked', async () => {
    const user = userEvent.setup();
    setup();
    await waitFor(() => expect(row('u-invited')).toHaveAttribute('data-state', 'invited'));
    expect(row('u-owner')).toHaveAttribute('data-state', 'member');
    expect(row('u-editor')).toHaveAttribute('data-state', 'member');
    expect(row('u-zhou')).toHaveAttribute('data-state', 'open');

    await user.click(row('u-editor'));
    await user.click(row('u-invited'));
    expect(row('u-editor')).not.toHaveAttribute('data-picked');
    expect(screen.getByTestId('share-send-invite')).toBeDisabled();
    // A picked person stays listed whatever is typed, so a search that matches neither shows whether they were picked.
    await user.type(await screen.findByTestId('share-invite-input'), 'zhou');
    expect(screen.queryByTestId('share-candidate-u-editor')).toBeNull();
    expect(screen.queryByTestId('share-candidate-u-invited')).toBeNull();
  });

  it('lists the people who can be picked above those who cannot', async () => {
    setup();
    await waitFor(() => expect(row('u-invited')).toHaveAttribute('data-state', 'invited'));
    const order = screen.getAllByTestId(/^share-candidate-/).map((el) => el.getAttribute('data-testid'));
    expect(order).toEqual([
      'share-candidate-u-zhou',
      'share-candidate-u-maya',
      'share-candidate-u-owner',
      'share-candidate-u-editor',
      'share-candidate-u-invited',
    ]);
  });

  it('starts a row that cannot be picked at its avatar and pushes its state to the row end', async () => {
    setup();
    await waitFor(() => expect(row('u-owner')).toHaveAttribute('data-state', 'member'));
    expect(within(row('u-zhou')).queryByRole('checkbox', { hidden: true })).not.toBeNull();
    for (const key of ['u-owner', 'u-editor', 'u-invited']) {
      expect(within(row(key)).queryByRole('checkbox', { hidden: true })).toBeNull();
      const badge = within(row(key)).getByTestId('share-row-state');
      expect(badge.className).toContain('ms-auto');
    }
  });

  it('filters the list by name or address as the Owner types', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    await user.type(await screen.findByTestId('share-invite-input'), 'maya');
    expect(screen.queryByTestId('share-candidate-u-zhou')).toBeNull();
    expect(row('u-maya')).toBeInTheDocument();

    await user.clear(await screen.findByTestId('share-invite-input'));
    await user.type(await screen.findByTestId('share-invite-input'), 'nobody-here');
    expect(await screen.findByTestId('share-candidates-no-match')).toBeInTheDocument();
  });

  it('invites every picked person with the chosen role and closes when all succeed', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockResolvedValue({ ok: true, pendingSignup: false });
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    await user.click(row('u-maya'));
    expect(screen.getByTestId('share-send-invite')).toHaveTextContent('2');

    await user.click(screen.getByTestId('share-send-invite'));
    await waitFor(() => expect(projectInvitationsApi.inviteMember).toHaveBeenCalledTimes(2));
    expect(projectInvitationsApi.inviteMember).toHaveBeenCalledWith(PID, { email: 'zhou@studio.test', role: 'viewer' });
    expect(projectInvitationsApi.inviteMember).toHaveBeenCalledWith(PID, { email: 'maya@studio.test', role: 'viewer' });
    await waitFor(() => expect(useUIStore.getState().shareOpen).toBe(false));
    expect(toast.success).toHaveBeenCalled();
  });

  it('keeps the popover open after a partial failure, with the reason on the failed row', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockImplementation(async (_pid, body) => {
      if (body.email === 'maya@studio.test') {
        throw new ApiException({ status: 409, code: 'CONFLICT', message: 'Collaborator limit reached', fromServer: true });
      }
      return { ok: true, pendingSignup: false };
    });
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    await user.click(row('u-maya'));
    vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([
      pending('u-invited', 'Chen Wei', 'chen@studio.test'),
      pending('u-zhou', 'Zhou Ke', 'zhou@studio.test'),
    ]);
    await user.click(screen.getByTestId('share-send-invite'));

    expect(await within(row('u-maya')).findByText('Collaborator limit reached')).toBeInTheDocument();
    expect(useUIStore.getState().shareOpen).toBe(true);
    expect(row('u-maya')).toHaveAttribute('data-picked', 'true');
    await waitFor(() => expect(row('u-zhou')).toHaveAttribute('data-state', 'invited'));
    expect(screen.getByTestId('share-send-invite')).toHaveTextContent('1');
  });

  it('sends to a complete address typed in the box, alone or together with picked people', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockResolvedValue({ ok: true, pendingSignup: false });
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    await user.type(await screen.findByTestId('share-invite-input'), 'guest@outside.test');
    expect(row('email:guest@outside.test')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('share-send-invite')).toHaveTextContent('2');

    await user.click(screen.getByTestId('share-send-invite'));
    await waitFor(() => expect(projectInvitationsApi.inviteMember).toHaveBeenCalledTimes(2));
    expect(projectInvitationsApi.inviteMember).toHaveBeenCalledWith(PID, { email: 'guest@outside.test', role: 'viewer' });
  });

  it('says there is nobody else when the Owner is the only Studio member, and still invites by address', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockResolvedValue({ ok: true, pendingSignup: true });
    setup([OWNER]);
    expect(await screen.findByTestId('share-candidates-empty')).toBeInTheDocument();
    await user.type(await screen.findByTestId('share-invite-input'), 'friend@outside.test');
    await user.click(screen.getByTestId('share-send-invite'));
    await waitFor(() => expect(projectInvitationsApi.inviteMember).toHaveBeenCalledWith(PID, { email: 'friend@outside.test', role: 'viewer' }));
  });

  it('shows the error with a retry when the Studio member list cannot be read', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(studiosApi.listMembers).mockReset();
    vi.mocked(studiosApi.listMembers).mockRejectedValueOnce(
      new ApiException({ status: 503, code: 'UNAVAILABLE', message: 'Members unavailable', fromServer: true }),
    );
    await client.resetQueries({ queryKey: ['studio', SLUG, 'members'] });
    expect(await screen.findByText('Members unavailable')).toBeInTheDocument();

    vi.mocked(studiosApi.listMembers).mockResolvedValueOnce({ members: TEAM, pendingInvitations: [] });
    await user.click(screen.getByTestId('share-candidates-retry'));
    expect(await screen.findByTestId('share-candidate-u-zhou')).toBeInTheDocument();
  });

  it('re-reads the Project roster and pending invitations when it opens', async () => {
    useUIStore.setState({ shareOpen: false });
    vi.mocked(studiosApi.listMembers).mockResolvedValue({ members: TEAM, pendingInvitations: [] });
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ShareDialog projectId={PID} currentUserRole='owner' studioSlug={SLUG} members={MEMBERS} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(invalidate).not.toHaveBeenCalled();
    useUIStore.setState({ shareOpen: true });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-members', PID] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project', PID, 'invitations'] });
  });
  it('counts and sends only picks that can still be invited when the pending list arrives late', async () => {
    const user = userEvent.setup();
    let release!: (rows: PendingProjectInvitationSummary[]) => void;
    vi.mocked(projectInvitationsApi.listPending).mockReturnValue(new Promise((resolve) => { release = resolve; }));
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-invited'));
    await user.click(row('u-zhou'));
    expect(screen.getByTestId('share-send-invite')).toHaveTextContent('2');
    release([pending('u-invited', 'Chen Wei', 'chen@studio.test')]);
    await waitFor(() => expect(row('u-invited')).toHaveAttribute('data-state', 'invited'));
    expect(row('u-invited')).not.toHaveAttribute('data-picked');
    expect(screen.getByTestId('share-send-invite')).toHaveTextContent('1');
  });

  it('says why a typed address of a Project member or an invited person cannot be invited', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    await user.type(await screen.findByTestId('share-invite-input'), 'lin@studio.test');
    await user.click(screen.getByTestId('share-send-invite'));
    expect(screen.getByRole('alert')).toHaveTextContent(t('server.project.already_member'));
    await user.clear(await screen.findByTestId('share-invite-input'));
    await user.type(await screen.findByTestId('share-invite-input'), 'CHEN@studio.test');
    await user.click(screen.getByTestId('share-send-invite'));
    expect(screen.getByRole('alert')).toHaveTextContent(t('server.project.already_invited'));
    expect(projectInvitationsApi.inviteMember).not.toHaveBeenCalled();
  });

  it('shows a refused reason while the Studio member list could not be read', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.inviteMember).mockRejectedValue(
      new ApiException({ status: 404, code: 'NOT_FOUND', message: 'Not registered', fromServer: true }),
    );
    setup();
    vi.mocked(studiosApi.listMembers).mockReset();
    vi.mocked(studiosApi.listMembers).mockRejectedValue(
      new ApiException({ status: 503, code: 'UNAVAILABLE', message: 'Members unavailable', fromServer: true }),
    );
    await client.resetQueries({ queryKey: ['studio', SLUG, 'members'] });
    await screen.findByText('Members unavailable');
    await user.type(await screen.findByTestId('share-invite-input'), 'new@outside.test');
    await user.click(screen.getByTestId('share-send-invite'));
    expect(await screen.findByText('Not registered')).toBeInTheDocument();
  });

  it('reads the Project again on retry, so a renamed Studio is found', async () => {
    const user = userEvent.setup();
    setup();
    vi.mocked(studiosApi.listMembers).mockReset();
    vi.mocked(studiosApi.listMembers).mockRejectedValue(
      new ApiException({ status: 404, code: 'NOT_FOUND', message: 'Not found', fromServer: true }),
    );
    await client.resetQueries({ queryKey: ['studio', SLUG, 'members'] });
    await screen.findByText('Not found');
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await user.click(screen.getByTestId('share-candidates-retry'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project', PID] });
  });

  it('makes a person pickable again once their invitation is revoked', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.revoke).mockResolvedValue({ ok: true });
    setup();
    await waitFor(() => expect(row('u-invited')).toHaveAttribute('data-state', 'invited'));
    vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([]);
    await user.click(within(screen.getByTestId('share-invitation-inv-chen@studio.test')).getByRole('button'));
    await waitFor(() => expect(row('u-invited')).toHaveAttribute('data-state', 'open'));
  });

  it('stays open while invites are on their way, so every refusal is still shown', async () => {
    const user = userEvent.setup();
    let refuse: (reason: unknown) => void = () => undefined;
    vi.mocked(projectInvitationsApi.inviteMember).mockImplementation(() => new Promise((_resolve, reject) => {
      refuse = reject;
    }));
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    await user.click(screen.getByTestId('share-send-invite'));
    await waitFor(() => expect(projectInvitationsApi.inviteMember).toHaveBeenCalledTimes(1));

    await user.keyboard('{Escape}');
    expect(useUIStore.getState().shareOpen).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(useUIStore.getState().shareOpen).toBe(true);

    refuse(new ApiException({ status: 409, code: 'CONFLICT', message: 'Collaborator limit reached', fromServer: true }));
    expect(await within(row('u-zhou')).findByText('Collaborator limit reached')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(useUIStore.getState().shareOpen).toBe(false);
  });

  it('does not say nothing matched once the typed address is ticked', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    await user.type(await screen.findByTestId('share-invite-input'), 'guest@outside.test');
    await user.click(row('email:guest@outside.test'));
    expect(row('email:guest@outside.test')).toHaveAttribute('data-picked', 'true');
    expect(screen.queryByTestId('share-candidates-no-match')).toBeNull();
  });

  it('lifts the email of the hovered row to the hovered-row text colour', async () => {
    setup();
    const open = await screen.findByTestId('share-candidate-u-zhou');
    expect(open.className).toContain('group/row');
    expect(within(open).getByText('zhou@studio.test').className).toContain('group-hover/row:text-row-foreground-muted');
  });

  it('shows an address with no account behind it as an envelope, with the typed address in bold', async () => {
    const user = userEvent.setup();
    vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([pending(null, 'later@outside.test', 'later@outside.test')]);
    setup();
    expect(within(await screen.findByTestId('share-candidate-u-zhou')).queryByTestId('share-address-avatar')).toBeNull();
    await user.type(await screen.findByTestId('share-invite-input'), 'guest@outside.test');
    const outside = row('email:guest@outside.test');
    expect(within(outside).getByTestId('share-address-avatar')).toBeInTheDocument();
    expect(within(outside).getByText('guest@outside.test')).toHaveClass('font-semibold');
    const invitation = await screen.findByTestId('share-invitation-inv-later@outside.test');
    expect(within(invitation).getByTestId('share-address-avatar')).toBeInTheDocument();
  });

  it.each([
    ['en', /^Invite\s*guest@outside\.test$/],
    ['ar', /^دعوة\s*guest@outside\.test$/],
    ['ja', /^guest@outside\.test\s*を招待$/],
  ])('cuts only the address of an outside row, the words around it in the language\'s order (%s, inner#2466)', async (locale, line) => {
    setLocale(locale);
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    await user.type(await screen.findByTestId('share-invite-input'), 'guest@outside.test');
    const outside = row('email:guest@outside.test');
    expect(outside.textContent).toMatch(line);
    expectOnlyValueCut(outside, 'guest@outside.test', 'ltr');
  });

  it('gives the outside address row the whole row width', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    await user.type(await screen.findByTestId('share-invite-input'), 'guest@outside.test');
    const text = within(row('email:guest@outside.test')).getByText('guest@outside.test').closest('.flex-1');
    expect(text?.className).toContain('w-0');
    expect(text?.className).not.toContain('max-w-56');
  });

  it('writes a sign-up badge as one piece of text, so the spaces around the dot stay', async () => {
    vi.mocked(projectInvitationsApi.listPending).mockResolvedValue([pending(null, 'later@outside.test', 'later@outside.test')]);
    setup();
    const invitation = await screen.findByTestId('share-invitation-inv-later@outside.test');
    const badge = within(invitation).getByText(/·/);
    expect(badge.childNodes).toHaveLength(1);
  });

  it('keeps the box and the role as tall as the send button', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    expect(screen.getByTestId('share-invite-input').className).not.toMatch(/\bh-8\b/);
    expect(screen.getByTestId('share-invite-role').className).not.toMatch(/\bh-8\b/);
  });

  it('keeps the send button at the bottom edge while the list scrolls', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    expect(screen.getByTestId('share-send-invite').parentElement?.className).toContain('sticky');
  });

  it('scrolls the member list with the rest of the popover, not on its own', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    const viewports = screen.getByTestId('share-popover').querySelectorAll('[data-radix-scroll-area-viewport]');
    for (const viewport of viewports) expect(viewport.className).not.toMatch(/max-h-/);
  });

  it('leaves Home and End to the text box', async () => {
    setup();
    await screen.findByTestId('share-candidate-u-zhou');
    const box = await screen.findByTestId('share-invite-input');
    expect(fireEvent.keyDown(box, { key: 'Home' })).toBe(true);
    expect(fireEvent.keyDown(box, { key: 'End' })).toBe(true);
  });

  it('keeps the caret in the box after a row is clicked, so typing goes on', async () => {
    const user = userEvent.setup();
    setup();
    const box = await screen.findByTestId('share-invite-input');
    await user.click(box);
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    expect(row('u-zhou')).toHaveAttribute('data-picked', 'true');
    expect(document.activeElement).toBe(box);
    await user.keyboard('maya');
    expect(box).toHaveValue('maya');
  });

  it('says nothing matched while picked people stay listed', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByTestId('share-candidate-u-zhou'));
    await user.type(await screen.findByTestId('share-invite-input'), 'nobody-here');
    expect(row('u-zhou')).toBeInTheDocument();
    expect(await screen.findByTestId('share-candidates-no-match')).toBeInTheDocument();
  });
});
