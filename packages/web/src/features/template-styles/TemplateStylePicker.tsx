// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The big list of film styles (inner#2142 design 9.4): a dialog over the one
 * that opened it, the categories as buttons on top, then the styles in three
 * columns, each with its thumbnail, name, category and subject text. A style
 * already in the caller's list is marked added and takes no click. Words come
 * in the interface language, loaded by the caller, which says whether they
 * are in.
 */

import * as React from 'react';
import { templateStyleKey, templateStyleSet } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { StyleCategoryButtons, stylesInCategory } from '@web/features/template-styles/StyleCategoryButtons';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';

const FILM = templateStyleSet('film-styles');

/** Whether the styles' words of the interface language are in. */
export type StyleWords = 'loading' | 'ready' | 'failed';

interface TemplateStylePickerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly words: StyleWords;
  /** The film styles already in the caller's list. */
  readonly added: ReadonlySet<string>;
  /** The film styles whose adding waits for an answer, and 'own' while writing one's own does. */
  readonly pending: ReadonlySet<string>;
  readonly onPick: (styleId: string) => void;
  /** Offers the user a style of their own; null hides the button. */
  readonly onWriteOwn: (() => void) | null;
}

/**
 * The picker.
 * @param props - What it shows and what a pick does.
 * @returns The dialog.
 */
export function TemplateStylePicker(props: TemplateStylePickerProps): React.JSX.Element {
  const { open, onOpenChange, words, added, pending, onPick, onWriteOwn } = props;
  const t = useTranslation();
  const [category, setCategory] = React.useState<string | null>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const pickCategory = React.useCallback((next: string | null): void => {
    setCategory(next);
    scroller.current?.scrollTo({ top: 0 });
  }, []);
  const shown = stylesInCategory(FILM, category);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='flex h-[min(720px,85vh)] w-[920px] max-w-[calc(100vw-2rem)] flex-col p-0' data-testid='template-style-picker'>
        <DialogHeader>
          <DialogTitle className='flex items-baseline gap-2'>
            {t('spaces.document.styles.picker.title')}
            <span className='text-xs font-normal text-muted-foreground'>{t('spaces.document.styles.picker.count', { count: FILM.styles.length })}</span>
          </DialogTitle>
        </DialogHeader>
        <StyleCategoryButtons
          set={FILM}
          value={category}
          onChange={pickCategory}
          testIdPrefix='picker-category'
          namesReady={words === 'ready'}
          className='flex-wrap px-4'
        />
        <ScrollArea className='min-h-0 flex-1' viewportRef={scroller}>
          <DialogBody className='grid grid-cols-3 gap-3'>
            {words === 'failed' ? (
              <p className='col-span-3 py-8 text-center text-sm text-muted-foreground'>{t('spaces.document.styles.failed')}</p>
            ) : (
              shown.map((style) =>
                words === 'loading' ? (
                  <Skeleton key={style.id} className='h-56 rounded-content-sm' />
                ) : (
                  <StyleCard
                    key={style.id}
                    styleId={style.id}
                    category={style.category ?? ''}
                    added={added.has(style.id)}
                    pending={pending.has(style.id)}
                    onPick={onPick}
                  />
                ),
              )
            )}
          </DialogBody>
        </ScrollArea>
        {onWriteOwn === null ? null : (
          <div className='flex items-center gap-2 border-t border-border px-4 py-3'>
            <Button variant='outline' size='sm' loading={pending.has('own')} onClick={onWriteOwn} data-testid='picker-custom'>
              {t('spaces.document.styles.picker.write')}
            </Button>
            <span className='text-xs text-muted-foreground'>{t('spaces.document.styles.picker.writeNote')}</span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * One film style in the list.
 * @param props - The style.
 * @param props.styleId - Its id.
 * @param props.category - Its category.
 * @param props.added - Whether it is already in the caller's list.
 * @param props.pending - Whether its adding waits for an answer.
 * @param props.onPick - Adds it.
 * @returns The card.
 */
function StyleCard({ styleId, category, added, pending, onPick }: { styleId: string; category: string; added: boolean; pending: boolean; onPick: (styleId: string) => void }): React.JSX.Element {
  const t = useTranslation();
  return (
    <Button
      variant={null}
      size={null}
      className={cn(
        'flex h-auto flex-col items-stretch gap-1 overflow-hidden whitespace-normal rounded-content-sm border border-border p-0 text-start',
        added ? 'cursor-not-allowed opacity-60' : 'hover-enabled:border-active-border',
      )}
      disabled={added}
      loading={pending}
      onClick={() => onPick(styleId)}
      data-testid={`picker-style-${styleId}`}
    >
      <img src={`/template-styles/film-styles/${styleId}.webp`} alt='' className='aspect-[4/3] w-full object-cover' draggable={false} />
      <span className='flex items-center gap-1 px-2 text-sm font-medium'>
        <span className='truncate'>{t(templateStyleKey('film-styles', styleId, 'name'))}</span>
        {added ? <span className='ms-auto shrink-0 text-xs text-muted-foreground'>{t('spaces.document.styles.picker.added')}</span> : null}
      </span>
      <span className='px-2 text-xs text-muted-foreground'>{category === '' ? null : t(`canvas.template.styleSet.film-styles.category.${category}`)}</span>
      {/* The space below sits outside the clamp: the clamp cuts at its padding edge, so padding of its own would show a fourth line. */}
      <span className='px-2 pb-2 text-xs text-muted-foreground'>
        <span className='line-clamp-3'>{t(templateStyleKey('film-styles', styleId, 'subject'))}</span>
      </span>
    </Button>
  );
}
