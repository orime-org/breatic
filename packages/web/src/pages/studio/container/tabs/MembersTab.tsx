// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@web/components/ui/alert-dialog';
import { Button } from '@web/components/ui/button';
import {
  studiosApi,
  type GrantableStudioRole,
} from '@web/data/api/studios';
import { ApiException } from '@web/data/api/types';
import { isTierLimitRefusal } from '@web/data/tier-limit/tier-limit-prompt';
import { withTierRoom } from '@web/data/tier-limit/tier-room';
import type { PendingInvitationSummary } from '@breatic/shared';
import { useTranslation } from '@web/i18n/use-translation';
import { ContainerToolbar } from '@web/pages/studio/container/ContainerToolbar';
import { InviteMemberDialog } from '@web/pages/studio/container/dialogs/InviteMemberDialog';
import { MemberRowMenu } from '@web/pages/studio/container/tabs/MemberRowMenu';
import type { StudioMember } from '@web/pages/studio/container/container-types';
import type {
  StudioRole,
  StudioType,
} from '@web/pages/studio/shared/studio-types';
import { StudioAvatar } from '@web/ui/StudioAvatar';
import { formatLocalDay } from '@web/lib/format-day';

interface MembersTabProps {
  /** The studio's id, which its member ceiling is asked by. */
  studioId: string;
  /** The studio's URL handle — the path param for every member mutation. */
  slug: string;
  members: readonly StudioMember[];
  /**
   * In-flight pending invitations (admins only; non-admins get an empty list).
   * Rendered in a separate "invited" section with a revoke action.
   */
  pendingInvitations: readonly PendingInvitationSummary[];
  /** Invite / remove / role changes are Admin-only (DD §5.2); `null` = non-member. */
  studioRole: StudioRole | null;
  /**
   * Personal studios are permanently single-member (decision A, 2026-06-08): the tab
   * is read-only — no invite button, no per-member actions.
   */
  studioType: StudioType;
}

/** The member targeted by a confirm dialog, tagged with which action. */
type Confirm = { kind: 'remove'; member: StudioMember } | null;

/**
 * The Members tab (spec §3.7). Lists members (avatar / name / email / studio
 * role / join date). For a **team** studio the "Invite member" action + the
 * per-member row menu show to Admins only (DD §5.2). A **personal** studio is
 * single-member: a read-only roster (just the creator) with no invite and no row
 * actions, plus a note that personal studios cannot invite (decision A, 2026-06-08).
 *
 * Member management (slice 3) is owned here: invite / change-role / remove /
 * transfer-admin run as React Query mutations that invalidate the shared
 * members query (`['studio', slug, 'members']`, the same key
 * `StudioContainerPage` reads) on success, so the table refetches the
 * authoritative server state — no optimistic cache writes, which avoids the
 * microtask-race trap (.claude/skills/react-state-traps/SKILL.md#optimistic-updates-and-local-drafts)
 * entirely. Destructive actions (remove, transfer-admin) route through a
 * confirm dialog; errors surface as a `sonner` toast, except the invite dialog
 * which shows server errors inline.
 * @param props the studio slug, members, pending invitations, and the viewer's
 *   studio role and type.
 * @param props.studioId the studio's id.
 * @param props.slug the studio's URL handle.
 * @param props.members the studio members.
 * @param props.pendingInvitations in-flight pending invitations (admins only).
 * @param props.studioRole the viewer's studio role.
 * @param props.studioType whether the studio is personal or team.
 * @returns the Members tab content.
 */
export function MembersTab({
  studioId,
  slug,
  members,
  pendingInvitations,
  studioRole,
  studioType,
}: MembersTabProps): React.JSX.Element {
  const t = useTranslation();
  const queryClient = useQueryClient();
  // Manage = invite + per-member actions. Off for personal studios (always
  // single-member) and for non-admins.
  const canManage = studioRole === 'admin' && studioType === 'team';

  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  /** An edited email is no longer the one the server error was about. */
  const clearInviteError = React.useCallback((): void => setInviteError(null), []);
  const [confirm, setConfirm] = React.useState<Confirm>(null);

  /**
   * Refetch the authoritative members list after a successful mutation.
   * @returns once the members query has been invalidated.
   */
  const invalidateMembers = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: ['studio', slug, 'members'] });

  const inviteMutation = useMutation({
    mutationFn: (input: { email: string; role: GrantableStudioRole }) =>
      studiosApi.inviteMember(slug, input),
    onSuccess: async (result, input) => {
      await invalidateMembers();
      setInviteOpen(false);
      setInviteError(null);
      toast.success(result?.pendingSignup
        ? withNames(t, 'studio.container.members.inviteSentPendingSignup', { email: input.email })
        : t('studio.container.members.inviteSent'));
    },
    onError: (err) => {
      // Invite errors stay inline in the dialog (404 email not registered / 409
      // already a member) so the admin can correct the email without retyping.
      // A full studio is told by the prompt over it.
      if (isTierLimitRefusal(err)) setInviteError(null);
      else setInviteError(err instanceof ApiException ? err.message : t('studio.container.members.inviteFailed'));
    },
  });

  const roleMutation = useMutation({
    mutationFn: (input: { userId: string; role: GrantableStudioRole }) =>
      studiosApi.updateMemberRole(slug, input.userId, { role: input.role }),
    onSuccess: async () => {
      await invalidateMembers();
      toast.success(t('studio.container.members.roleUpdated'));
    },
    onError: (err) => toast.error(errorMessage(err, t)),
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => studiosApi.removeMember(slug, userId),
    onSuccess: async (_result, userId) => {
      await invalidateMembers();
      // Close the dialog only when it still shows the member this answer is
      // for; a confirmation opened for someone else meanwhile stays open.
      setConfirm((c) => (c?.member.id === userId ? null : c));
      toast.success(t('studio.container.members.removeSuccess'));
    },
    onError: (err) => toast.error(errorMessage(err, t)),
  });

  const revokeKey = ['studio', 'revoke-invitation', slug];
  const revokeMutation = useMutation({
    mutationKey: revokeKey,
    mutationFn: (invitationId: string) =>
      studiosApi.revokeInvitation(slug, invitationId),
    onSuccess: async () => {
      await invalidateMembers();
      toast.success(t('studio.container.members.revokeSuccess'));
    },
    onError: (err) => toast.error(errorMessage(err, t)),
  });
  // Every invitation whose own revoke is still out — one entry per request,
  // so revoking a second invitation never ends the first one's wait.
  const revokingIds = useMutationState({
    filters: { mutationKey: revokeKey, status: 'pending' },
    select: (m) => m.state.variables as string,
  });

  // A single row's pending flag (disables its menu) — true while a mutation
  // targeting that user is in flight.
  const pendingUserId =
    (roleMutation.isPending && roleMutation.variables?.userId) ||
    (removeMutation.isPending && removeMutation.variables) ||
    null;

  /**
   * Open the invite dialog with a clean inline-error slate, while the studio has a seat left.
   */
  const openInvite = (): void => {
    void withTierRoom({ limit: 'studio_members', studioId }, () => {
      setInviteError(null);
      setInviteOpen(true);
    });
  };

  return (
    <div className='mx-auto flex max-w-3xl flex-col gap-4'>
      <ContainerToolbar
        title={t('studio.container.tabs.members')}
        count={members.length}
        createLabel={t('studio.container.members.invite')}
        onCreate={canManage ? openInvite : undefined}
      />
      <table className='w-full text-start text-sm'>
        <thead className='text-xs text-muted-foreground'>
          <tr>
            <th className='pb-2 font-medium'>
              {t('studio.container.members.colName')}
            </th>
            <th className='pb-2 font-medium'>
              {t('studio.container.members.colJoined')}
            </th>
            <th className='pb-2 font-medium'>
              {t('studio.container.members.colRole')}
            </th>
            {canManage ? (
              <th className='pb-2'>
                <span className='sr-only'>
                  {t('studio.container.members.colActions')}
                </span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {members.map((member) => {
            const admin = member.studioRole === 'admin';
            return (
              <tr
                key={member.id}
                className='border-t border-border first:border-t-0'
              >
                {/* Member: avatar + name over email (locked mock .mrow .who). */}
                <td className='py-2.5'>
                  <span className='flex items-center gap-3'>
                    {/* A member is shown through their personal studio, so
                        the type is always `personal` (round). */}
                    <StudioAvatar
                      name={member.name}
                      type='personal'
                      avatarUrl={member.avatarUrl}
                      size='md'
                    />
                    <span className='flex min-w-0 flex-col'>
                      <span dir='auto' className='truncate font-semibold text-foreground'>
                        {member.name}
                      </span>
                      <span dir='ltr' className='truncate text-xs text-muted-foreground'>
                        {member.email}
                      </span>
                    </span>
                  </span>
                </td>
                <td className='py-2.5 font-mono text-xs text-muted-foreground'>
                  {formatLocalDay(member.joinedAt)}
                </td>
                <td className='py-2.5'>
                  <span
                    className={`inline-flex h-5 min-w-[64px] items-center justify-center rounded-content-sm border border-border bg-background px-2 text-2xs font-semibold ${
                      admin ? 'text-foreground' : 'text-muted-foreground'
                    }`}
                  >
                    {roleLabel(member.studioRole, t)}
                  </span>
                </td>
                {canManage ? (
                  <td className='py-2.5 text-end'>
                    {/* The admin manages others, not themselves — no self-row menu. */}
                    {admin ? null : (
                      <MemberRowMenu
                        member={member}
                        pending={pendingUserId === member.id}
                        onToggleRole={(m) =>
                          roleMutation.mutate({
                            userId: m.id,
                            role:
                              m.studioRole === 'maintainer'
                                ? 'guest'
                                : 'maintainer',
                          })
                        }
                        onRemove={(m) =>
                          setConfirm({ kind: 'remove', member: m })
                        }
                      />
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>

      {canManage && pendingInvitations.length > 0 ? (
        <div className='flex flex-col gap-2'>
          <h3 className='text-xs font-medium text-muted-foreground'>
            {t('studio.container.members.pendingTitle')}
          </h3>
          <table className='w-full text-start text-sm'>
            <tbody>
              {pendingInvitations.map((inv) => (
                <tr
                  key={inv.invitationId}
                  className='border-t border-border first:border-t-0'
                >
                  <td className='py-2.5'>
                    <span className='flex items-center gap-3'>
                      <StudioAvatar
                        name={inv.awaitingSignup ? inv.email : inv.name}
                        type='personal'
                        avatarUrl={null}
                        size='md'
                      />
                      <span className='flex min-w-0 flex-col'>
                        <span dir='auto' className='truncate font-semibold text-foreground'>
                          {inv.awaitingSignup ? inv.email : inv.name}
                        </span>
                        {inv.awaitingSignup ? null : (
                          <span dir='ltr' className='truncate text-xs text-muted-foreground'>
                            {inv.email}
                          </span>
                        )}
                      </span>
                    </span>
                  </td>
                  <td className='py-2.5'>
                    <span className='inline-flex h-5 items-center rounded-content-sm border border-border bg-background px-2 text-2xs font-semibold text-muted-foreground'>
                      {inv.awaitingSignup ? `${roleLabel(inv.role, t)} · ${t('studio.container.members.awaitingSignup')}` : t('studio.container.members.pendingBadge', {
                        role: roleLabel(inv.role, t),
                      })}
                    </span>
                  </td>
                  <td className='py-2.5 text-end'>
                    <Button
                      variant='outline'
                      size='sm'
                      loading={revokingIds.includes(inv.invitationId)}
                      onClick={() => revokeMutation.mutate(inv.invitationId)}
                    >
                      {t('studio.container.members.revoke')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <InviteMemberDialog
        open={inviteOpen}
        onOpenChange={(next) => {
          setInviteOpen(next);
          if (!next) setInviteError(null);
        }}
        onInvite={(values) => inviteMutation.mutate(values)}
        pending={inviteMutation.isPending}
        error={inviteError}
        onEmailEdit={clearInviteError}
      />

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next) setConfirm(null);
        }}
      >
        <AlertDialogContent data-testid='member-confirm-dialog'>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('studio.container.members.removeConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm
                ? withNames(t, 'studio.container.members.removeConfirmBody', {
                  name: confirm.member.name,
                })
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t('studio.container.dialog.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant='destructive'
              loading={
                removeMutation.isPending &&
                removeMutation.variables === confirm?.member.id
              }
              disabled={removeMutation.isPending}
              onClick={(event) => {
                // Keep the dialog mounted until the mutation's onSuccess closes
                // it, so a failure leaves it open with the toast error.
                event.preventDefault();
                if (confirm) removeMutation.mutate(confirm.member.id);
              }}
              data-testid='member-confirm-action'
            >
              {t('studio.container.members.removeConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * Maps a studio role to its localized table-cell label.
 * @param role the member's studio role.
 * @param t the translation function.
 * @returns the localized role label.
 */
function roleLabel(
  role: StudioRole,
  t: ReturnType<typeof useTranslation>,
): string {
  switch (role) {
    case 'admin':
      return t('studio.container.members.roleAdmin');
    case 'maintainer':
      return t('studio.container.members.roleMaintainer');
    default:
      return t('studio.container.members.roleGuest');
  }
}

/**
 * Extracts a user-facing message from a mutation error — the server's localized
 * message when it is an `ApiException`, else a generic fallback.
 * @param err the caught mutation error.
 * @param t the translation function.
 * @returns the message to show in a toast.
 */
function errorMessage(
  err: unknown,
  t: ReturnType<typeof useTranslation>,
): string {
  return err instanceof ApiException
    ? err.message
    : t('studio.container.members.actionFailed');
}
