// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `⋯` button at the top of the body's right-hand rail, for commands whose
 * object is the whole document: today the comment panel. The rail around it
 * (`DocumentRail`) holds the snapshot, extract and style entries (inner#2142
 * design 8.1).
 */

import { MessageSquareText, MoreHorizontal } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { useTranslation } from '@web/i18n/use-translation';

interface DocumentMenuEntryProps {
  /** Whether the comment panel is on screen, which takes this row away. */
  commentsOpen: boolean;
  /** Opens the comment panel; closing it is the panel's own button. */
  onOpenComments: () => void;
  /**
   * How many threads in this document are unresolved.
   *
   * It marks the button while the panel is shut, which is the only thing a
   * comment arriving from a peer is allowed to change on screen (A5 · A15),
   * and it is what the row says the panel holds.
   */
  unresolvedComments: number;
}

/**
 * The whole-document command entry.
 * @param root0 - Entry props.
 * @param root0.commentsOpen - Whether the comment panel is on screen.
 * @param root0.onOpenComments - Opens it.
 * @param root0.unresolvedComments - How many threads are unresolved.
 * @returns The trigger and its menu.
 */
export const DocumentMenuEntry = React.memo(
  function DocumentMenuEntry({
    commentsOpen,
    onOpenComments,
    unresolvedComments,
  }: DocumentMenuEntryProps): React.JSX.Element | null {
    const t = useTranslation();
    if (commentsOpen) return null;

    // What the row says the panel holds: how much is waiting in it, else
    // that there is nothing. The row is only drawn while the panel is shut,
    // so it never has to say that it is open.
    const tail =
      unresolvedComments > 0
        ? t('spaces.document.docMenu.commentsUnresolved', {
          count: unresolvedComments,
        })
        : t('spaces.document.docMenu.commentsNone');
    return (
      <>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant='ghost'
              size='icon'
              aria-label={t('spaces.document.docMenu.label')}
              data-testid='doc-doc-menu-trigger'
              className='size-[var(--doc-entry-size)]'
            >
              <MoreHorizontal className='h-4 w-4' />
              {/* The dot the panel's absence is announced with. Inside the
                  button so it travels with it, and `pointer-events-none` so
                  it never takes the press.

                  `status-info` rather than the palette blue it aliases: the
                  palette lives in `:root` rather than in `@theme`, so
                  `bg-palette-blue` is not a class Tailwind generates and the
                  dot came out transparent — measured in the browser, which is
                  the only place a missing utility shows. The alias is the same
                  colour and is what the status dots elsewhere already use. */}
              {unresolvedComments > 0 && (
                <span
                  data-testid='doc-doc-menu-dot'
                  className='pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-status-info'
                />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='min-w-[190px]'>
            <DropdownMenuItem
              data-testid='doc-doc-menu-comments'
              onSelect={onOpenComments}
            >
              <span className='flex flex-1 items-center gap-2'>
                <MessageSquareText className='h-4 w-4' />
                {t('spaces.document.docMenu.comments')}
                <span
                  data-testid='doc-doc-menu-comments-tail'
                  className='ml-auto text-2xs text-muted-foreground'
                >
                  {tail}
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
  },
);
