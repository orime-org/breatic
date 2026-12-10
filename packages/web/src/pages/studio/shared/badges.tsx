// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

import { Badge } from '@web/components/ui/badge';
import { useTranslation } from '@web/i18n/use-translation';
import type {
  ItemRole,
  StudioType,
} from '@web/pages/studio/shared/studio-types';

/** The locale key naming each project role. */
export const ROLE_KEY: Record<ItemRole, string> = {
  owner: 'studio.container.badge.roleOwner',
  editor: 'studio.container.badge.roleEditor',
  commenter: 'studio.container.badge.roleCommenter',
  viewer: 'studio.container.badge.roleViewer',
};

// All badges carry TEXT (not color alone) for a11y (spec §3.5). Body badges use
// the mode-aware `secondary` / `muted` tokens, never raw `neutral-*` (which is
// mode-blind). The studio chrome is neutral (visual ADR 2026-06-06 — studio no
// longer brand-exempt): the type pill reads as a neutral tint, not brand.
const NEUTRAL_TINT =
  'border-transparent bg-muted text-muted-foreground';

/**
 * The "archived" tag on an archived project's card thumbnail: card background,
 * a 1px border and muted text, so on a page of archived cards it reads quieter
 * than the names. The card positions it absolutely.
 * @returns the archived tag.
 */
export function ArchivedBadge(): React.JSX.Element {
  const t = useTranslation();
  return (
    <Badge
      variant='outline'
      className='border-border bg-card px-1.5 py-0 text-2xs leading-5 text-muted-foreground'
    >
      {t('studio.container.card.archivedBadge')}
    </Badge>
  );
}

/**
 * The viewer's role badge (spec §3.5) — neutral only (brand forbidden for
 * roles, §F10); Owner reads slightly heavier than the other roles.
 * @param props the viewer's role.
 * @param props.itemRole the role to label.
 * @returns the role badge.
 */
export function RoleBadge({
  itemRole,
}: {
  itemRole: ItemRole;
}): React.JSX.Element {
  const t = useTranslation();
  return (
    <Badge
      variant='secondary'
      className={
        itemRole === 'owner' ? 'rounded-chrome text-foreground' : 'rounded-chrome'
      }
    >
      {t(ROLE_KEY[itemRole])}
    </Badge>
  );
}

/**
 * Studio type pill (spec §3.5) — neutral tint (personal / team).
 * @param props the studio type.
 * @param props.type the studio type.
 * @returns the type pill.
 */
export function StudioTypePill({
  type,
}: {
  type: StudioType;
}): React.JSX.Element {
  const t = useTranslation();
  const key = type === 'team' ? 'typeTeam' : 'typePersonal';
  return (
    <Badge className={`rounded-full ${NEUTRAL_TINT}`}>
      {t(`studio.container.badge.${key}`)}
    </Badge>
  );
}
