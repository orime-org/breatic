// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ProjectUpdateNotice } from '@web/pages/project/chrome/ProjectUpdateNotice';
import type { ConnectionStatus } from '@web/data/yjs/use-socket';

import { ArrowLeft, Star } from 'lucide-react';
import * as React from 'react';
import { PROJECT_NAME_MAX_CHARS } from '@breatic/shared';
import { Link } from 'react-router-dom';

import { chromeBarBox } from '@web/pages/project/chrome/bar-box';

import { TopBarLogo } from '@web/pages/project/chrome/top-bar/TopBarLogo';
import { TitleEditable } from '@web/pages/project/chrome/top-bar/TitleEditable';
import { MembersModal } from '@web/pages/project/chrome/top-bar/MembersModal';
import { MembersStack } from '@web/pages/project/chrome/top-bar/MembersStack';
import { LeaveProjectFromPage } from '@web/pages/project/chrome/top-bar/LeaveProjectFromPage';
import { LangSwitcher } from '@web/features/preferences/LangSwitcher';
import { ThemeToggle } from '@web/features/preferences/ThemeToggle';
import { ShareDialog } from '@web/pages/project/chrome/top-bar/ShareDialog';
import { BellMenu } from '@web/features/notifications/BellMenu';
import { HelpMenu } from '@web/features/help/HelpMenu';
import { RoleTag } from '@web/pages/project/chrome/top-bar/RoleTag';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { useTranslation } from '@web/i18n/use-translation';

import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import { ProjectUsageDialog } from '@web/features/usage/ProjectUsageDialog';
import { cn } from '@web/lib/utils';
import type { ProjectCreditsView, ProjectRole } from '@breatic/shared';
import type { Member } from '@web/data/api/members';
import type { FollowOther } from '@web/stores/follow';

/** Held still so the bar is not handed a fresh object on every render. */
const BAR_BOX = chromeBarBox({ sides: 'var(--space-6)', gap: 'var(--space-4)' });

/**
 * What the credits pill has to show: the balance, or why there is none yet.
 *
 * Kept apart from a plain number because zero is a real balance and the two
 * answers that are not a balance would otherwise be printed as one.
 */
export type CreditsReadout =
  | { status: 'ready'; value: string }
  | { status: 'pending' }
  | { status: 'error' };

/**
 * Turn a credits query into what the pill reads out.
 *
 * Data first: react-query keeps the last answer while it refetches and while a
 * refetch fails, and a balance that is one refetch old still beats replacing it
 * with "unknown".
 * @param query - The query's data and whether it has settled on an error.
 * @param query.data - The studio's credits, once an answer has arrived; the
 *   pill reads what is left after running tasks' holds (inner#1611).
 * @param query.isError - Whether the query gave up.
 * @returns What to show.
 */
export function toCreditsReadout(query: {
  data?: ProjectCreditsView | undefined;
  isError: boolean;
}): CreditsReadout {
  if (query.data) return { status: 'ready', value: query.data.available };
  return query.isError ? { status: 'error' } : { status: 'pending' };
}

interface TopBarProps {
  projectId: string;
  projectName: string;
  /** The role this user acts with: `viewer` on an archived project. */
  role: ProjectRole;
  /** The user's real role, shown on the role tag even while archived. */
  actualRole: ProjectRole;
  /** The project is archived; the role tag stops taking clicks. */
  archived: boolean;
  /** The user may rename the project: the studio's admin or its owner. */
  canRename: boolean;
  /** The user may leave the project: a live project's editor, commenter or viewer. */
  canLeave: boolean;
  /** The user may see what the project stored and consumed: the credits open it. */
  canViewUsage: boolean;
  credits: CreditsReadout;
  onRename: (next: string) => void;
  /**
   * The project's roster, forwarded to both member components. Required: the
   * stack and the modal have no fallback to invent, and leaving it optional
   * here would only move that decision up one layer.
   */
  members: ReadonlyArray<Member>;
  /** The URL handle of the Studio that houses the project; the share popover lists its members. */
  studioSlug: string;
  /** Current user's id, used by MembersStack to mark the "me" row. */
  currentUserId?: string;
  /** User ids online in this project, for the members list's online state and View (#920). */
  onlineUserIds?: ReadonlySet<string>;
  /** Whom each member is following here, for the members list's View (#920). */
  followTargets?: ReadonlyMap<string, FollowOther>;
  /** Realtime failures take priority over release notices. */
  connectionStatus?: ConnectionStatus;
}

/**
 * Project top bar — 10 elements per the chrome-baseline mock
 * ground truth.
 *
 * Layout (mock § TopBar v4.0):
 *   - height 40px (aligned with TabBar 40px below)
 *   - 12px horizontal padding (`--space-6`)
 *   - .left  = Logo · BackLink · TitleEditable · RoleTag
 *   - .right = 2 topbar-groups separated by `--space-3` (6px) gap:
 *       group A (4 text-icon): Members · Lang · Theme · Credits
 *       group B (2 icon-only): Share · Bell
 *
 *   (Tweaks removed 2026-05-19 per user — defaults fixed in tokens.css.)
 * @param root0 - Top-bar props.
 * @param root0.projectId - Id of the current project, passed to membership, share, role and bell children.
 * @param root0.projectName - Current project name shown in the editable title.
 * @param root0.role - The role the user acts with; gates share and member management.
 * @param root0.actualRole - The user's real role, shown on the role tag.
 * @param root0.archived - Whether the project is archived, which freezes the role tag.
 * @param root0.canRename - Whether the title can be edited.
 * @param root0.canLeave - Whether the members list ends with "Leave project".
 * @param root0.canViewUsage - Whether the credits pill opens the project's usage.
 * @param root0.credits - What the credits pill reads out.
 * @param root0.onRename - Called with the new title when the user finishes editing the project name.
 * @param root0.members - The project's roster, forwarded to both member components and the share popover.
 * @param root0.studioSlug - The housing Studio's URL handle, forwarded to the share popover.
 * @param root0.connectionStatus - Realtime status giving connection errors priority.
 * @param root0.currentUserId - Current user's id, used by MembersStack to mark the "me" row.
 * @param root0.onlineUserIds - User ids online in this project, forwarded to MembersStack.
 * @param root0.followTargets - Whom each member is following here, forwarded to MembersStack.
 * @returns the project chrome top bar with its left identity block and right action groups.
 */
export function TopBar({
  projectId,
  projectName,
  role,
  actualRole,
  archived,
  canRename,
  canLeave,
  canViewUsage,
  credits,
  onRename,
  members,
  studioSlug,
  currentUserId,
  onlineUserIds,
  followTargets,
  connectionStatus = 'connected',
}: TopBarProps): React.JSX.Element {
  const [leaving, setLeaving] = React.useState(false);
  const openLeave = React.useCallback((): void => setLeaving(true), []);
  const [showingUsage, setShowingUsage] = React.useState(false);
  const openUsage = React.useCallback((): void => setShowingUsage(true), []);
  return (
    <header
      data-testid='top-bar'
      role='banner'
      style={BAR_BOX}
      className='flex shrink-0 items-center border-b border-border bg-background'
    >
      <div
        className='flex min-w-0 flex-1 items-center'
        style={{ gap: 'var(--space-6)' }}
      >
        <TopBarLogo />
        <BackLink />
        <TitleEditable
          value={projectName}
          onChange={onRename}
          maxLength={PROJECT_NAME_MAX_CHARS}
          editable={canRename}
        />
        <RoleTag role={actualRole} projectId={projectId} frozen={archived} />
      </div>
      <div className='flex items-center' style={{ gap: 'var(--space-2)' }}>
        <ProjectUpdateNotice status={connectionStatus} />
        <div
          className='flex items-center'
          style={{ gap: 'var(--space-2)' }}
          data-testid='topbar-group-text-icon'
        >
          <MembersStack
            members={members}
            currentUserId={currentUserId}
            currentUserRole={role}
            onLeave={canLeave ? openLeave : undefined}
            onlineUserIds={onlineUserIds}
            followTargets={followTargets}
          />
          <LangSwitcher />
          <ThemeToggle />
          <CreditsPill credits={credits} onOpen={canViewUsage ? openUsage : undefined} />
        </div>
        <div
          className='flex items-center'
          style={{ gap: 'var(--space-2)', marginInlineStart: 'var(--space-3)' }}
          data-testid='topbar-group-icon-only'
        >
          {/* Share is an owner-only affordance (B model — hidden, not
              disabled, for non-owners). Backend `requireRole` enforces
              the real boundary; this hide is UX only. */}
          {role === 'owner' ? <ShareDialog projectId={projectId} currentUserRole={role} studioSlug={studioSlug} members={members} /> : null}
          <HelpMenu />
          <BellMenu />
        </div>
      </div>
      <MembersModal
        projectId={projectId}
        members={members}
        currentUserId={currentUserId}
        currentUserRole={role}
      />
      {canViewUsage ? (
        <ProjectUsageDialog projectId={projectId} name={projectName} open={showingUsage} onOpenChange={setShowingUsage} />
      ) : null}
      {canLeave ? (
        <LeaveProjectFromPage
          projectId={projectId}
          projectName={projectName}
          open={leaving}
          onOpenChange={setLeaving}
        />
      ) : null}
    </header>
  );
}

/**
 * Back-to-Studio navigation link rendered in the top bar's left block.
 * @returns the back link pointing to the Studio route.
 */
function BackLink(): React.JSX.Element {
  const t = useTranslation();
  return (
    <Link
      to='/studio'
      aria-label={t('chrome.aria.backToStudio')}
      data-testid='top-bar-back'
      className='inline-flex shrink-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground'
    >
      <ArrowLeft className='h-3.5 w-3.5 rtl:-scale-x-100' />
      <span>{t('glossary.studio')}</span>
    </Link>
  );
}

const PILL_CLASS = 'inline-flex h-7 shrink-0 items-center rounded-full border border-border bg-popover text-xs font-normal tabular-nums';

/**
 * Credits pill — what the studio owning this project has left to spend.
 *
 * A readout, shown to everyone working in the project: they spend this pool
 * when they generate. It goes below zero when the studio owes. For someone who
 * may see the project's usage it opens it. Topping up is an account-level act
 * and lives in the account's credits panel.
 *
 * Three states rather than one number, because zero is a real balance here —
 * it is what the pre-check turns a generation away on. Printing it while the
 * answer is still on its way, or after it failed to arrive, tells everyone in
 * the project that the pool is empty.
 * @param root0 - Credits pill props.
 * @param root0.credits - The balance, or why there is no number to show.
 * @param root0.onOpen - Opens the project's usage; absent, the pill only reads.
 * @returns the top-bar credits chip.
 */
function CreditsPill({
  credits,
  onOpen,
}: {
  credits: CreditsReadout;
  onOpen: (() => void) | undefined;
}): React.JSX.Element {
  const t = useTranslation();
  const readout = (
    <>
      <Star className='h-3.5 w-3.5 text-muted-foreground' aria-hidden='true' />
      {credits.status === 'ready' ? (
        <span>{formatCreditAmount(credits.value)}</span>
      ) : credits.status === 'pending' ? (
        <Skeleton
          data-testid='credits-chip-placeholder'
          className='h-3 w-8 rounded-content-sm'
        />
      ) : (
        <span className='text-muted-foreground'>—</span>
      )}
    </>
  );
  const shared = {
    'data-testid': 'credits-chip',
    'aria-label': t('chrome.aria.creditsBalance'),
    style: { padding: '0 var(--space-4)', gap: 'var(--space-3)' },
  };
  if (onOpen === undefined) return <span {...shared} className={PILL_CLASS}>{readout}</span>;
  return (
    <Button {...shared} variant={null} size={null} className={cn(PILL_CLASS, 'transition-colors hover-enabled:bg-accent')} onClick={onOpen}>
      {readout}
    </Button>
  );
}
