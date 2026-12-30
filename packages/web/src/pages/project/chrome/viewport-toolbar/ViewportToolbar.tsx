// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  Grid3x3,
  Minus,
  PictureInPicture2 as MinimapIcon,
  Plus,
  Redo2,
  Scan,
  Undo2,
  Workflow,
} from 'lucide-react';
import { getLocale } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Input } from '@web/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@web/components/ui/popover';
import { CANVAS_MAX_ZOOM, CANVAS_MIN_ZOOM } from '@web/lib/canvas-zoom';
import { cn } from '@web/lib/utils';
import { formatPercent } from '@web/lib/format-decimal';
import { parseDecimal } from '@web/lib/parse-decimal';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { useTranslation } from '@web/i18n/use-translation';

/**
 * The presets the user picks from, between the ends the canvas allows. The
 * box clamps what they type to those same ends, so a number it accepts is one
 * the canvas will hold.
 */
const ZOOM_PRESETS = [
  CANVAS_MIN_ZOOM,
  0.25,
  0.5,
  1,
  1.5,
  2,
  4,
  CANVAS_MAX_ZOOM,
] as const;

interface ViewportToolbarProps {
  zoom: number;
  minimapVisible: boolean;
  snapToGrid: boolean;
  /**
   * Canvas history availability, mirrored from the per-space Yjs
   * `UndoManager` (ProjectPage reads the canvas store; the canvas owns
   * the manager). Both default to `false` so the toolbar renders the
   * undo / redo buttons disabled when no caller wires history. The props
   * surface is intentionally minimal so the toolbar stays presentation-only.
   */
  canUndo?: boolean;
  canRedo?: boolean;
  /** Whether the canvas has anything to arrange; the button is disabled until it does. */
  canTidyUp?: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Apply an arbitrary zoom (popover preset / custom input). */
  onZoomChange: (zoom: number) => void;
  onFit: () => void;
  /** Arrange the whole canvas along its links (inner#1858). */
  onTidyUp: () => void;
  onToggleSnap: () => void;
  onToggleMinimap: () => void;
  /** Optional — wired when the history engine lands. */
  onUndo?: () => void;
  /** Optional — wired when the history engine lands. */
  onRedo?: () => void;
  /**
   * When `true` (a reference pick is running — batch-2 item 13), the toolbar
   * slides out through the BOTTOM edge but stays mounted (zoom / toggle state
   * survives) and goes `inert` (off-screen controls leave the tab order).
   */
  concealed?: boolean;
}

/**
 * Floating overlay sitting in the canvas viewport's bottom end corner.
 *
 * Nine buttons in four groups separated by 1px dividers:
 *   1. History:  ↶ undo  ↷ redo
 *   2. Zoom:     -  100%  +
 *   3. Fit:      ⤢ fit   tidy up
 *   4. View aux: ▦ snap-to-grid   ▤ minimap
 *
 * Notes:
 *   - History buttons are driven by the per-space Yjs undo manager
 *     (canUndo / canRedo mirrored through the canvas store); they fall
 *     back to disabled when a caller doesn't wire history (props
 *     default `canUndo` / `canRedo` to `false`, `onUndo` / `onRedo`
 *     optional).
 *   - 32px (`--btn-chrome`) hit areas; the bar frame + its buttons use the
 *     12px `rounded-md` radius (2026-06-18 — softer than the 6px chrome
 *     default the rest of the chrome uses). The container uses `py-1` (not
 *     `p-1`) so the end buttons' hover-fill insets stay even — `p-1` plus each
 *     Group's `px-1` would give 8px sides vs 4px top (2026-06-20, #1435: the
 *     "match LeftFloatingMenu" resize was reverted, only this inset fix kept).
 *   - `bg-popover` elevated surface + `shadow` so it floats above the
 *     dot-grid canvas.
 *   - No viewport-lock button (lock is space-level, surfaced in the
 *     SpaceDrawer hover actions and SpaceTab indicator).
 * @param root0 - Component props.
 * @param root0.zoom - Current canvas zoom level (1 = 100%).
 * @param root0.minimapVisible - Whether the minimap is currently shown (drives the minimap toggle's pressed state).
 * @param root0.snapToGrid - Whether snap-to-grid is enabled (drives the snap toggle's pressed state).
 * @param root0.canUndo - Whether an undo is available; when `false`, the undo button is disabled.
 * @param root0.canRedo - Whether a redo is available; when `false`, the redo button is disabled.
 * @param root0.canTidyUp - Whether Tidy up has anything to arrange; when `false`, its button is disabled.
 * @param root0.onZoomIn - Zooms the canvas in by one step.
 * @param root0.onZoomOut - Zooms the canvas out by one step.
 * @param root0.onZoomChange - Applies an arbitrary zoom (popover preset or custom input).
 * @param root0.onFit - Fits all nodes into the viewport.
 * @param root0.onTidyUp - Arranges the whole canvas along its links.
 * @param root0.onToggleSnap - Toggles snap-to-grid.
 * @param root0.onToggleMinimap - Toggles minimap visibility.
 * @param root0.onUndo - Undo handler, wired when the canvas history engine lands.
 * @param root0.onRedo - Redo handler, wired when the canvas history engine lands.
 * @param root0.concealed - When `true` (reference pick running), the toolbar slides off through the bottom edge and goes inert.
 * @returns The floating canvas viewport toolbar.
 */
export function ViewportToolbar({
  zoom,
  minimapVisible,
  snapToGrid,
  canUndo = false,
  canRedo = false,
  canTidyUp = false,
  onZoomIn,
  onZoomOut,
  onZoomChange,
  onFit,
  onTidyUp,
  onToggleSnap,
  onToggleMinimap,
  onUndo,
  onRedo,
  concealed = false,
}: ViewportToolbarProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div
      data-testid='viewport-toolbar'
      // Read by the canvas to keep what it brings into view clear of it.
      data-canvas-chrome=''
      role='toolbar'
      aria-label={t('viewportToolbar.aria')}
      // Concealment slides, never unmounts (state survives the pick).
      inert={concealed}
      className={cn(
        'absolute bottom-[var(--space-5)] inset-e-[var(--space-5)] z-10 flex rounded-md border border-border bg-popover py-1 shadow transition-transform',
        concealed && 'translate-y-24',
      )}
    >
      <Group>
        <VtButton
          aria-label={t('viewportToolbar.undo')}
          tooltip={t('viewportToolbar.undo')}
          onClick={onUndo}
          disabled={!canUndo}
        >
          <Undo2 className='h-3.5 w-3.5 rtl:-scale-x-100' />
        </VtButton>
        <VtButton
          aria-label={t('viewportToolbar.redo')}
          tooltip={t('viewportToolbar.redo')}
          onClick={onRedo}
          disabled={!canRedo}
        >
          <Redo2 className='h-3.5 w-3.5 rtl:-scale-x-100' />
        </VtButton>
      </Group>
      <Group>
        <VtButton
          aria-label={t('viewportToolbar.zoomOut')}
          tooltip={t('viewportToolbar.zoomOut')}
          onClick={onZoomOut}
        >
          <Minus className='h-3.5 w-3.5' />
        </VtButton>
        <ZoomMenu zoom={zoom} onZoomChange={onZoomChange} />
        <VtButton
          aria-label={t('viewportToolbar.zoomIn')}
          tooltip={t('viewportToolbar.zoomIn')}
          onClick={onZoomIn}
        >
          <Plus className='h-3.5 w-3.5' />
        </VtButton>
      </Group>
      <Group>
        <VtButton
          aria-label={t('viewportToolbar.fitAria')}
          tooltip={t('viewportToolbar.fit')}
          onClick={onFit}
        >
          {/* Scan = four corner brackets, semantically "frame everything"
              — read as "fit all nodes into the viewport" (ReactFlow
              fitView). The previous Maximize2 (four outward arrows)
              read as "expand / fullscreen" which conflicts with the
              actual action. */}
          <Scan className='h-3.5 w-3.5' />
        </VtButton>
        <VtButton
          aria-label={t('viewportToolbar.tidyUp')}
          tooltip={t('viewportToolbar.tidyUp')}
          onClick={onTidyUp}
          disabled={!canTidyUp}
        >
          <Workflow className='h-3.5 w-3.5' />
        </VtButton>
      </Group>
      <Group last>
        <VtButton
          aria-label={
            snapToGrid
              ? t('viewportToolbar.snap.off')
              : t('viewportToolbar.snap.on')
          }
          tooltip={t('viewportToolbar.snap.label')}
          onClick={onToggleSnap}
          aria-pressed={snapToGrid}
          active={snapToGrid}
        >
          <Grid3x3 className='h-3.5 w-3.5' />
        </VtButton>
        <VtButton
          aria-label={
            minimapVisible
              ? t('viewportToolbar.minimap.hide')
              : t('viewportToolbar.minimap.show')
          }
          tooltip={t('viewportToolbar.minimap.label')}
          onClick={onToggleMinimap}
          aria-pressed={minimapVisible}
          active={minimapVisible}
        >
          <MinimapIcon className='h-3.5 w-3.5' />
        </VtButton>
      </Group>
    </div>
  );
}

/**
 * Visual grouping of toolbar buttons with a trailing divider unless it is
 * the last group.
 * @param root0 - Component props.
 * @param root0.children - The toolbar buttons rendered inside the group.
 * @param root0.last - When `true`, the group omits its trailing divider.
 * @returns The button group wrapper.
 */
function Group({
  children,
  last,
}: {
  children: React.ReactNode;
  last?: boolean;
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-center gap-0.5 px-1',
        !last && 'border-e border-border',
      )}
    >
      {children}
    </div>
  );
}

interface VtButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tooltip: string;
  active?: boolean;
}

/**
 * Tooltip-wrapped icon button used for every viewport-toolbar control,
 * with active (pressed) and disabled visual states.
 * @param root0 - Component props (plus any native button attributes spread onto the element).
 * @param root0.tooltip - Tooltip text shown above the button.
 * @param root0.active - When `true`, renders the pressed/active visual state.
 * @param root0.disabled - When `true`, disables the button and renders the dimmed visual state.
 * @param root0.children - Icon content rendered inside the button.
 * @returns The toolbar icon button with its tooltip.
 */
function VtButton({
  tooltip,
  active,
  disabled,
  children,
  ...rest
}: VtButtonProps): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={null}
          size={null}
          type='button'
          {...rest}
          disabled={disabled}
          className={cn(
            'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-base transition-colors',
            disabled
              ? 'cursor-not-allowed bg-transparent text-foreground-disabled'
              : active
                ? 'bg-foreground text-background'
                : 'bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side='top'>{tooltip}</TooltipContent>{/* direction:allow -- always a name from the catalogs */}
    </Tooltip>
  );
}

interface ZoomMenuProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
}

/**
 * Zoom readout + popover with preset shortcuts and a custom input.
 *
 * Click the readout → popover opens with eight preset rows
 * (10/25/50/100/150/200/400/800%) and a custom-value input. Picking a
 * preset or pressing Enter on the input applies the zoom and closes the
 * popover; the value is clamped to [10%, 800%]. Input accepts
 * `"150"` or `"150%"`.
 *
 * Every preset (including 100%) goes through the same `apply` path —
 * there is no "reset" specialcase. "Going back to 100%" is just
 * applying the 100% preset; treating it differently was the source of
 * a missing-close bug in the first cut.
 *
 * Zoom is driven by the canvas: the canvas mirrors ReactFlow's live zoom
 * into the canvas store (read here as `zoom`), and `onZoomChange` posts a
 * zoom command back through the store mailbox that the canvas applies to
 * ReactFlow (`zoomTo`).
 * @param root0 - Component props.
 * @param root0.zoom - Current zoom level shown in the readout and used to mark the active preset.
 * @param root0.onZoomChange - Applies the chosen zoom (clamped to the toolbar's min/max).
 * @returns The zoom readout trigger and its preset/custom-input popover.
 */
function ZoomMenu({ zoom, onZoomChange }: ZoomMenuProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState('');

  // Seed the draft with the number the readout shows each time the popover opens.
  // No focus race here — the `<input autoFocus>` handles focus, and
  // we deliberately do not auto-select() so a `user.type()` test can
  // append characters without fighting an asynchronous selection.
  React.useEffect(() => {
    if (open) setDraft(formatPercent(zoom).replace(/\D/g, ''));
  }, [open, zoom]);

  /**
   * Clamps the given zoom to the toolbar's min/max, applies it, and closes
   * the popover.
   * @param next - The requested zoom level (1 = 100%).
   */
  const apply = (next: number): void => {
    const clamped = Math.min(Math.max(next, CANVAS_MIN_ZOOM), CANVAS_MAX_ZOOM);
    onZoomChange(clamped);
    setOpen(false);
  };

  /**
   * Parses the custom-input draft as a percentage and applies it, or just
   * closes the popover when the input is not a positive number.
   */
  const applyDraft = (): void => {
    const parsed = parseDecimal(draft.replace('%', ''), getLocale());
    if (parsed !== null && Number.isFinite(parsed) && parsed > 0) {
      apply(parsed / 100);
    } else {
      setOpen(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant={null}
              size={null}
              type='button'
              aria-label={t('viewportToolbar.zoomResetAria')}
              data-testid='zoom-readout-trigger'
              onFocusCapture={suppressTooltipFocusOpen}
              className='inline-flex h-8 w-12 shrink-0 items-center justify-center rounded-md bg-transparent text-2xs tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
            >
              <span data-testid='zoom-readout'>{formatPercent(zoom)}</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side='top'>
          {t('viewportToolbar.zoomReset')}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align='center'
        side='top'
        sideOffset={8}
        className='w-36 p-1'
        data-testid='zoom-menu'
      >
        <div className='flex flex-col gap-0.5'>
          {ZOOM_PRESETS.map((preset) => {
            const isCurrent = Math.abs(preset - zoom) < 0.001;
            const label = formatPercent(preset);
            return (
              <Button
                key={preset}
                variant={null}
                size={null}
                type='button'
                onClick={() => apply(preset)}
                data-testid={`zoom-preset-${Math.round(preset * 100)}`}
                className={cn(
                  'inline-flex h-7 items-center justify-start rounded-chrome px-2 text-xs transition-colors',
                  isCurrent
                    ? 'bg-secondary text-secondary-foreground'
                    : 'bg-transparent text-foreground hover:bg-accent',
                )}
              >
                {label}
              </Button>
            );
          })}
        </div>
        <div className='my-1 h-px bg-border' />
        <div dir='ltr' className={cn('flex items-center gap-1 px-1 py-1', formatPercent(1).startsWith('%') && 'flex-row-reverse')}>
          <Input
            autoComplete='off'
            // eslint-disable-next-line jsx-a11y/no-autofocus -- popover custom-zoom input; users open the popover expecting to type a value immediately
            autoFocus
            type='text'
            inputMode='numeric'
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyDraft();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
              }
            }}
            aria-label={t('viewportToolbar.zoomCustomAria')}
            placeholder='100'
            data-testid='zoom-custom-input'
            className='h-7 px-2 text-xs tabular-nums text-foreground md:text-xs'
          />
          <span className='text-xs text-muted-foreground'>%</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
