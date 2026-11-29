// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel (inner#2142 design 6): at the top of the body column,
 * 560px wide and as tall as the viewport allows, its items scrolling inside.
 * It looks like the AI dialog and lives beside it; it shows each item as its
 * frame arrives, what it is against this document's cards, and inserts the
 * checked ones here or into another document.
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
import { cn } from '@web/lib/utils';
import { onExtractEscape } from '@web/spaces/document/document-ai-range';
import type { ExtractEntry } from '@web/spaces/document/document-extract-session';
import { readSettingCards } from '@web/spaces/document/document-setting-card';
import { compareItem } from '@web/spaces/document/document-setting-merge';
import type { DocumentExtract } from '@web/spaces/document/use-document-extract';
import { chosenStyle, type DocumentStyles } from '@web/spaces/document/use-document-styles';

/** The status tags' colours. */
const STATUS_TAG = {
  new: 'bg-status-success-bg text-status-success-foreground',
  changed: 'bg-status-warning-bg text-status-warning-foreground',
  same: 'bg-muted text-muted-foreground',
} as const;

interface DocumentExtractPanelProps {
  readonly extract: DocumentExtract;
  readonly styles: DocumentStyles;
  readonly documentName: string;
  /** The Project's other document Spaces. */
  readonly otherDocuments: readonly ProjectSpace[];
  /** The editor, for the status lines and Escape in the body. */
  readonly editor: { readonly prosemirrorState: { readonly doc: Parameters<typeof readSettingCards>[0] } };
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
  const shown = entries.filter((entry) => !entry.item.skipped);
  const skipped = entries.filter((entry) => entry.item.skipped);
  const picked = entries.filter((entry) => entry.checked).length;
  const style = chosenStyle(styles, session.styleId);
  // A film style's words come from the language pack: the insert waits for
  // them, and cannot go on without them (design 6.2).
  const styleWords = style !== undefined && style.stored.presetId !== null ? styles.words : 'ready';
  const cards = readSettingCards(editor.prosemirrorState.doc).map((entry) => entry.card);

  return (
    // A dialog closes on Escape (the WAI-ARIA dialog pattern), as the AI
    // dialog's does; the lint rule's allow-list leaves the dialog role out.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role='dialog'
      aria-modal='false'
      aria-label={t(`spaces.document.rail.extract.${kind}`)}
      className='flex max-h-[calc(100vh-11rem)] w-full max-w-[560px] flex-col rounded-content-md border border-border bg-popover text-popover-foreground shadow-md'
      data-testid='doc-extract-panel'
      onKeyDown={(event) => {
        // An input method's own Escape cancels its composition, not the panel.
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        dispatch({ type: 'close' });
      }}
    >
      <div className='flex items-center gap-2 border-b border-border px-3 py-2'>
        <Sparkles className='size-4 text-muted-foreground' />
        <span className='text-sm font-medium'>{t(`spaces.document.rail.extract.${kind}`)}</span>
        <span className='truncate text-xs text-muted-foreground'>· {t('spaces.document.extract.read', { document: documentName })}</span>
        <Button variant='ghost' size='icon' className='ml-auto size-7' aria-label={t('spaces.document.extract.close')} onClick={() => dispatch({ type: 'close' })} data-testid='doc-extract-close'>
          <X className='size-4' />
        </Button>
      </div>
      <div className='flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs'>
        <span className='text-muted-foreground'>{t('spaces.document.extract.applyStyle')}</span>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant='outline' size='sm' className='h-7 gap-1 text-xs' data-testid='doc-extract-style'>
              {style === undefined ? t('spaces.document.extract.noStyle') : style.name}
              <ChevronDown className='size-3.5' />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start' className='w-64'>
            {styles.words === 'loading' ? <DropdownMenuLabel>{t('spaces.document.extract.stylesLoading')}</DropdownMenuLabel> : null}
            {styles.words === 'failed' ? <DropdownMenuLabel>{t('spaces.document.extract.stylesFailed')}</DropdownMenuLabel> : null}
            {styles.styles.length > 0 ? <DropdownMenuLabel>{t('spaces.document.extract.stylesGroup')}</DropdownMenuLabel> : null}
            {styles.styles.map((entry) => (
              <DropdownMenuItem key={entry.stored.id} onSelect={() => dispatch({ type: 'style', styleId: entry.stored.id })}>
                <span className='flex min-w-0 flex-col'>
                  <span>{entry.name}</span>
                  <span className='truncate text-xs text-muted-foreground'>{entry.text.split('\n')[0]}</span>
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
      <ScrollArea className='min-h-0 flex-1'>
        <div className='space-y-2 p-3'>
          <div className='rounded-content-sm bg-muted px-2 py-1.5 text-xs text-muted-foreground'>
            {t('spaces.document.extract.rule', { rule: t(`spaces.document.extract.ruleText.${kind}`) })}
            {skipped.length > 0 ? (
              <div data-testid='doc-extract-skipped'>
                {t('spaces.document.extract.skipped', {
                  items: skipped.map((entry) => t('spaces.document.extract.skippedItem', { name: entry.item.name, reason: entry.item.skipReason })).join(t('spaces.document.settings.separator')),
                })}
              </div>
            ) : null}
          </div>
          {state === 'done' && shown.length === 0 ? (
            <p className='py-8 text-center text-sm text-muted-foreground' data-testid='doc-extract-empty'>{t(`spaces.document.extract.empty.${kind}`)}</p>
          ) : null}
          {entries.map((entry, index) =>
            entry.item.skipped ? null : (
              <EntryRow
                key={`${index}:${entry.item.name}`}
                entry={entry}
                index={index}
                lines={entry.status === 'new' ? [] : compareItem(entry.item, cards, kind).lines}
                onToggle={() => dispatch({ type: 'toggle', index })}
                kind={kind}
              />
            ),
          )}
          {streaming ? (
            <div className='flex items-center gap-2 py-2 text-xs text-muted-foreground' data-testid='doc-extract-reading'>
              <WaitingDot />
              {t('spaces.document.extract.reading')}
            </div>
          ) : null}
        </div>
      </ScrollArea>
      <div className='flex items-center gap-2 border-t border-border px-3 py-2'>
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
                    <Button size='sm' className='ml-auto gap-1' disabled={picked === 0 || styleWords !== 'ready'} data-testid='doc-extract-insert'>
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
                          <span className='truncate'>{space.name}</span>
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
      <TooltipContent side='left'>{hint}</TooltipContent>
    </Tooltip>
  );
}

/**
 * One item.
 * @param props - The item.
 * @param props.entry - The item, its status and whether it is checked.
 * @param props.index - Its place in the session.
 * @param props.lines - How its fields compare with its card.
 * @param props.onToggle - Checks or unchecks it.
 * @param props.kind - What the session extracts.
 * @returns The row.
 */
function EntryRow({ entry, index, lines, onToggle, kind }: { entry: ExtractEntry; index: number; lines: ReturnType<typeof compareItem>['lines']; onToggle: () => void; kind: SettingKind }): React.JSX.Element {
  const t = useTranslation();
  const { item, status, checked } = entry;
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
      data-status={status}
    >
      <span className='flex items-center gap-2'>
        <Checkbox checked={checked} onCheckedChange={onToggle} />
        <span className='text-sm font-semibold'>{item.name}</span>
        {item.scenes === '' ? null : <span className='text-xs text-muted-foreground'>{t('spaces.document.extract.scenes', { scenes: item.scenes })}</span>}
        <span className={cn('ml-auto whitespace-nowrap rounded-chrome-sm px-1.5 py-0.5 text-xs', STATUS_TAG[status])}>{t(`spaces.document.extract.status.${status}`)}</span>
      </span>
      {status === 'new' ? (
        <NewFields item={item} kind={kind} label={label} />
      ) : (
        <span className='mt-1 block space-y-0.5 pl-6 text-xs'>
          {lines.map((line) =>
            line.change === 'new' ? (
              <span key={line.field} className='block'>
                <span className='text-muted-foreground'>{label(line.field)}</span>{' '}
                <s className='text-muted-foreground'>{line.from}</s> → <b>{line.to}</b>
              </span>
            ) : (
              <span key={line.field} className='block text-status-info-foreground'>{t('spaces.document.extract.kept', { field: label(line.field) })}</span>
            ),
          )}
          {status === 'same' && lines.length === 0 ? <span className='block text-muted-foreground'>{t('spaces.document.extract.same')}</span> : null}
          {status === 'changed' ? <span className='block text-muted-foreground'>{t('spaces.document.extract.changedNote')}</span> : null}
        </span>
      )}
    </label>
  );
}

/**
 * A new item's fields at a glance.
 * @param props - The item.
 * @param props.item - The item.
 * @param props.kind - Its kind.
 * @param props.label - A field's name.
 * @returns The fields.
 */
function NewFields({ item, kind, label }: { item: ExtractItem; kind: SettingKind; label: (field: string) => string }): React.JSX.Element {
  const t = useTranslation();
  const fields = item.fields as Readonly<Record<string, string>>;
  return (
    <span className='mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 pl-6 text-xs'>
      {SETTING_FIELDS[kind].map((field) => {
        const value = fields[field] ?? '';
        const suggested = item.suggestions.find((s) => s.field === field);
        return (
          <span key={field} className='flex gap-1.5'>
            <span className='w-16 shrink-0 text-muted-foreground'>{label(field)}</span>
            {value === '' ? (
              <span className='text-status-warning-foreground'>
                {t('spaces.document.settings.missing')}
                {suggested === undefined ? null : ` · ${t('spaces.document.settings.suggestion', { value: suggested.value })}`}
              </span>
            ) : (
              <span className='min-w-0 break-words'>{value}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}
