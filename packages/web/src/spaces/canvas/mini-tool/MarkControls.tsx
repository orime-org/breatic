// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  ArrowUpRight,
  Circle,
  Minus,
  MousePointer2,
  Pencil,
  Square,
  Trash2,
  Type,
  type LucideIcon,
} from 'lucide-react';
import * as React from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { MirroredRedo2, MirroredUndo2 } from '@web/components/MirroredIcons';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { Slider } from '@web/components/ui/slider';
import { useSliderGesture } from '@web/spaces/canvas/generate/use-slider-gesture';
import { ICON_BUTTON, SWATCH, SWATCH_DOT, Tip } from '@web/spaces/canvas/mini-tool/DrawingControls';
import { BRUSH_SIZE, INK } from '@web/stores/drawing-draft';
import { MARK_TOOLS, markCanClear, markCanRedo, markCanUndo, type MarkStoreState, type MarkTool } from '@web/stores/mark-draft';

const TOOL_ICONS: Readonly<Record<MarkTool, LucideIcon>> = {
  select: MousePointer2,
  arrow: ArrowUpRight,
  rect: Square,
  ellipse: Circle,
  line: Minus,
  pen: Pencil,
  text: Type,
};

/**
 * The tools, undo, redo, clear, size and colour of a drawing (inner#1303
 * §6.2, drawn on media node annotations since inner#2222), laid out as a
 * drawing tool's are, in one row so the picture beside them keeps its size
 * when they appear. A text being edited is left before a tool, undo, redo
 * or clear acts, so what was typed is written back first.
 * @param root0 - Props.
 * @param root0.store - The drawing's store.
 * @returns The controls.
 */
export function MarkControls({ store }: { store: StoreApi<MarkStoreState> }): React.JSX.Element {
  const t = useTranslation();
  const mark = useStore(store, (s) => s.mark);
  const onSize = React.useCallback((size: number): void => store.getState().setMarkSize(size), [store]);
  // The size reaches the drawing once a gesture ends, as a panel slider's value does (`ParamSliderRow.tsx`).
  const size = useSliderGesture({ value: mark.size, onCommit: onSize });
  const sizeLabel = t('canvas.miniTool.draw.size');
  /**
   * Run an action once any text being edited has been left.
   * @param act - The action.
   * @returns The click handler.
   */
  const leavingEdit =
    (act: () => void) =>
      (): void => {
        const state = store.getState();
        if (state.mark.editingText !== null) state.channel?.exitEditing();
        act();
      };
  return (
    <div className='flex flex-wrap items-center gap-1'>
      <div className='flex items-center gap-1'>
        {MARK_TOOLS.map((id) => {
          const Icon = TOOL_ICONS[id];
          return (
            <Tip key={id} tip={t(`canvas.miniTool.mark.${id}`)}>
              <Button
                type='button'
                variant='ghost'
                size={null}
                data-testid={`mini-tool-mark-${id}`}
                aria-label={t(`canvas.miniTool.mark.${id}`)}
                aria-pressed={mark.tool === id}
                onFocusCapture={suppressTooltipFocusOpen}
                onClick={leavingEdit(() => store.getState().setMarkTool(id))}
                className={ICON_BUTTON}
              >
                <Icon className='h-4 w-4' aria-hidden='true' />
              </Button>
            </Tip>
          );
        })}
        <span aria-hidden='true' className='mx-1 h-4 w-px bg-border' />
        {(
          [
            { id: 'undo', Icon: MirroredUndo2, can: markCanUndo(mark), act: () => store.getState().undoMark() },
            { id: 'redo', Icon: MirroredRedo2, can: markCanRedo(mark), act: () => store.getState().redoMark() },
            { id: 'clear', Icon: Trash2, can: markCanClear(mark), act: () => store.getState().clearMark() },
          ] as const
        ).map(({ id, Icon, can, act }) => (
          <Tip key={id} tip={t(`canvas.miniTool.draw.${id}`)}>
            <Button
              type='button'
              variant='ghost'
              size={null}
              data-testid={`mini-tool-mark-${id}`}
              aria-label={t(`canvas.miniTool.draw.${id}`)}
              disabled={!can}
              onFocusCapture={suppressTooltipFocusOpen}
              onClick={leavingEdit(act)}
              className={ICON_BUTTON}
            >
              <Icon className='h-4 w-4' aria-hidden='true' />
            </Button>
          </Tip>
        ))}
      </div>
      <span aria-hidden='true' className='mx-1 h-4 w-px bg-border' />
      <div data-testid='mini-tool-mark-size' className='flex items-center gap-2'>
        <span className='text-xs font-medium text-muted-foreground'>{sizeLabel}</span>
        <Slider
          className='w-24 text-foreground'
          data-testid='mini-tool-mark-size-slider'
          aria-label={sizeLabel}
          min={BRUSH_SIZE.min}
          max={BRUSH_SIZE.max}
          step={BRUSH_SIZE.step}
          value={[size.shown ?? mark.size]}
          {...size.handlers}
        />
        <span data-testid='mini-tool-mark-size-value' className='w-4 text-xs tabular-nums text-muted-foreground'>{size.shown ?? mark.size}</span>
      </div>
      <span aria-hidden='true' className='mx-1 h-4 w-px bg-border' />
      <div className='flex items-center gap-2'>
        <span data-testid='mini-tool-mark-color-label' className='text-xs font-medium text-muted-foreground'>
          {t('canvas.miniTool.draw.color')}
        </span>
        <div className='flex items-center gap-1.5'>
          {INK.map((ink) => (
            <Button
              key={ink}
              type='button'
              variant={null}
              size={null}
              data-testid={`mini-tool-mark-ink-${ink}`}
              aria-label={ink}
              aria-pressed={mark.color === ink}
              onClick={() => store.getState().setMarkColor(ink)}
              className={SWATCH}
            >
              <span className={SWATCH_DOT} style={{ background: ink }} />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
