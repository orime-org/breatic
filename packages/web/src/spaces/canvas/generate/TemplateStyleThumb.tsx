// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The thumbnail at the head of a prompt's style paragraph (inner#2196 design
 * 4.2): the picked style's picture, or its name for a set without pictures,
 * named on hover and marked by a dot once its words were changed. Pressing it
 * opens the set's styles under a remove item; a pick rewrites the style of the
 * whole template instance, as one canvas step.
 */
import * as React from 'react';
import { createPortal } from 'react-dom';

import { getLocale, GENERATION_TEMPLATES, templateStyleKey, templateStylesOf } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { KEEPS_DIALOG_OPEN } from '@web/lib/keeps-dialog-open';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { cn } from '@web/lib/utils';
import { ensureTemplateStyleMessages } from '@web/spaces/canvas/generate/template-style-messages';
import type { StyleThumbHost, StyleThumbHosts } from '@web/spaces/canvas/generate/template-style-paragraph';
import type { TemplateStyleRecord } from '@web/spaces/canvas/generate/template-style-record';
import { TemplateStyleChoices, type StyleWordsState } from '@web/spaces/canvas/generate/TemplateMenu';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';

/** What a panel lets its thumbnails do; a prompt editor with none shows them only. */
export interface TemplateStyleActions {
  /** Whether the panel's node is locked now, read on each press: the thumbnail then opens nothing. */
  isLocked: () => boolean;
  /** Changes a template instance's style. */
  change: (template: string, style: string) => Promise<void>;
  /** Takes a template instance's style out. */
  remove: (template: string) => Promise<void>;
}

/** What a thumbnail is found by, for focus to come back to it. */
const THUMB_ATTR = 'data-style-thumb';

/**
 * Where focus goes once a style is removed: the full screen it was removed
 * in, else the panel's template button.
 * @param from - An element inside the editor.
 * @returns The target, if one is found.
 */
function afterRemoval(from: Element): HTMLElement | null {
  const dialog = from.closest<HTMLElement>('[role="dialog"]');
  if (dialog !== null) return dialog;
  for (let at: Element | null = from.parentElement; at !== null; at = at.parentElement) {
    const trigger = at.querySelector<HTMLElement>('[data-template-trigger]');
    if (trigger !== null) return trigger;
  }
  return null;
}

/** The template whose new thumbnail takes focus once a change lands, per editor. */
const focusNext = new WeakMap<StyleThumbHosts, string>();

interface ThumbProps {
  record: TemplateStyleRecord;
  hosts: StyleThumbHosts;
  actions: TemplateStyleActions | undefined;
  /** How many times style words have arrived: the merge tells no one, and a new count draws the thumbnail again with its name. */
  arrivals: number;
}

/**
 * One thumbnail and the style list it opens.
 * @param root0 - Component props.
 * @param root0.record - The paragraph's style record.
 * @param root0.hosts - The editor's hosts, for focus to find the new thumbnail.
 * @param root0.actions - What the panel lets it do.
 * @returns The thumbnail.
 */
const Thumb = React.memo(function Thumb({ record, hosts, actions }: ThumbProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  const button = React.useRef<HTMLButtonElement>(null);
  const template = GENERATION_TEMPLATES.find((one) => one.id === record.template);
  const set = template === undefined ? undefined : templateStylesOf(template);
  const locale = getLocale();
  const name = t(templateStyleKey(record.set, record.style, 'name'));
  const hint = record.edited ? t('canvas.template.styleEdited', { name }) : name;
  const [words, setWords] = React.useState<Readonly<Record<string, boolean>>>({});
  React.useEffect(() => {
    if (!open) return undefined;
    let live = true;
    void ensureTemplateStyleMessages(locale).then((ok) => {
      if (live) setWords((prev) => ({ ...prev, [locale]: ok }));
    });
    return () => {
      live = false;
    };
  }, [open, locale]);
  const known = words[locale];
  const state: StyleWordsState = known === undefined ? 'loading' : known ? 'ready' : 'failed';
  React.useEffect(() => {
    // The paragraph a change wrote comes with a new thumbnail, which takes the focus.
    if (focusNext.get(hosts) !== record.template) return;
    focusNext.delete(hosts);
    button.current?.focus();
  }, [hosts, record.template]);
  const pick = React.useCallback(
    (_template: unknown, style?: string): void => {
      if (actions === undefined || style === undefined) return;
      focusNext.set(hosts, record.template);
      void actions.change(record.template, style);
    },
    [actions, hosts, record.template],
  );
  const remove = React.useCallback((): void => {
    if (actions === undefined) return;
    const target = button.current === null ? null : afterRemoval(button.current);
    void actions.remove(record.template).then(() => target?.focus());
  }, [actions, record.template]);
  const face = set?.thumbnails === true ? (
    <img src={`/template-styles/${record.set}/${record.style}.webp`} alt='' className='h-full w-full object-cover' />
  ) : (
    <span className='truncate px-1 text-xs'>{name}</span>
  );
  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && actions !== undefined && !actions.isLocked())}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={button}
              type='button'
              variant={null}
              size={null}
              {...{ [THUMB_ATTR]: '' }}
              aria-label={hint}
              onFocusCapture={suppressTooltipFocusOpen}
              className={cn(
                'relative inline-flex h-5 max-w-32 items-center justify-center overflow-hidden rounded-chrome-sm align-middle ring-1 ring-border focus-visible:outline-none focus-visible:ring-ring',
                set?.thumbnails === true ? 'w-8' : 'bg-muted',
              )}
            >
              {face}
              {record.edited && <span className='absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background' />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side='top'>{hint}</TooltipContent>
      </Tooltip>
      {template !== undefined && set !== undefined && (
        <DropdownMenuContent
          align='start'
          avoidCollisions={false}
          className={cn('max-h-96', set.thumbnails ? 'w-80' : 'w-max max-w-72')}
          {...{ [KEEPS_DIALOG_OPEN]: '' }}
          // Focus is put back by the pick or the removal, on what the write leaves.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DropdownMenuItem data-testid='generate-template-style-remove' onSelect={remove}>
            {t('canvas.template.styleRemove')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <TemplateStyleChoices template={template} set={set} state={state} onPick={pick} current={record.style} />
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
});

/**
 * Every style thumbnail an editor shows, rendered into the hosts its widgets made.
 * @param root0 - Component props.
 * @param root0.hosts - The editor's hosts.
 * @param root0.actions - What the panel lets them do.
 * @returns The portals.
 */
export function TemplateStyleThumbs({ hosts, actions }: { hosts: StyleThumbHosts; actions: TemplateStyleActions | undefined }): React.JSX.Element {
  const shown = React.useSyncExternalStore(hosts.subscribe, hosts.current, hosts.current);
  const locale = getLocale();
  const styled = shown.length > 0;
  const [arrivals, loaded] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    // The names come from the style words, which arrive on demand.
    if (!styled) return;
    void ensureTemplateStyleMessages(locale).then(() => loaded());
  }, [styled, locale]);
  return (
    <>
      {shown.map((host: StyleThumbHost) => createPortal(<Thumb record={host.record} hosts={hosts} actions={actions} arrivals={arrivals} />, host.element, keyOf(host)))}
    </>
  );
}

/** A stable key per host element. */
const keys = new WeakMap<HTMLElement, string>();
let nextKey = 0;

/**
 * The React key a host's portal goes under.
 * @param host - The host.
 * @returns Its key.
 */
function keyOf(host: StyleThumbHost): string {
  let key = keys.get(host.element);
  if (key === undefined) {
    nextKey += 1;
    key = `style-thumb-${String(nextKey)}`;
    keys.set(host.element, key);
  }
  return key;
}
