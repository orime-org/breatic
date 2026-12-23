// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The column of entries in the body's right-hand gutter (inner#2142 design
 * 8.1, 17.4), sticky at the top: opening a document (inner#2351), comments,
 * snapshots, the four extractions (characters, scenes, props, shots) and the
 * style settings, in that order
 * with a line between the groups. Hovering a button shows its name and
 * nothing else. The gutter is as wide as one button (`--doc-entry-size`), so
 * the column adds no width.
 */

import { Clapperboard, Film, FolderOpen, History, MessageSquare, Package, Palette, UserRound, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { SETTING_KINDS, type SettingKind } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

/** Each kind's icon. */
const KIND_ICONS: Readonly<Record<SettingKind, LucideIcon>> = { character: UserRound, scene: Clapperboard, prop: Package, shot: Film };

interface DocumentRailProps {
  /** Opens a file into the body, or null for a viewer or commenter. */
  readonly onOpenDocument: (() => void) | null;
  /** Whether an opened file is being read. */
  readonly openingDocument: boolean;
  /** Whether the comment panel is on screen. */
  readonly commentsOpen: boolean;
  /** Opens the comment panel; closing it is the panel's own button. */
  readonly onOpenComments: () => void;
  /** How many threads are unresolved, which marks the comments button with a dot. */
  readonly unresolvedComments: number;
  /** Opens the snapshot panel, or null where the document has none. */
  readonly onOpenSnapshots: (() => void) | null;
  /** Starts extracting a kind, or null for a viewer or commenter. */
  readonly onExtract: ((kind: SettingKind) => void) | null;
  /** The kind the extract panel shows, null when it is closed. */
  readonly extracting: SettingKind | null;
  /** Opens the style settings, or null outside a Project. */
  readonly onOpenStyles: (() => void) | null;
}

/**
 * One button of the column, named on hover.
 * @param props - The button.
 * @param props.icon - Its icon.
 * @param props.label - Its name, which hovering shows.
 * @param props.pressed - Whether what it opens is on screen.
 * @param props.dot - Whether it carries the unresolved-comments dot.
 * @param props.loading - Whether what it started is still running; a press then does nothing.
 * @param props.onClick - What a press does.
 * @param props.testId - Its test id.
 * @returns The button.
 */
function RailButton({ icon: Icon, label, pressed = false, dot = false, loading = false, onClick, testId }: { icon: LucideIcon; label: string; pressed?: boolean; dot?: boolean; loading?: boolean; onClick: () => void; testId: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant='ghost'
          size='icon'
          aria-label={label}
          aria-pressed={pressed}
          data-testid={testId}
          className={cn('relative size-[var(--doc-entry-size)]', pressed && 'bg-accent-strong')}
          loading={loading}
          icon={<Icon className='h-4 w-4' />}
          onClick={onClick}
        >
          {/* Inside the button so it travels with it, and
              `pointer-events-none` so it never takes the press. `status-info`
              rather than the palette blue it aliases: the palette lives in
              `:root`, not `@theme`, so `bg-palette-blue` is not generated. */}
          {dot && (
            <span
              data-testid={`${testId}-dot`}
              className='pointer-events-none absolute inset-e-1 top-1 size-1.5 rounded-full bg-status-info'
            />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side='left'>{label}</TooltipContent>{/* direction:allow -- always a name from the catalogs */}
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
  const { onOpenDocument, openingDocument, commentsOpen, onOpenComments, unresolvedComments, onOpenSnapshots, onExtract, extracting, onOpenStyles } = props;
  const t = useTranslation();
  if (commentsOpen) return null;
  return (
    // Sticky inside the scroller, zero height, and pulled into the gutter by
    // the button's width and its clearance.
    // `items-start` keeps the column at its own height: stretched to the
    // zero-height row, it would shrink every button below its size.
    <div className='sticky top-5 z-10 me-[calc((var(--doc-entry-size)+var(--doc-entry-clearance))*-1)] flex h-0 items-start justify-end'>
      <div className='flex w-[var(--doc-entry-size)] flex-col items-center gap-0.5' data-testid='doc-rail'>
        {onOpenDocument === null ? null : (
          <>
            <RailButton icon={FolderOpen} label={t('spaces.document.rail.open')} loading={openingDocument} onClick={onOpenDocument} testId='doc-rail-open' />
            <Line />
          </>
        )}
        <RailButton icon={MessageSquare} label={t('spaces.document.rail.comments')} dot={unresolvedComments > 0} onClick={onOpenComments} testId='doc-rail-comments' />
        {onOpenSnapshots === null ? null : (
          <RailButton icon={History} label={t('spaces.document.rail.snapshots')} onClick={onOpenSnapshots} testId='doc-rail-snapshots' />
        )}
        {onExtract === null ? null : (
          <>
            <Line />
            {SETTING_KINDS.map((kind) => (
              <RailButton
                key={kind}
                icon={KIND_ICONS[kind]}
                label={t(`spaces.document.rail.extract.${kind}`)}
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
            <RailButton icon={Palette} label={t('spaces.document.rail.styles')} onClick={onOpenStyles} testId='doc-rail-styles' />
          </>
        )}
      </div>
    </div>
  );
}
