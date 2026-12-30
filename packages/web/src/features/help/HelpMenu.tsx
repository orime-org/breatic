// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { BookOpen, CircleHelp, ExternalLink, History, Mail } from 'lucide-react';
import type * as React from 'react';
import { SiDiscord, SiGithub, SiInstagram, SiX, SiYoutube } from 'react-icons/si';

import { getLocale } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { useTranslation } from '@web/i18n/use-translation';
import { changelogUrl, FEISHU_GROUP_URL, SOCIAL_ACCOUNTS, SUPPORT_EMAIL, TUTORIALS_URL } from '@web/lib/official-home';

const SOCIAL_MARKS = { Discord: SiDiscord, X: SiX, YouTube: SiYoutube, Instagram: SiInstagram, GitHub: SiGithub };

/**
 * Feishu's bird, drawn here in one colour because react-icons has no Feishu mark.
 * @param props - What the menu gives every mark.
 * @returns The mark.
 */
function FeishuMark(props: React.ComponentProps<'svg'>): React.JSX.Element {
  return (
    <svg viewBox='0 0 24 24' fill='currentColor' {...props}>
      <path d='M4.7 3.2h8.9c1.7 1.8 2.9 4 3.4 6.5-1.8.7-3.3 1.8-4.7 3.2C10.6 9.3 8 6.1 4.7 3.2Z' />
      <path d='M1 8.3c3.8 4 8 7.2 12.8 9.2 1.5.6 3 .7 4.3.3C15.9 20 13 21.2 9.8 21.2c-3.3 0-6.3-1-8.8-2.7Z' />
      <path d='M12.9 14.3c2.5-2.7 4.9-4.2 7.7-4.2.9 0 1.7.2 2.4.5-1.2 1.1-1.9 2.4-2.6 3.8-.9 1.7-2.2 2.6-3.9 2.5-1.3-.1-2.7-.8-3.6-2.6Z' />
    </svg>
  );
}

/**
 * The top bar's Help menu, the same in the Studio and Project top bars: the
 * user manual, curated release notes, a message to the support mailbox and,
 * under a line, our accounts elsewhere and our Feishu group.
 * @returns The Help trigger and its menu.
 */
export function HelpMenu(): React.JSX.Element {
  const t = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant='chrome-ghost'
          size='chrome'
          aria-label={t('chrome.help.trigger')}
          data-testid='help-menu-trigger'
        >
          <CircleHelp className='h-[18px] w-[18px]' />
        </Button>
      </DropdownMenuTrigger>
      {/* 8, not the primitive's 6: the bell, language and theme panels beside
          this one hang 8 below their triggers, so they all open level. */}
      <DropdownMenuContent align='end' sideOffset={8} data-testid='help-menu'>
        <DropdownMenuItem asChild>
          <a href={TUTORIALS_URL} target='_blank' rel='noopener noreferrer'>
            <BookOpen aria-hidden='true' />
            {t('chrome.help.manual')}
            <ExternalLink className='ms-auto !size-3.5 text-muted-foreground' aria-hidden='true' />
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={changelogUrl(getLocale())} target='_blank' rel='noopener noreferrer'>
            <History aria-hidden='true' />
            {t('chrome.help.changelog')}
            <ExternalLink className='ms-auto !size-3.5 text-muted-foreground' aria-hidden='true' />
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          {/* Opened beside this page: a mail link in this document would run the
              project page's leave guard and ask the user to leave first. */}
          <a href={`mailto:${SUPPORT_EMAIL}`} target='_blank' rel='noopener noreferrer' className='items-start'>
            <Mail className='mt-0.5' aria-hidden='true' />
            <span className='flex flex-col'>
              <span>{t('chrome.help.contact')}</span>
              <span className='text-xs text-muted-foreground'>{SUPPORT_EMAIL}</span>
            </span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {[
          ...SOCIAL_ACCOUNTS.map((account) => ({ ...account, Mark: SOCIAL_MARKS[account.name] })),
          { name: t('chrome.help.feishuGroup'), url: FEISHU_GROUP_URL, Mark: FeishuMark },
        ].map(({ name, url, Mark }) => (
          <DropdownMenuItem key={url} asChild>
            <a href={url} target='_blank' rel='noopener noreferrer'>
              <Mark aria-hidden='true' />
              {name}
              <ExternalLink className='ms-auto !size-3.5 text-muted-foreground' aria-hidden='true' />
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
