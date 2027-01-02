// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { TierLimitReached } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import type { TierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { SALES_EMAIL } from '@web/features/membership/pricing';
import { useTranslation } from '@web/i18n/use-translation';
import { formatBytes } from '@web/lib/format-bytes';
import { useMembershipPanel } from '@web/stores/membership-panel';

/** The translate function, with ICU values. */
type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The title of each ceiling. */
const TITLE: Readonly<Record<TierLimitReached['limit'], string>> = {
  team_studios: 'membership.limit.teamStudios',
  projects: 'membership.limit.projects',
  studio_members: 'membership.limit.studioMembers',
  project_members: 'membership.limit.projectMembers',
  storage: 'membership.limit.storage',
};

/** The server's own sentence for each count; storage has its own below. */
const COUNT: Readonly<Record<Exclude<TierLimitReached['limit'], 'storage'>, string>> = {
  team_studios: 'server.studio.team_limit_reached',
  projects: 'server.project.limit_reached',
  studio_members: 'server.studio.member_limit_reached',
  project_members: 'server.project.collaborator_limit_reached',
};

/** What the person can do about it. */
const REMEDY: Readonly<Record<Exclude<TierLimitReached['remedy'], 'none'>, string>> = {
  upgrade: 'membership.limit.remedyUpgrade',
  ask_admin: 'membership.limit.remedyAskAdmin',
  contact: 'membership.limit.remedyContact',
};

/**
 * What the ceiling is, in one sentence. The size of a storage total is said only to the person who pays for it.
 * @param prompt - The reached ceiling.
 * @param prompt.reached - Which one, and how high it is.
 * @param prompt.doing - What a full storage stopped.
 * @param prompt.everyStudio - Whether it is every studio open to the user.
 * @param t - The translate function.
 * @returns The sentence.
 */
function fact({ reached, doing, everyStudio }: TierLimitPrompt, t: Translate): string {
  const { limit, max } = reached;
  if (everyStudio) return t('membership.limit.everyStudio');
  if (limit !== 'storage') return t(COUNT[limit], { limit: max ?? 0 });
  if (max === null) return t(doing === 'generate' ? 'canvas.generatePanel.errorStorageFull' : 'canvas.upload.storageFull');
  return t(doing === 'generate' ? 'membership.limit.storageGenerate' : 'membership.limit.storageUpload', { size: formatBytes(max) });
}

/**
 * The words of a reached ceiling: which one, how high it is and what can be done (inner#1040 §3.3).
 * @param prompt - The reached ceiling.
 * @param t - The translate function.
 * @returns The title and the body.
 */
export function tierLimitWords(prompt: TierLimitPrompt, t: Translate): { title: string; body: string } {
  const { limit, max, remedy } = prompt.reached;
  // A plan with no team studios at all has no number worth saying.
  if (limit === 'team_studios' && max === 0 && remedy === 'upgrade') {
    return { title: t('membership.limit.noTeamStudios'), body: t('membership.limit.noTeamStudiosBody') };
  }
  const what = fact(prompt, t);
  return { title: t(TITLE[limit]), body: remedy === 'none' ? what : t('membership.limit.withRemedy', { fact: what, remedy: t(REMEDY[remedy]) }) };
}

/**
 * The step a reached ceiling offers: the membership panel for whoever can upgrade, our address for an Enterprise
 * agreement, nothing for anyone else.
 * @param root0 - The component props.
 * @param root0.remedy - What the person can do.
 * @param root0.onPress - Told as the step is taken.
 * @returns The button, or null.
 */
export function TierLimitAction({ remedy, onPress }: { remedy: TierLimitReached['remedy']; onPress?: () => void }): React.JSX.Element | null {
  const t = useTranslation();
  const upgrade = React.useCallback((): void => {
    onPress?.();
    useMembershipPanel.setState({ open: true });
  }, [onPress]);
  if (remedy === 'upgrade') {
    return <Button type='button' onClick={upgrade} data-testid='tier-limit-upgrade'>{t('membership.action.upgrade')}</Button>;
  }
  if (remedy !== 'contact') return null;
  return (
    <Button asChild>
      {/* Opened beside this page, as the Help menu's address is: a mail link in it would run the project page's leave guard. */}
      <a href={`mailto:${SALES_EMAIL}`} target='_blank' rel='noopener noreferrer' onClick={onPress} data-testid='tier-limit-contact'>
        {t('membership.contactSales')}
      </a>
    </Button>
  );
}
