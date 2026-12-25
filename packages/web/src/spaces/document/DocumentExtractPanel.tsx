// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel (inner#2142 design 6): at the top of the body column,
 * 560px wide and as tall as the viewport allows, its items scrolling inside.
 * It looks like the AI dialog and lives beside it; it shows each item as its
 * frame arrives and puts the checked ones, each a new card, at the end of
 * this document or another.
 */

import { ChevronDown, FileText, Sparkles, X } from 'lucide-react';
import * as React from 'react';
import { SETTING_FIELDS, type ExtractItem, type SettingKind } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Checkbox } from '@web/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { WaitingDot } from '@web/components/WaitingDot';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { useTranslation } from '@web/i18n/use-translation';
import { cutNames, withNames } from '@web/lib/slotted-text';
import { cn } from '@web/lib/utils';
import { onExtractEscape } from '@web/spaces/document/document-ai-range';
import type { ExtractEntry } from '@web/spaces/document/document-extract-session';
import { Suggestion } from '@web/spaces/document/DocumentSettingCards';
import type { DocumentExtract } from '@web/spaces/document/use-document-extract';
import { cardStyleFor, chosenStyle, type DocumentStyles } from '@web/spaces/document/use-document-styles';

interface DocumentExtractPanelProps {
  readonly extract: DocumentExtract;
  readonly styles: DocumentStyles;
  readonly documentName: string;
  /** The Project's other document Spaces. */
  readonly otherDocuments: readonly ProjectSpace[];
  /** The body's editor, for Escape typed in the body. */
  readonly editor: object;
  readonly onEditStyles: () => void;
  /** Whether the panel is out of sight (a table full screen, the snapshot panel): it keeps its session and leaves Escape alone. */
  readonly hidden: boolean;
}

/**
 * The panel.
 * @param props - The session and what the panel offers.
 * @returns The panel, or nothing while it is closed.
 */
export function DocumentExtractPanel(props: DocumentExtractPanelProps): React.JSX.Element | null {
  const { extract, styles, documentName, otherDocuments, editor, onEditStyles, hidden } = props;
  const t = useTranslation();
  const { session, dispatch, insert, herePaused } = extract;

  // Escape typed in the body closes the panel once the AI dialog, a
  // suggestion menu and the link toolbar have had theirs (document-ai-range).
  const open = session !== null && !hidden;
  React.useEffect(() => (open ? onExtractEscape(editor, () => dispatch({ type: 'close' })) : undefined), [open, editor, dispatch]);

  if (session === null) return null;
  const { kind, state, entries } = session;
  const streaming = state === 'streaming';
  const picked = entries.filter((entry) => entry.checked).length;
  const style = chosenStyle(styles, session.styleId);
  const written = cardStyleFor(styles, session.styleId);
  const styleWords = typeof written === 'string' ? written : 'ready';

  return (
    // A dialog closes on Escape (the WAI-ARIA dialog pattern), as the AI
    // dialog's does; the lint rule's allow-list leaves the dialog role out.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role='dialog'
      aria-modal='false'
      aria-label={t(`spaces.document.rail.extract.${kind}`)}
      className='grid max-h-[calc(100vh-11rem)] w-full max-w-[560px] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)_auto] rounded-overlay border border-border bg-popover text-popover-foreground shadow-md'
      data-testid='doc-extract-panel'
      onKeyDown={(event) => {
        // An input method's own Escape cancels its composition, not the panel.
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        dispatch({ type: 'close' });
      }}
    >
      <div className='flex items-center gap-2 border-b border-border px-3 py-2'>
        <Sparkles className='size-4 shrink-0 text-muted-foreground' />
        {/* A narrow page has no room for both on one line. */}
        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-x-2'>
          <span className='text-sm font-medium'>{t(`spaces.document.rail.extract.${kind}`)}</span>
          <span className='flex min-w-0 whitespace-pre text-xs text-muted-foreground'>{cutNames(t, 'spaces.document.extract.read', { document: documentName })}</span>
        </div>
        <Button variant='ghost' size='icon' className='size-7' aria-label={t('spaces.document.extract.close')} onClick={() => dispatch({ type: 'close' })} data-testid='doc-extract-close'>
          <X className='size-4' />
        </Button>
      </div>
      <div className='flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs'>
        <span className='text-muted-foreground'>{t('spaces.document.extract.applyStyle')}</span>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant='outline' size='sm' className='h-7 max-w-full gap-1 text-xs' data-testid='doc-extract-style'>
              {style === undefined ? t('spaces.document.extract.noStyle') : <bdi dir='auto' className='truncate'>{style.name}</bdi>}
              <ChevronDown className='size-3.5 shrink-0' />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start' className='w-64'>
            {styles.words === 'loading' ? <DropdownMenuLabel>{t('spaces.document.extract.stylesLoading')}</DropdownMenuLabel> : null}
            {styles.words === 'failed' ? <DropdownMenuLabel>{t('spaces.document.extract.stylesFailed')}</DropdownMenuLabel> : null}
            {styles.styles.length > 0 ? <DropdownMenuLabel>{t('spaces.document.extract.stylesGroup')}</DropdownMenuLabel> : null}
            {styles.styles.map((entry) => (
              <DropdownMenuItem key={entry.stored.id} onSelect={() => dispatch({ type: 'style', styleId: entry.stored.id })}>
                <span className='flex min-w-0 flex-col'>
                  <span className='wrap-anywhere'><bdi>{entry.name}</bdi></span>
                  <span dir='auto' className='truncate text-xs text-muted-foreground'>{entry.text.split('\n')[0]}</span>
                </span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => dispatch({ type: 'style', styleId: null })}>{t('spaces.document.extract.noStyle')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={onEditStyles}>{t('spaces.document.extract.editStyles')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className='text-muted-foreground'>{t('spaces.document.extract.styleNote')}</span>
      </div>
      <ScrollArea>
        <div className='space-y-2 p-3'>
          {state === 'done' && entries.length === 0 ? (
            <p className='py-8 text-center text-sm text-muted-foreground' data-testid='doc-extract-empty'>{t(`spaces.document.extract.empty.${kind}`)}</p>
          ) : null}
          {entries.map((entry, index) => (
            <EntryRow
              key={`${index}:${entry.item.name}`}
              entry={entry}
              index={index}
              onToggle={() => dispatch({ type: 'toggle', index })}
              kind={kind}
            />
          ))}
          {streaming ? (
            <div className='flex items-center gap-2 py-2 text-xs text-muted-foreground' data-testid='doc-extract-reading'>
              <WaitingDot />
              {t('spaces.document.extract.reading')}
            </div>
          ) : null}
        </div>
      </ScrollArea>
      <div className='flex flex-wrap items-center gap-2 border-t border-border px-3 py-2'>
        {streaming ? (
          <Button variant='outline' size='sm' onClick={() => dispatch({ type: 'stop' })} data-testid='doc-extract-stop'>{t('spaces.document.extract.stop')}</Button>
        ) : (
          <>
            <Button variant='outline' size='sm' onClick={() => dispatch({ type: 'retry' })} data-testid='doc-extract-retry'>{t('spaces.document.extract.retry')}</Button>
            {state === 'failed' ? null : (
              <>
                <span className='text-xs text-muted-foreground'>{t('spaces.document.extract.picked', { count: picked })}</span>
                {styleWords === 'loading' ? <span className='text-xs text-muted-foreground'>{t('spaces.document.extract.stylesLoading')}</span> : null}
                {styleWords === 'failed' ? <span className='text-xs text-status-error-foreground'>{t('spaces.document.extract.stylesFailed')}</span> : null}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button size='sm' className='ms-auto gap-1' disabled={picked === 0 || styleWords !== 'ready'} data-testid='doc-extract-insert'>
                      {t('spaces.document.extract.insert')}
                      <ChevronDown className='size-3.5' />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align='end' className='w-64'>
                    <DisabledHint hint={herePaused ? t('spaces.document.extract.herePaused') : null}>
                      <DropdownMenuItem disabled={herePaused} onSelect={() => insert({ kind: 'here' })} data-testid='doc-extract-insert-here'>
                        {t('spaces.document.extract.insertHere')}
                      </DropdownMenuItem>
                    </DisabledHint>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>{t('spaces.document.extract.insertOther')}</DropdownMenuLabel>
                    {otherDocuments.length === 0 ? (
                      <DropdownMenuItem disabled>{t('spaces.document.extract.noOtherDocument')}</DropdownMenuItem>
                    ) : (
                      otherDocuments.map((space) => (
                        <DropdownMenuItem key={space.id} onSelect={() => insert({ kind: 'other', spaceId: space.id })} data-testid={`doc-extract-insert-${space.id}`}>
                          <FileText className='size-4' />
                          <span dir='auto' className='truncate'>{space.name}</span>
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A disabled row's reason on hover.
 * @param props - The row and its reason.
 * @param props.hint - Why it is disabled, null when it is not.
 * @param props.children - The row.
 * @returns The row, with its reason when there is one.
 */
function DisabledHint({ hint, children }: { hint: string | null; children: React.ReactElement }): React.JSX.Element {
  if (hint === null) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div>{children}</div>
      </TooltipTrigger>
      <TooltipContent side='left'>{hint}</TooltipContent>{/* direction:allow -- always a sentence from the catalogs */}
    </Tooltip>
  );
}

/**
 * One item.
 * @param props - The item.
 * @param props.entry - The item and whether it is checked.
 * @param props.index - Its place in the session.
 * @param props.onToggle - Checks or unchecks it.
 * @param props.kind - What the session extracts.
 * @returns The row.
 */
function EntryRow({ entry, index, onToggle, kind }: { entry: ExtractEntry; index: number; onToggle: () => void; kind: SettingKind }): React.JSX.Element {
  const t = useTranslation();
  const { item, checked } = entry;
  /**
   * A field's name.
   * @param field - The field.
   * @returns Its name in the interface language.
   */
  const label = (field: string): string => t(`spaces.document.settings.field.${field}`);
  return (
    <label
      className={cn('block cursor-pointer rounded-content-sm border p-2.5', checked ? 'border-active-border' : 'border-border opacity-70')}
      data-testid='doc-extract-item'
      data-index={index}
    >
      <span className='flex items-center gap-2'>
        <Checkbox checked={checked} onCheckedChange={onToggle} />
        <span dir='auto' className='text-sm font-semibold'>{item.name}</span>
        {item.scenes === '' ? null : <span className='text-xs text-muted-foreground'>{withNames(t, 'spaces.document.extract.scenes', { scenes: item.scenes })}</span>}
      </span>
      <ItemFields item={item} kind={kind} label={label} />
    </label>
  );
}

/**
 * An item's fields at a glance.
 * @param props - The item.
 * @param props.item - The item.
 * @param props.kind - Its kind.
 * @param props.label - A field's name.
 * @returns The fields.
 */
function ItemFields({ item, kind, label }: { item: ExtractItem; kind: SettingKind; label: (field: string) => string }): React.JSX.Element {
  const t = useTranslation();
  const fields = item.fields as Readonly<Record<string, string>>;
  return (
    // The names of a column share one width, so its values start on one line; two columns of fields where each has 10rem.
    <span className='@container mt-1.5 block'>
      <span className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 ps-6 text-xs @min-[22.25rem]:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]'>
        {SETTING_FIELDS[kind].map((field) => {
          const value = fields[field] ?? '';
          const suggested = item.suggestions.find((s) => s.field === field);
          return (
            <span key={field} className='col-span-2 grid grid-cols-subgrid gap-x-1.5'>
              <span className='w-min min-w-16 text-muted-foreground'>{label(field)}</span>
              {value === '' ? (
                <span className='min-w-0 break-words text-muted-foreground'>
                  <span className='text-status-warning-foreground'>{t('spaces.document.settings.missing')}</span>
                  {suggested === undefined ? null : <> · <Suggestion value={suggested.value} /></>}
                </span>
              ) : (
                <span dir='auto' className='min-w-0 break-words'>{value}</span>
              )}
            </span>
          );
        })}
      </span>
    </span>
  );
}
