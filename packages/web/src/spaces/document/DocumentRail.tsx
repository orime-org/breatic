// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The column of entries in the body's right-hand gutter (inner#2142 design
 * 8.1), sticky at the top: the `⋯` menu, snapshots, extracting characters,
 * scenes and props, and the style settings, in that order with a line between
 * the groups. The gutter is as wide as one button (`--doc-entry-size`), so the
 * column adds no width.
 */

import { Clapperboard, History, Package, Palette, UserRound, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { SETTING_KINDS, type SettingKind } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { DocumentMenuEntry } from '@web/spaces/document/DocumentMenuEntry';

/** Each kind's icon. */
const KIND_ICONS: Readonly<Record<SettingKind, LucideIcon>> = { character: UserRound, scene: Clapperboard, prop: Package };

interface DocumentRailProps {
  /** Whether the comment panel is on screen. */
  readonly commentsOpen: boolean;
  readonly onOpenComments: () => void;
  readonly unresolvedComments: number;
  /** Opens the snapshot panel, or null where the document has none. */
  readonly onOpenSnapshots: (() => void) | null;
  /** Starts extracting a kind, or null for a viewer. */
  readonly onExtract: ((kind: SettingKind) => void) | null;
  /** The kind the extract panel shows, null when it is closed. */
  readonly extracting: SettingKind | null;
  /** Opens the style settings, or null outside a Project. */
  readonly onOpenStyles: (() => void) | null;
}

/**
 * One button of the column, with its hint.
 * @param props - The button.
 * @param props.icon - Its icon.
 * @param props.hint - What hovering says.
 * @param props.label - Its name.
 * @param props.pressed - Whether what it opens is on screen.
 * @param props.onClick - What a press does.
 * @param props.testId - Its test id.
 * @returns The button.
 */
function RailButton({ icon: Icon, hint, label, pressed = false, onClick, testId }: { icon: LucideIcon; hint: string; label: string; pressed?: boolean; onClick: () => void; testId: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant='ghost'
          size='icon'
          aria-label={label}
          aria-pressed={pressed}
          data-testid={testId}
          className={cn('size-[var(--doc-entry-size)]', pressed && 'bg-accent-strong')}
          onClick={onClick}
        >
          <Icon className='h-4 w-4' />
        </Button>
      </TooltipTrigger>
      <TooltipContent side='left' className='max-w-xs'>{hint}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A line between two groups.
 * @returns The line.
 */
function Line(): React.JSX.Element {
  return <span aria-hidden='true' className='mx-auto my-1 h-px w-4 bg-border' />;
}

/**
 * The column.
 * @param props - What each entry opens.
 * @returns The column, or nothing while the comment panel is open.
 */
export function DocumentRail(props: DocumentRailProps): React.JSX.Element | null {
  const { commentsOpen, onOpenComments, unresolvedComments, onOpenSnapshots, onExtract, extracting, onOpenStyles } = props;
  const t = useTranslation();
  if (commentsOpen) return null;
  return (
    // Sticky inside the scroller, zero height, and pulled into the gutter by
    // the button's width and its clearance, as the `⋯` button stood before.
    // `items-start` keeps the column at its own height: stretched to the
    // zero-height row, it would shrink every button below its size.
    <div className='sticky top-5 z-10 mr-[calc((var(--doc-entry-size)+var(--doc-entry-clearance))*-1)] flex h-0 items-start justify-end'>
      <div className='flex w-[var(--doc-entry-size)] flex-col items-center gap-0.5' data-testid='doc-rail'>
        <DocumentMenuEntry commentsOpen={false} onOpenComments={onOpenComments} unresolvedComments={unresolvedComments} />
        {onOpenSnapshots === null ? null : (
          <>
            <Line />
            <RailButton icon={History} label={t('spaces.document.docMenu.restoreSnapshot')} hint={t('spaces.document.rail.snapshots')} onClick={onOpenSnapshots} testId='doc-rail-snapshots' />
          </>
        )}
        {onExtract === null ? null : (
          <>
            <Line />
            {SETTING_KINDS.map((kind) => (
              <RailButton
                key={kind}
                icon={KIND_ICONS[kind]}
                label={t(`spaces.document.rail.extract.${kind}`)}
                hint={t(`spaces.document.rail.extractHint.${kind}`)}
                pressed={extracting === kind}
                onClick={() => onExtract(kind)}
                testId={`doc-rail-extract-${kind}`}
              />
            ))}
          </>
        )}
        {onOpenStyles === null ? null : (
          <>
            <Line />
            <RailButton icon={Palette} label={t('spaces.document.rail.styles')} hint={t('spaces.document.rail.stylesHint')} onClick={onOpenStyles} testId='doc-rail-styles' />
          </>
        )}
      </div>
    </div>
  );
}
