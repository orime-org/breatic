// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Mail, Send, UserPlus } from 'lucide-react';
import * as React from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@web/lib/toast';

import { Button } from '@web/components/ui/button';
import { Input } from '@web/components/ui/input';
import { Badge } from '@web/components/ui/badge';
import { Checkbox } from '@web/components/ui/checkbox';
import { Command, CommandItem, CommandList } from '@web/components/ui/command';
import { Separator } from '@web/components/ui/separator';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@web/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@web/components/ui/select';
import { projectInvitationsApi } from '@web/data/api/project-invitations';
import { studiosApi } from '@web/data/api/studios';
import type { Member } from '@web/data/api/members';
import { ApiException } from '@web/data/api/types';
import { isTierLimitRefusal } from '@web/data/tier-limit/tier-limit-prompt';
import { PLAN_QUERY_ROOT } from '@web/data/tier-limit/plan-query';
import { readTierLimits } from '@web/data/tier-limit/tier-room';
import { refetchProjectRoster } from '@web/data/use-project-members';
import { TierLimitAction, tierLimitWords } from '@web/features/membership/TierLimitNotice';
import { useUIStore } from '@web/stores';
import { useTranslation } from '@web/i18n/use-translation';
import { interrupted } from '@web/lib/overlay-focus';
import { normalizeEmail, type InvitableProjectRole, type PendingProjectInvitationSummary, type ProjectRole, type TierLimitReached } from '@breatic/shared';
import { StudioAvatar } from '@web/ui/StudioAvatar';
import { renderSlottedText, slotMarker, withNames } from '@web/lib/slotted-text';
import {
  buildInviteCandidates,
  emailsToSend,
  type InviteCandidate,
} from '@web/pages/project/chrome/top-bar/invite-candidates';

interface ShareDialogProps {
  projectId: string;
  currentUserRole: ProjectRole;
  /** The URL handle of the Studio that houses the Project; its members are offered for picking. */
  studioSlug: string;
  /** The Project's current members, as the top bar shows them. */
  members: readonly Member[];
}

/**
 * What stands where the invite form does in a Project with no seat left (inner#1040).
 * It fills the popover without widening it: the rows below decide the width, and with none the popover's minimum does.
 * @param props - The reached ceiling.
 * @param props.reached - The ceiling.
 * @returns What the ceiling is and the step the owner can take.
 */
function InviteLimit({ reached }: { reached: TierLimitReached }): React.JSX.Element {
  const t = useTranslation();
  const { title, body } = tierLimitWords({ reached, doing: 'upload', everyStudio: false }, t);
  return (
    <div className='mx-2 mb-2 flex w-0 min-w-[calc(100%-1rem)] flex-col items-start gap-3 rounded-content-sm border border-border p-3' data-testid='share-full'>
      <div className='flex flex-col gap-1'>
        <p className='text-sm font-semibold'>{title}</p>
        <p className='text-pretty text-sm text-muted-foreground'>{body}</p>
      </div>
      <TierLimitAction remedy={reached.remedy} />
    </div>
  );
}

/**
 * Project invitation popover. The Owner picks members of the Project's Studio,
 * several at once, or types an address for someone outside it. Registered
 * accounts receive a notification; unregistered recipients receive a
 * registration email and claim the invitation after verifying that address.
 * The Owner can inspect and revoke live pending invitations. Membership starts
 * when the recipient confirms. The form waits until it is known whether a seat
 * is left; a Project with none says so in its place, and the pending
 * invitations stay (inner#1040).
 * @param root0 - Share dialog props.
 * @param root0.projectId - Id of the project being shared; the invite call targets it.
 * @param root0.currentUserRole - The acting role read from this Project.
 * @param root0.studioSlug - The housing Studio's URL handle.
 * @param root0.members - The Project's current members.
 * @returns the share trigger button and its invite popover.
 */
export function ShareDialog({
  projectId,
  currentUserRole,
  studioSlug,
  members,
}: ShareDialogProps): React.JSX.Element {
  const t = useTranslation();
  const queryClient = useQueryClient();
  const open = useUIStore((s) => s.shareOpen);
  const setOpen = useUIStore((s) => s.setShareOpen);
  const isOwner = currentUserRole === 'owner';
  const invitationsKey = React.useMemo(() => ['project', projectId, 'invitations'], [projectId]);
  const invitations = useQuery({
    queryKey: invitationsKey,
    queryFn: () => projectInvitationsApi.listPending(projectId),
    enabled: open && isOwner,
  });
  const studioMembers = useQuery({
    queryKey: ['studio', studioSlug, 'members'],
    queryFn: () => studiosApi.listMembers(studioSlug),
    enabled: open && isOwner,
  });
  const [opening, setOpening] = React.useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });
  // Read on every opening, and again when the plan changes under it; the form stays while that read is out. Its key
  // stays out of the Project's, which is read again under an open form, and it is read offline too, where it answers
  // at once that nothing is full, instead of waiting for the connection to come back.
  const seats = useQuery({
    queryKey: [...PLAN_QUERY_ROOT, 'project-seats', projectId, opening.count],
    queryFn: () => readTierLimits({ limit: 'project_members', projectId }),
    enabled: open && isOwner,
    gcTime: 0,
    networkMode: 'always',
  });
  const noSeat = seats.data?.[0];
  const revokeKey = React.useMemo(() => ['project', projectId, 'revoke-invitation'], [projectId]);
  const revokeMutation = useMutation({
    mutationKey: revokeKey,
    mutationFn: (invitationId: string) => projectInvitationsApi.revoke(projectId, invitationId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: invitationsKey });
      toast.success(t('share.revokeSuccess'));
    },
    onError: (err) => toast.error(err instanceof ApiException ? err.message : t('share.revokeFailed')),
  });
  const revokingIds = useMutationState({
    filters: { mutationKey: revokeKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as string,
  });
  const { mutate: revoke } = revokeMutation;
  const { refetch } = invitations;
  const { refetch: refetchStudioMembers } = studioMembers;

  /** Re-read the Owner's pending invitations after a loading failure. */
  const retryInvitations = React.useCallback((): void => {
    void refetch();
  }, [refetch]);

  /**
   * Re-read the Studio's members after a loading failure, and the Project with
   * them: the Studio's slug may have changed since the page opened, and the
   * member list follows the slug the Project reports.
   */
  const retryStudioMembers = React.useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    void refetchStudioMembers();
  }, [queryClient, projectId, refetchStudioMembers]);

  const [invite, setInvite] = React.useState('');
  const [inviteRole, setInviteRole] =
    React.useState<InvitableProjectRole>('viewer');
  const [inviteSubmitting, setInviteSubmitting] = React.useState(false);
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<readonly string[]>([]);
  const [rowErrors, setRowErrors] = React.useState<Readonly<Record<string, string>>>({});
  // Reset the transient invite state every time the popover opens, so reopening
  // never shows an address, a pick or an error left over from a prior session.
  // The role keeps its last value — it is a harmless preference. The roster and
  // the pending list are read again: a member who left does not tell this page.
  React.useEffect(() => {
    if (!open) return;
    setInvite('');
    setInviteError(null);
    setPicked([]);
    setRowErrors({});
    if (!isOwner) return;
    refetchProjectRoster(queryClient, projectId);
    void queryClient.invalidateQueries({ queryKey: invitationsKey });
  }, [open, isOwner, queryClient, projectId, invitationsKey]);

  const candidates = React.useMemo(() => buildInviteCandidates({
    studioMembers: studioMembers.data?.members ?? [],
    projectMembers: members,
    pending: invitations.data ?? [],
    query: invite,
    picked,
  }), [studioMembers.data, members, invitations.data, invite, picked]);
  const recipients = React.useMemo(() => emailsToSend(candidates, picked, invite), [candidates, picked, invite]);
  const ownerId = members.find((m) => m.role === 'owner')?.userId;
  const nobodyElse = (studioMembers.data?.members ?? []).every((m) => m.userId === ownerId);

  /**
   * Pick or unpick one invitable candidate.
   * @param email - The candidate's normalised address.
   */
  const togglePick = React.useCallback((email: string): void => {
    setPicked((current) => (current.includes(email)
      ? current.filter((picked) => picked !== email)
      : [...current, email]));
    setRowErrors((current) => {
      if (!(email in current)) return current;
      const next = { ...current };
      delete next[email];
      return next;
    });
  }, []);

  /**
   * Invites every recipient (the picks, plus a complete address left in the
   * box) with the chosen role, one request each. All sent closes the popover;
   * any refusal keeps it open with each refused recipient still picked and its
   * reason under its row; no seat left is told once by the plan prompt.
   * @returns once every invite has settled (or the error surfaced inline).
   */
  async function handleSendInvite(): Promise<void> {
    if (inviteSubmitting) return;
    if (recipients.length === 0) {
      // A complete address of someone who cannot be invited gets the sentence the server gives for it.
      const typed = candidates.find((c) => c.email === normalizeEmail(invite))?.state.kind;
      setInviteError(typed === 'member'
        ? t('server.project.already_member')
        : typed === 'invited' ? t('server.project.already_invited') : t('share.invalidEmail'));
      return;
    }
    setInviteError(null);
    setInviteSubmitting(true);
    try {
      const results = await Promise.allSettled(recipients.map((email) =>
        projectInvitationsApi.inviteMember(projectId, { email, role: inviteRole })));
      await queryClient.invalidateQueries({ queryKey: invitationsKey });
      const sent = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      const refused = results.flatMap((r, i) => (r.status === 'rejected'
        ? [[recipients[i] ?? '', isTierLimitRefusal(r.reason) ? null : r.reason instanceof ApiException ? r.reason.message : t('share.inviteFailed')] as const]
        : []));
      if (refused.length === 0) {
        const only = recipients.length === 1 ? recipients[0] : undefined;
        toast.success(only === undefined
          ? t('share.invitesSent', { count: sent.length })
          : sent[0]?.pendingSignup
            ? withNames(t, 'share.inviteSentPendingSignup', { email: only })
            : t('share.inviteSent'));
        setOpen(false);
        return;
      }
      if (sent.length > 0) toast.success(t('share.invitesSent', { count: sent.length }));
      setPicked(refused.map(([email]) => email));
      setRowErrors(Object.fromEntries(refused.flatMap(([email, reason]) => (reason === null ? [] : [[email, reason]]))));
    } finally {
      setInviteSubmitting(false);
    }
  }

  return (
    // It stays open while invites are on their way, so every refusal still lands under its row.
    <Popover open={open} onOpenChange={(next) => { if (!inviteSubmitting) setOpen(next); }}>
      <PopoverTrigger asChild>
        <Button
          variant='chrome-ghost'
          size='chrome'
          aria-label={t('chrome.tooltip.share')}
        >
          <UserPlus className='h-[18px] w-[18px]' />
        </Button>
      </PopoverTrigger>
      {/* As tall as its content, up to the room left under the trigger; the
          title and the invite box stay put and everything below scrolls. */}
      <PopoverContent
        align='end'
        collisionPadding={8}
        className='grid max-h-[var(--radix-popover-content-available-height)] w-max min-w-80 max-w-[calc(100vw-1rem)] grid-rows-[auto_minmax(0,1fr)] p-1'
        onOpenAutoFocus={focusPopover}
        data-testid='share-popover'
      >
        <div>
          <SectionTitle>{t('share.inviteSection')}</SectionTitle>
          {seats.isLoading ? <Loading /> : noSeat !== undefined ? <InviteLimit reached={noSeat} /> : (
            <>
              <div className='flex items-center gap-2 px-2 pb-2'>
                <Input
                // The box also takes names typed with an input method, which an email field switches off in some browsers.
                  type='text'
                  autoComplete='off'
                  // eslint-disable-next-line jsx-a11y/no-autofocus -- the popover hands focus out as it opens, before the form is there; the user opened it to type an address. Under a plan dialog the keyboard is that dialog's, which hands it here as it closes.
                  autoFocus={!interrupted()}
                  value={invite}
                  onChange={(e) => {
                    setInvite(e.target.value);
                    if (inviteError) setInviteError(null);
                  }}
                  placeholder={t('share.invitePlaceholder')}
                  className='flex-1 text-sm'
                  data-testid='share-invite-input'
                  disabled={inviteSubmitting}
                  aria-invalid={!!inviteError || undefined}
                />
                <RoleSelect
                  value={inviteRole}
                  onChange={setInviteRole}
                  disabled={inviteSubmitting}
                  testId='share-invite-role'
                />
              </div>
              {inviteError ? (
                <p
                  className='px-2 pb-1 text-xs text-status-error-foreground'
                  role='alert'
                >
                  {inviteError}
                </p>
              ) : null}
            </>
          )}
        </div>
        <ScrollArea scrollbars='vertical' className='min-h-0'>
          {seats.isLoading || noSeat !== undefined ? null : (
            <>
              <StudioMemberList
                status={studioMembers.isPending ? 'loading' : studioMembers.isError ? 'error' : 'ready'}
                error={studioMembers.error}
                retrying={studioMembers.isFetching}
                onRetry={retryStudioMembers}
                candidates={candidates}
                picked={picked}
                rowErrors={rowErrors}
                disabled={inviteSubmitting}
                nobodyElse={nobodyElse}
                searching={invite.trim() !== ''}
                onToggle={togglePick}
              />
              {/* Stays at the popover's bottom edge while a long member list scrolls under it. */}
              <div className='sticky bottom-0 z-10 bg-popover px-2 pb-2 pt-1'>
                <Button
                  size='form'
                  className='w-full'
                  disabled={(recipients.length === 0 && invite.trim().length === 0) || inviteSubmitting}
                  loading={inviteSubmitting}
                  icon={<Send className='me-2 h-4 w-4 rtl:-scale-x-100' />}
                  onClick={handleSendInvite}
                  data-testid='share-send-invite'
                >
                  {inviteSubmitting
                    ? t('share.inviteSending')
                    : recipients.length > 0
                      ? t('share.inviteButtonCount', { count: recipients.length })
                      : t('share.inviteButton')}
                </Button>
              </div>
            </>
          )}
          {isOwner ? (
            <ReadState
              status={invitations.isPending ? 'loading' : invitations.isError ? 'error' : 'ready'}
              error={invitations.error}
              retrying={invitations.isFetching}
              onRetry={retryInvitations}
            />
          ) : null}
          {isOwner && invitations.data && invitations.data.length > 0 ? (
            <>
              <Separator />
              <SectionTitle>{t('share.pendingTitle')}</SectionTitle>
              <ul>
                {invitations.data.map((invitation) => (
                  <ProjectInvitationRow
                    key={invitation.invitationId}
                    invitation={invitation}
                    revoking={revokingIds.includes(invitation.invitationId)}
                    onRevoke={revoke}
                  />
                ))}
              </ul>
            </>
          ) : null}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Focuses the popover itself on opening: the invite input takes the caret when it comes, and until then Radix would
 * focus the first pending invitation, whose tooltip opens on focus.
 * @param event - Radix's focus-on-open event, whose current target is the popover.
 */
function focusPopover(event: Event): void {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus();
}

/** The Studio member list and the states it can be in. */
interface StudioMemberListProps {
  status: 'loading' | 'error' | 'ready';
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  candidates: readonly InviteCandidate[];
  picked: readonly string[];
  rowErrors: Readonly<Record<string, string>>;
  disabled: boolean;
  /** No Studio member besides the Owner. */
  nobodyElse: boolean;
  /** The box holds text, so an empty list means nothing matched. */
  searching: boolean;
  onToggle: (email: string) => void;
}

/**
 * The pickable list under the invite box. Loading and a read error with retry
 * sit above it; the rows always render, so a typed address and its refusal
 * show even while the Studio's members are missing. Only the rows take part in
 * the list's key handling.
 * @param props - The list's data, state and handlers.
 * @returns The list section of the popover.
 */
function StudioMemberList(props: StudioMemberListProps): React.JSX.Element {
  const t = useTranslation();
  const { status, candidates, onToggle, picked, rowErrors, disabled } = props;
  const noMatch = props.searching && !candidates.some((c) => c.matchesQuery);
  return (
    <>
      <ReadState status={status} error={props.error} retrying={props.retrying} onRetry={props.onRetry} retryTestId='share-candidates-retry' />
      <Command shouldFilter={false} className='h-auto rounded-none bg-transparent'>
        <CommandList className='px-1' viewportClassName=''>
          {candidates.map((candidate) => {
            const open = candidate.state.kind === 'open';
            return (
              <InviteCandidateRow
                key={candidate.key}
                rowKey={candidate.key}
                email={candidate.email}
                name={candidate.name}
                avatarUrl={candidate.avatarUrl}
                external={candidate.external}
                state={candidate.state.kind}
                memberRole={candidate.state.kind === 'member' ? candidate.state.role : null}
                picked={open && picked.includes(candidate.email)}
                error={rowErrors[candidate.email]}
                disabled={disabled}
                onToggle={onToggle}
              />
            );
          })}
        </CommandList>
      </Command>
      {status === 'ready' && noMatch ? (
        <p className='px-2 pb-2 text-xs text-muted-foreground' data-testid='share-candidates-no-match'>{t('share.noMatch')}</p>
      ) : null}
      {status === 'ready' && props.nobodyElse && !props.searching ? (
        <p className='px-2 pb-2 text-xs text-muted-foreground' data-testid='share-candidates-empty'>{t('share.noOtherMembers')}</p>
      ) : null}
    </>
  );
}

/** How a read the popover waits on stands. */
interface ReadStateProps {
  status: 'loading' | 'error' | 'ready';
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  retryTestId?: string;
}

/**
 * The line a part of the popover shows while it is read.
 * @returns The line.
 */
function Loading(): React.JSX.Element {
  const t = useTranslation();
  return <p className='px-2 pb-2 text-xs text-muted-foreground'>{t('common.loading')}</p>;
}

/**
 * The loading line, or the read error with a retry button; nothing once the data is in.
 * @param props - The read's status, its error and the retry.
 * @param props.status - Whether the read is loading, failed or done.
 * @param props.error - The failure, when it failed.
 * @param props.retrying - Whether a retry is running.
 * @param props.onRetry - Reads again.
 * @param props.retryTestId - Test id of the retry button.
 * @returns The status line, or null when ready.
 */
function ReadState({ status, error, retrying, onRetry, retryTestId }: ReadStateProps): React.JSX.Element | null {
  const t = useTranslation();
  if (status === 'loading') return <Loading />;
  if (status === 'ready') return null;
  return (
    <div className='flex items-center gap-2 px-2 pb-2'>
      <p role='alert' className='text-xs text-status-error-foreground'>
        {error instanceof ApiException ? error.message : t('common.pageUnavailable.message')}
      </p>
      <Button variant='outline' size='sm' loading={retrying} onClick={onRetry} data-testid={retryTestId}>
        {t('common.pageUnavailable.action')}
      </Button>
    </div>
  );
}

/** The invite labels, in the order the picker lists them: most rights first. */
const INVITE_ROLE_KEY = { editor: 'share.role.edit', commenter: 'share.role.comment', viewer: 'share.role.view' } as const;

/**
 * The avatar of an address with no account behind it: an envelope in the
 * colours of a Studio member's initial, so the column tells people from addresses.
 * @returns The envelope avatar.
 */
function AddressAvatar(): React.JSX.Element {
  return (
    <span
      className='flex size-[var(--avatar-sm)] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground'
      data-testid='share-address-avatar'
    >
      <Mail className='size-3.5' />
    </span>
  );
}

/**
 * Keep focus where it is when a row is pressed.
 * @param event - The row's mouse down.
 */
function keepFocus(event: React.MouseEvent): void {
  event.preventDefault();
}

/** One candidate, as plain values so the memo can skip unchanged rows. */
interface InviteCandidateRowProps {
  rowKey: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  external: boolean;
  state: InviteCandidate['state']['kind'];
  /** The Project role of a member row; null otherwise. */
  memberRole: ProjectRole | null;
  picked: boolean;
  error: string | undefined;
  disabled: boolean;
  onToggle: (email: string) => void;
}

/**
 * One pickable person: a check, their avatar, name and address, and their
 * state when they cannot be picked; a refused invite's reason sits under it.
 * @param props - The candidate's fields, whether it is picked, its error and the toggle.
 * @returns The list row.
 */
const InviteCandidateRow = React.memo(function InviteCandidateRow({
  rowKey,
  email,
  name,
  avatarUrl,
  external,
  state,
  memberRole,
  picked,
  error,
  disabled,
  onToggle,
}: InviteCandidateRowProps): React.JSX.Element {
  const t = useTranslation();
  const open = state === 'open';
  /** Pick or unpick this row. */
  const handleSelect = React.useCallback((): void => onToggle(email), [onToggle, email]);
  const stateLabel = memberRole !== null
    ? t('share.alreadyMember', { role: t(`role.${memberRole}`) })
    : state === 'invited' ? t('share.alreadyInvited') : null;
  return (
    <CommandItem
      value={rowKey}
      disabled={!open || disabled}
      onSelect={handleSelect}
      // The click picks the row while the caret stays in the invite box.
      onMouseDown={keepFocus}
      data-testid={`share-candidate-${rowKey}`}
      data-state={state}
      data-picked={picked || undefined}
      // Keys never reach the list, so cmdk's current row is not shown; the pointer's row is.
      className={open
        ? 'group/row flex-col items-stretch gap-1 cursor-pointer data-[selected=true]:bg-transparent hover:bg-accent data-[selected=true]:hover:bg-accent'
        : 'flex-col items-stretch gap-1 data-[disabled=true]:opacity-100'}
    >
      <div className='flex items-center gap-2'>
        {/* A row that cannot be picked starts at its avatar; the people who can be picked are listed above it. */}
        {open ? <Checkbox checked={picked} tabIndex={-1} aria-hidden className='pointer-events-none' /> : null}
        {external ? <AddressAvatar /> : <StudioAvatar name={name ?? email} type='personal' avatarUrl={avatarUrl} size='sm' />}
        {/* An outside address fills the row without widening the popover; a member's text stops at 224px. */}
        <div className={external ? 'w-0 min-w-0 flex-1' : 'min-w-0 max-w-56 flex-1'}>
          {external ? (
            <div className='flex whitespace-pre text-sm'>
              {renderSlottedText(t('share.inviteEmailRow', { email: slotMarker('email') }), {
                email: <span dir='ltr' className='min-w-0 truncate font-semibold'>{email}</span>,
              })}
            </div>
          ) : (
            <>
              <div dir='auto' className='truncate text-sm font-semibold'>{name}</div>
              <div dir='ltr' className='truncate text-xs text-muted-foreground group-hover/row:text-row-foreground-muted'>{email}</div>
            </>
          )}
        </div>
        {stateLabel === null ? null : (
          <Badge
            variant='outline'
            className='ms-auto shrink-0 whitespace-nowrap rounded-content-sm border-border bg-background text-2xs text-muted-foreground'
            data-testid='share-row-state'
          >
            {stateLabel}
          </Badge>
        )}
      </div>
      {error === undefined ? null : (
        <p role='alert' className='ps-6 text-xs text-status-error-foreground'>{error}</p>
      )}
    </CommandItem>
  );
});

/** A pending recipient and the revoke action tied to that invitation. */
interface ProjectInvitationRowProps {
  invitation: PendingProjectInvitationSummary;
  revoking: boolean;
  onRevoke: (invitationId: string) => void;
}

/**
 * Display a pending invitation using its recipient's current identity.
 * @param props - The pending invitation and its revoke action.
 * @param props.invitation - The server's pending-recipient summary.
 * @param props.revoking - Whether this invitation's revoke is waiting.
 * @param props.onRevoke - Revoke the specified invitation.
 * @returns The recipient row, status label and independent revoke button.
 */
const ProjectInvitationRow = React.memo(function ProjectInvitationRow({
  invitation,
  revoking,
  onRevoke,
}: ProjectInvitationRowProps): React.JSX.Element {
  const t = useTranslation();
  const name = invitation.awaitingSignup ? invitation.email : invitation.name;
  const role = t(INVITE_ROLE_KEY[invitation.role]);
  /** Revoke the invitation displayed by this row. */
  const handleRevoke = React.useCallback((): void => {
    onRevoke(invitation.invitationId);
  }, [onRevoke, invitation.invitationId]);
  return (
    <li className='flex items-center gap-2 px-2 py-2' data-testid={`share-invitation-${invitation.invitationId}`}>
      {invitation.awaitingSignup
        ? <AddressAvatar />
        : <StudioAvatar name={name} type='personal' avatarUrl={invitation.avatarUrl} size='sm' />}
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            className='min-w-0 max-w-48 flex-1 rounded-chrome-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
            // Keyboard focus reveals the full recipient address.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
          >
            <div dir='auto' className='truncate text-sm font-semibold'>{name}</div>
            {invitation.awaitingSignup ? null : (
              <div dir='ltr' className='truncate text-xs text-muted-foreground'>{invitation.email}</div>
            )}
          </div>
        </TooltipTrigger>
        <TooltipContent portal dir='ltr' className='max-w-sm break-all'>{invitation.email}</TooltipContent>
      </Tooltip>
      <Badge variant='outline' className='ms-auto shrink-0 whitespace-nowrap rounded-content-sm border-border bg-background text-2xs text-muted-foreground'>
        {invitation.awaitingSignup ? `${role} · ${t('share.awaitingSignup')}` : t('share.pendingBadge', { role })}
      </Badge>
      <Button variant='outline' size='sm' loading={revoking} onClick={handleRevoke}>
        {t('share.revoke')}
      </Button>
    </li>
  );
});

/**
 * Uppercase section heading for the invite flow.
 * @param root0 - Section title props.
 * @param root0.children - Heading text to render.
 * @returns the styled section heading.
 */
function SectionTitle({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className='px-2 pb-1 pt-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground'>
      {children}
    </div>
  );
}

interface RoleSelectProps {
  value: InvitableProjectRole;
  onChange: (next: InvitableProjectRole) => void;
  disabled?: boolean;
  testId: string;
}

/**
 * Role picker (editor/commenter/viewer) for the invite flow.
 * @param root0 - Role select props.
 * @param root0.value - Currently selected grantable role.
 * @param root0.onChange - Called with the new role when the selection changes.
 * @param root0.disabled - Whether the select is disabled.
 * @param root0.testId - Test id applied to the select trigger.
 * @returns the role select control.
 */
function RoleSelect({
  value,
  onChange,
  disabled,
  testId,
}: RoleSelectProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v as InvitableProjectRole)}
      disabled={disabled}
    >
      <SelectTrigger className='w-auto min-w-28 shrink-0 gap-1 text-xs' data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(INVITE_ROLE_KEY) as InvitableProjectRole[]).map((role) => (
          <SelectItem key={role} value={role}>{t(INVITE_ROLE_KEY[role])}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
