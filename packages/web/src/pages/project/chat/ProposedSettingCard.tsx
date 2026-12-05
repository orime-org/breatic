// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';
import { SETTING_FIELDS, type ProposedSettingCard as Card } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';

interface ProposedSettingCardProps {
  /** The setting card an Agent proposes. */
  card: Card;
}

/**
 * The setting card a proposal would insert (inner#2322 design 4.2), drawn the
 * way the document draws it: its kind, the scenes, the name, then each field
 * with its words, or "Not filled" and the Agent's suggestion and basis.
 * @param root0 - The component props.
 * @param root0.card - The proposed card.
 * @returns The card's preview.
 */
export function ProposedSettingCard({ card }: ProposedSettingCardProps): React.JSX.Element {
  const t = useTranslation();
  const fields = card.item.fields as Readonly<Record<string, string>>;
  const keys = SETTING_FIELDS[card.kind] as readonly string[];
  const missing = keys.filter((key) => fields[key]?.trim() === '').length;
  return (
    <div data-testid='doc-proposal-setting-card' className='overflow-hidden rounded-chrome border border-border text-xs'>
      <div className='flex items-center gap-2 bg-accent px-2 py-1 text-2xs text-muted-foreground'>
        <span className='font-medium text-foreground'>{t(`spaces.document.settings.kind.${card.kind}`)}</span>
        {card.item.scenes === '' ? null : <span>{t('spaces.document.settings.scenesOnly', { scenes: card.item.scenes })}</span>}
        {missing === 0 ? null : <span>{t('spaces.document.settings.missingCount', { count: missing })}</span>}
      </div>
      <div className='border-b border-border px-2 py-1.5 text-sm font-medium text-foreground'>{card.item.name}</div>
      {keys.map((key) => {
        const value = fields[key] ?? '';
        const suggestion = card.item.suggestions.find((one) => one.field === key);
        return (
          <div key={key} className='grid grid-cols-[88px_1fr] border-b border-border last:border-b-0'>
            <div className='bg-muted px-2 py-1 text-muted-foreground'>{t(`spaces.document.settings.field.${key}`)}</div>
            <div className='px-2 py-1 text-foreground'>
              {value.trim() === '' ? <span className='text-muted-foreground'>{t('spaces.document.settings.notFilled')}</span> : value}
              {value.trim() === '' && suggestion !== undefined ? (
                <div className='mt-0.5 text-2xs text-muted-foreground'>
                  {t('spaces.document.settings.suggestion', { value: suggestion.value })}
                  {suggestion.basis === '' ? null : t('spaces.document.settings.basis', { basis: suggestion.basis })}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
