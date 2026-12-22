// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The thumbnail at the head of a prompt's style paragraph (inner#2196 design
 * 4.2): the picked style's picture, or its name for a set without pictures,
 * named on hover and marked by a dot while its words are not the ones it was
 * written with. Pressing it
 * opens the set's styles under a remove item; a pick rewrites the style of the
 * whole template instance, as one canvas step.
 */
import { Palette } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { GENERATION_TEMPLATES, templateStyleKey, type TemplateStyleRecord, templateStylesOf } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { KEEPS_DIALOG_OPEN } from '@web/lib/keeps-dialog-open';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { cn } from '@web/lib/utils';
import type { StyleThumbHost, StyleThumbHosts } from '@web/spaces/canvas/generate/template-style-paragraph';
import { STYLE_LIST_MARGIN, TemplateStyleChoices, THUMBNAIL_STYLE_LIST } from '@web/spaces/canvas/generate/TemplateMenu';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { useTemplateStyleWords, type StyleWordsState } from '@web/spaces/canvas/generate/use-template-style-words';

/** What a panel lets its thumbnails do; a prompt editor with none shows them only. */
export interface TemplateStyleActions {
  /** Whether a press may open the style list: false on a locked node, which warns with the lock's notice. */
  mayOpen: () => boolean;
  /** Changes a template instance's style; answers whether it wrote. */
  change: (template: string, style: string) => Promise<boolean>;
  /** Takes a template instance's style out; answers whether it wrote. */
  remove: (template: string) => Promise<boolean>;
}

/** What a thumbnail is found by, holding its template's id, for focus to come back to it. */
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

/**
 * Puts focus back once a change or a removal is done (design 4.2): on the
 * template's thumbnail in this editor, a new one after a change and the same
 * one when nothing was written, else where a removal leaves it. The thumbnail
 * a write brings is drawn after the write's own task, so it is looked for then.
 * @param from - The thumbnail pressed, still in the page.
 * @param template - Its template.
 * @param write - Starts the change or removal, which may take the thumbnail out of the page at once.
 */
function focusWhenDone(from: HTMLElement, template: string, write: () => Promise<boolean>): void {
  const editor = from.closest('.ProseMirror');
  const fallback = afterRemoval(from);
  void write().then(() => {
    setTimeout(() => {
      const thumb = editor?.querySelector<HTMLElement>(`[${THUMB_ATTR}="${CSS.escape(template)}"]`);
      (thumb ?? fallback)?.focus();
    }, 0);
  });
}

interface ThumbProps {
  record: TemplateStyleRecord;
  /** Whether the style paragraph's words are no longer the record's. */
  edited: boolean;
  actions: TemplateStyleActions | undefined;
  /** Whether the style words are in; the merge tells no one, so a change of state draws the name again. */
  words: StyleWordsState;
}

/**
 * One thumbnail and the style list it opens.
 * @param root0 - Component props.
 * @param root0.record - The paragraph's style record.
 * @param root0.edited - Whether its words are no longer the record's.
 * @param root0.actions - What the panel lets it do.
 * @param root0.words - Whether the style words are in.
 * @returns The thumbnail.
 */
const Thumb = React.memo(function Thumb({ record, edited, actions, words }: ThumbProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  const button = React.useRef<HTMLButtonElement>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const template = GENERATION_TEMPLATES.find((one) => one.id === record.template);
  const set = template === undefined ? undefined : templateStylesOf(template);
  // Until the style words are in, `t` answers with the key, and the name stays empty (design 4.2).
  const key = templateStyleKey(record.set, record.style, 'name');
  const found = t(key);
  const name = found === key ? '' : found;
  const hint = name === '' ? '' : edited ? t('canvas.template.styleEdited', { name }) : name;
  const pick = React.useCallback(
    (_template: unknown, style?: string): void => {
      if (actions === undefined || style === undefined || button.current === null) return;
      focusWhenDone(button.current, record.template, () => actions.change(record.template, style));
    },
    [actions, record.template],
  );
  const remove = React.useCallback((): void => {
    if (actions === undefined || button.current === null) return;
    focusWhenDone(button.current, record.template, () => actions.remove(record.template));
  }, [actions, record.template]);
  const face = set?.thumbnails === true ? (
    <img src={`/template-styles/${record.set}/${record.style}.webp`} alt='' className='h-full w-full object-cover' />
  ) : (
    // The panel's Style input shows the same mark, so the name reads as a style, not a reference chip.
    <span className='inline-flex min-w-0 items-center gap-1 px-1 text-xs'>
      <Palette className='size-3 shrink-0' aria-hidden />
      <span className='truncate'>{name}</span>
    </span>
  );
  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && actions !== undefined && actions.mayOpen())}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={button}
              type='button'
              variant={null}
              size={null}
              {...{ [THUMB_ATTR]: record.template }}
              aria-label={hint}
              onFocusCapture={suppressTooltipFocusOpen}
              className={cn(
                // As tall as the editor's 18px line and aligned to its top, so the line keeps its pitch (measured: any
                // baseline offset makes the paragraph 1 to 3px taller).
                'relative inline-flex h-[18px] max-w-32 items-center justify-center overflow-hidden rounded-content-xs align-top ring-1 ring-border focus-visible:outline-none focus-visible:ring-ring',
                set?.thumbnails === true ? 'w-[27px]' : 'bg-chip',
              )}
            >
              {face}
              {edited && <span data-style-edited='' className='absolute inset-e-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background' />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        {hint !== '' && <TooltipContent side='top'>{hint}</TooltipContent>}
      </Tooltip>
      {template !== undefined && set !== undefined && (
        <DropdownMenuContent
          align='start'
          avoidCollisions={false}
          collisionPadding={STYLE_LIST_MARGIN}
          viewportRef={scroller}
          className={set.thumbnails ? THUMBNAIL_STYLE_LIST : 'max-h-96 w-max max-w-72'}
          {...{ [KEEPS_DIALOG_OPEN]: '' }}
          // Focus is put back by the pick or the removal, on what the write leaves.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DropdownMenuItem data-testid='generate-template-style-remove' onSelect={remove}>
            {t(`canvas.template.styleRemove.${set.id}`)}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <TemplateStyleChoices template={template} set={set} state={words} onPick={pick} current={record.style} scroller={scroller} />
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
  // The names come from the style words, which arrive on demand.
  const words = useTemplateStyleWords(shown.length > 0);
  return (
    <>
      {shown.map((host: StyleThumbHost) => createPortal(<Thumb record={host.record} edited={host.edited} actions={actions} words={words} />, host.element, host.record.template))}
    </>
  );
}
