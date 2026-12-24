// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';
import { SETTING_FIELDS, type ProposedSettingCard as Card } from '@breatic/shared';

import { useProjectSpaceList } from '@web/data/yjs/project-meta';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { Suggestion } from '@web/spaces/document/DocumentSettingCards';
import { cardSourceText } from '@web/spaces/document/document-setting-card';

interface ProposedSettingCardProps {
  /** The setting card an Agent proposes. */
  card: Card;
  /** The Project the card's source Space is in. */
  projectId: string;
}

/**
 * The setting card a proposal would insert (inner#2322 design 4.2): its kind,
 * the Space its content came from and the scenes, as the inserted card's head
 * says them, the name, then each field with its words, or "Not filled" and the
 * Agent's suggestion and basis, the rows laid out as the extract list lays
 * them out.
 * @param root0 - The component props.
 * @param root0.card - The proposed card.
 * @param root0.projectId - The Project the card's source Space is in.
 * @returns The card's preview.
 */
export function ProposedSettingCard({ card, projectId }: ProposedSettingCardProps): React.JSX.Element {
  const t = useTranslation();
  const spaces = useProjectSpaceList(projectId);
  const source = spaces.find((space) => space.id === card.sourceSpaceId)?.name;
  const sourceText = cardSourceText(card.item.scenes, source);
  const fields = card.item.fields as Readonly<Record<string, string>>;
  const keys = SETTING_FIELDS[card.kind] as readonly string[];
  const missing = keys.filter((key) => fields[key]?.trim() === '').length;
  return (
    <div data-testid='doc-proposal-setting-card' className='overflow-hidden rounded-chrome border border-border text-xs'>
      <div className='flex flex-wrap items-center gap-x-2 border-b border-border px-2 py-1 text-2xs text-muted-foreground'>
        <span className='font-medium text-foreground'>{t(`spaces.document.settings.kind.${card.kind}`)}</span>
        {sourceText === null ? null : <span className='min-w-0 wrap-anywhere'>{sourceText}</span>}
        {missing === 0 ? null : <span className='font-medium text-foreground'>{t('spaces.document.settings.missingCount', { count: missing })}</span>}
      </div>
      <div className='px-2 pb-1 pt-1.5 text-sm font-medium text-foreground'><bdi>{card.item.name}</bdi></div>
      <div className='flex flex-col gap-0.5 px-2 pb-2'>
        {keys.map((key) => {
          const value = fields[key] ?? '';
          const suggestion = card.item.suggestions.find((one) => one.field === key);
          return (
            <div key={key} className='flex gap-1.5'>
              <span className='w-min min-w-16 shrink-0 text-muted-foreground'>{t(`spaces.document.settings.field.${key}`)}</span>
              {value.trim() === '' ? (
                <span className='min-w-0'>
                  <span className='font-medium text-foreground'>{t('spaces.document.settings.notFilled')}</span>
                  {suggestion === undefined ? null : (
                    <span className='mt-0.5 block text-2xs text-muted-foreground'>
                      <Suggestion value={suggestion.value} />
                      {suggestion.basis === '' ? null : withNames(t, 'spaces.document.settings.basis', { basis: suggestion.basis })}
                    </span>
                  )}
                </span>
              ) : (
                <span dir='auto' className='min-w-0 break-words text-foreground'>{value}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
