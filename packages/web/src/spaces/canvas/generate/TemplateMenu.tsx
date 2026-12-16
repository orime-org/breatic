// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { LayoutTemplate } from 'lucide-react';
import * as React from 'react';

import {
  templateGoalsFor,
  templateStyleKey,
  templateStylesOf,
  type GenerationNodeType,
  type GenerationTemplate,
  type TemplateStyleSet,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrailing,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { cn } from '@web/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { StyleCategoryButtons, stylesInCategory } from '@web/features/template-styles/StyleCategoryButtons';
import { useTranslation } from '@web/i18n/use-translation';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { templateServed } from '@web/spaces/canvas/generate/template-writes';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { useTemplateStyleWords, type StyleWordsState } from '@web/spaces/canvas/generate/use-template-style-words';

/**
 * The size of a style list with thumbnails, wherever it opens: wide enough for
 * its category buttons on one row in every language and four styles to a row,
 * and no taller than a comfortable list beside the row that opened it, its
 * styles scrolling inside (inner#2274).
 */
export const THUMBNAIL_STYLE_LIST = 'w-[46rem] max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height))]';

/**
 * How far a style list keeps from the screen's edges, in px: the template menu's list is moved and capped to keep it;
 * the list a style thumbnail opens follows the canvas, so it only caps its height by it.
 */
export const STYLE_LIST_MARGIN = 16;

interface TemplateMenuProps {
  /** The panel's node type: it lists only that type's templates. */
  nodeType: GenerationNodeType;
  /** Every model this deployment serves, across node types: a template's nodes can run in several. */
  models: readonly { name: string }[];
  /** Applies the picked template to the node, with the style picked for a styled one (inner#1817). */
  onPick: (template: GenerationTemplate, style?: string) => void;
}

interface TemplateStyleChoicesProps {
  template: GenerationTemplate;
  set: TemplateStyleSet;
  state: StyleWordsState;
  onPick: (template: GenerationTemplate, style?: string) => void;
  /** The style in effect, marked in the list (inner#2196) and scrolled into the middle of it as it opens. */
  current?: string;
  /** The element that scrolls the list: a category pick takes it back to the top. */
  scroller: React.RefObject<HTMLDivElement | null>;
}

/**
 * Scrolls a list so one of its rows sits in its middle. Measured as drawn, then divided by how far the list's opening
 * animation has scaled it, so the scroll is in the list's own pixels.
 * @param scroller - The element that scrolls the list.
 * @param row - The row.
 */
function centreIn(scroller: HTMLElement, row: HTMLElement): void {
  const box = scroller.getBoundingClientRect();
  const scale = scroller.offsetHeight > 0 ? box.height / scroller.offsetHeight : 1;
  const at = row.getBoundingClientRect();
  const top = (at.top - box.top) / scale + scroller.scrollTop;
  scroller.scrollTo({ top: top - (box.height - at.height) / scale / 2 });
}

/**
 * A styled template's list of styles (inner#1817): a loading row until the
 * style words arrive, a refresh hint if they fail, then the set's styles. A
 * set with categories puts a row of category buttons on top that filters it,
 * All first; a set with thumbnails lays them out four to a row (inner#2274).
 * @param root0 - Component props.
 * @param root0.template - The styled template.
 * @param root0.set - Its style set.
 * @param root0.state - Where the style words stand.
 * @param root0.onPick - Applies the template with the picked style.
 * @param root0.current - The style in effect, marked.
 * @param root0.scroller - The element that scrolls the list.
 * @returns The list.
 */
export const TemplateStyleChoices = React.memo(function TemplateStyleChoices({
  template,
  set,
  state,
  onPick,
  current,
  scroller,
}: TemplateStyleChoicesProps): React.JSX.Element {
  const t = useTranslation();
  const [category, setCategory] = React.useState<string | null>(null);
  const currentRow = React.useRef<HTMLDivElement>(null);
  // After commit, not in the layout pass: the scroller is an ancestor, and React attaches an ancestor's ref after
  // its children's layout effects run. The menu caps its height only once it has measured its room, so the style is
  // centred the first time the scroller can scroll, and never again: a later resize leaves the user's scroll alone.
  React.useEffect(() => {
    const box = scroller.current;
    const row = currentRow.current;
    if (state !== 'ready' || box === null || row === null) return undefined;
    const watch = new ResizeObserver(() => place());
    /** Centres the style once the scroller can scroll. */
    function place(): void {
      if (box === null || row === null || box.scrollHeight <= box.clientHeight) return;
      watch.disconnect();
      centreIn(box, row);
    }
    watch.observe(box);
    place();
    return () => watch.disconnect();
  }, [state, scroller]);
  const pickCategory = React.useCallback(
    (next: string | null): void => {
      setCategory(next);
      scroller.current?.scrollTo({ top: 0 });
    },
    [scroller],
  );
  if (state === 'loading') {
    return <p data-testid='generate-template-styles-loading' className='px-2 py-1.5 text-sm text-muted-foreground'>{t('common.loading')}</p>;
  }
  if (state === 'failed') {
    return <p data-testid='generate-template-styles-failed' className='px-2 py-1.5 text-sm text-muted-foreground'>{t('canvas.template.styleLoadFailed')}</p>;
  }
  const shown = stylesInCategory(set, category);
  return (
    <>
      <StyleCategoryButtons
        set={set}
        value={category}
        onChange={pickCategory}
        testIdPrefix='generate-template-style-category'
        // Out to the list's edges, so the line under it spans the list and it stays where it rests once scrolled; at
        // the top of the list it also takes the rows' top padding. Its buttons line up with the thumbnails' left edge.
        className='sticky top-0 z-10 -mx-1 border-b border-border bg-popover px-2.5 pb-2.5 pt-2 first:-mt-1'
      />
      <div className={set.thumbnails ? 'grid grid-cols-4 gap-1' : undefined}>
        {shown.map((style) => (
          <DropdownMenuItem
            key={style.id}
            ref={style.id === current ? currentRow : undefined}
            data-testid={`generate-template-style-${style.id}`}
            onSelect={() => onPick(template, style.id)}
            className={cn(set.thumbnails && 'flex-col items-start gap-1 p-1.5', style.id === current && 'bg-accent-strong focus:bg-accent-strong')}
          >
            {set.thumbnails && (
              <img
                src={`/template-styles/${set.id}/${style.id}.webp`}
                alt=''
                loading='lazy'
                className='aspect-[4/3] w-full rounded-content-xs bg-muted object-cover'
              />
            )}
            <span className={set.thumbnails ? 'text-pretty text-xs' : undefined}>
              {keepHyphenatedWordsWhole(t(templateStyleKey(set.id, style.id, 'name')))}
            </span>
          </DropdownMenuItem>
        ))}
      </div>
    </>
  );
});

/**
 * A template line with each hyphenated word kept whole: a browser may wrap
 * after any hyphen, which leaves half a word on the next line.
 * @param line - The line.
 * @returns Its parts, each hyphenated word in a span that does not wrap.
 */
function keepHyphenatedWordsWhole(line: string): React.ReactNode[] {
  return line
    .split(/(\S+-\S+)/)
    .map((part, index) => (index % 2 === 1 ? <span key={index} className='whitespace-nowrap'>{part}</span> : part));
}

interface TemplateRowProps {
  testId: string;
  /** The row's name: the template's, or a goal's when the goal holds only it. */
  title: string;
  template: GenerationTemplate;
  available: boolean;
  styleState: StyleWordsState;
  onPick: (template: GenerationTemplate, style?: string) => void;
}

/**
 * One template's row: a name with the template's line under it. It opens the
 * template's styles when it has some, else picking it applies the template; a
 * template whose model this deployment lacks reads unavailable and cannot be
 * picked. A goal holding one template is drawn as this row under the goal's
 * name (inner#2274).
 * @param root0 - Component props.
 * @param root0.testId - The row's test id.
 * @param root0.title - The row's name.
 * @param root0.template - The template.
 * @param root0.available - Whether this deployment serves every model the template runs on.
 * @param root0.styleState - Where the style words stand.
 * @param root0.onPick - Applies the template, with the picked style for a styled one.
 * @returns The row.
 */
function TemplateRow({ testId, title, template, available, styleState, onPick }: TemplateRowProps): React.JSX.Element {
  const t = useTranslation();
  const scroller = React.useRef<HTMLDivElement>(null);
  const set = templateStylesOf(template);
  const label = (
    <span className='flex min-w-0 flex-1 flex-col items-start gap-0.5'>
      <span className='flex w-full items-center justify-between gap-2'>
        <span>{title}</span>
        {!available && <DropdownMenuTrailing>{t('canvas.template.unavailable')}</DropdownMenuTrailing>}
      </span>
      <span className='text-pretty text-xs text-muted-foreground in-data-[highlighted]:text-foreground [word-break:auto-phrase]'>
        {keepHyphenatedWordsWhole(t(`canvas.template.${template.id}.description`))}
      </span>
    </span>
  );
  if (set !== undefined && available) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger data-testid={testId} className='items-start gap-2 [&>svg]:mt-0.5'>
          {label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={set.thumbnails ? THUMBNAIL_STYLE_LIST : undefined} collisionPadding={STYLE_LIST_MARGIN} viewportRef={scroller}>
          <TemplateStyleChoices template={template} set={set} state={styleState} onPick={onPick} scroller={scroller} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  return (
    <DropdownMenuItem data-testid={testId} disabled={!available} onSelect={() => onPick(template)} className='items-start'>
      {label}
    </DropdownMenuItem>
  );
}

/**
 * The template button in a generate panel's corner, left of the close button,
 * and the list it opens (inner#977): the creative goals of the node type's
 * templates, each opening a submenu of its templates (inner#1807). A goal
 * holding one template is that template itself, so no level lists it alone
 * (inner#2274): picked from the goal row, or opening on its styles, with its
 * line under the goal's name. A template whose model this deployment lacks
 * stays listed but cannot be picked.
 * @param root0 - Component props.
 * @param root0.nodeType - The panel's node type.
 * @param root0.models - The models this deployment serves for it.
 * @param root0.onPick - Applies the picked template.
 * @returns The button and its menu.
 */
export const TemplateMenu = React.memo(function TemplateMenu({
  nodeType,
  models,
  onPick,
}: TemplateMenuProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  const goals = templateGoalsFor(nodeType);
  const served = React.useMemo(() => new Set(models.map((m) => m.name)), [models]);
  const styled = goals.some(({ templates }) => templates.some((template) => templateStylesOf(template) !== undefined));
  // The style words of the menu's locale download the first time it opens (inner#1817).
  const styleState = useTemplateStyleWords(open && styled);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type='button'
              variant={null}
              size={null}
              data-testid='generate-template-trigger'
              data-template-trigger=''
              aria-label={t('canvas.template.title')}
              onFocusCapture={suppressTooltipFocusOpen}
              className='flex h-6 w-6 items-center justify-center rounded-overlay text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-accent-foreground'
            >
              <LayoutTemplate className='h-3.5 w-3.5' aria-hidden='true' />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side='top'>{t('canvas.template.title')}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align='end' avoidCollisions={false} className='w-max max-w-72'>
        <DropdownMenuLabel>{t('canvas.template.title')}</DropdownMenuLabel>
        {goals.length === 0 ? (
          <p data-testid='generate-template-empty' className='px-2 py-1.5 text-sm text-muted-foreground'>
            {t('canvas.template.empty')}
          </p>
        ) : (
          goals.map(({ goal, templates }) => {
            const [only] = templates;
            if (templates.length === 1 && only !== undefined) {
              return (
                <TemplateRow
                  key={goal}
                  testId={`generate-template-goal-${goal}`}
                  title={t(`canvas.template.goal.${goal}`)}
                  template={only}
                  available={templateServed(only, served)}
                  styleState={styleState}
                  onPick={onPick}
                />
              );
            }
            return (
              <DropdownMenuSub key={goal}>
                <DropdownMenuSubTrigger data-testid={`generate-template-goal-${goal}`} className='gap-2'>
                  <span className='min-w-0 flex-1 truncate'>{t(`canvas.template.goal.${goal}`)}</span>
                  <DropdownMenuTrailing>{templates.length}</DropdownMenuTrailing>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className='w-72'>
                  {templates.map((template) => (
                    <TemplateRow
                      key={template.id}
                      testId={`generate-template-${template.id}`}
                      title={t(`canvas.template.${template.id}.name`)}
                      template={template}
                      available={templateServed(template, served)}
                      styleState={styleState}
                      onPick={onPick}
                    />
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
