// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { POSE_BUILD, POSE_HEIGHT, POSE_MAX_FIGURES, t, type PoseFigure, type PoseScene } from '@breatic/shared';
import { ArrowUp, ChevronDown, ChevronUp, CopyPlus, FlipHorizontal2, Plus, Trash2, X, type LucideIcon } from 'lucide-react';
import * as React from 'react';

import { MirroredRedo2, MirroredUndo2 } from '@web/components/MirroredIcons';
import { Button } from '@web/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Input } from '@web/components/ui/input';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Slider } from '@web/components/ui/slider';
import { useTranslation } from '@web/i18n/use-translation';
import { whenBlurLeaves } from '@web/lib/blur-left';
import { CROP_RATIOS } from '@web/lib/crop-math';
import { suppressTooltipFocusOpen } from '@web/lib/overlay-focus';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';
import { useCanvasContext, useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { normalizeDimensionInput, sizeForRatio } from '@web/spaces/canvas/empty-image/empty-image-size';
import { labelWidth } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { useSliderGesture } from '@web/spaces/canvas/generate/use-slider-gesture';
import { Tip } from '@web/spaces/canvas/mini-tool/DrawingControls';
import { FigureThumb, roomFor } from '@web/spaces/canvas/pose/figure-art';
import { PoseStage } from '@web/spaces/canvas/pose/PoseStage';
import { addFigure, copyOf, drawnAlike, figureNumbers, isFull, removeFigure, replaceFigure, resizeScene, shiftFigure, type PoseEdit } from '@web/spaces/canvas/pose/pose-edit';
import { BODY, FACINGS, flipFigure, freshScene, isPreset, newFigure, posesOf, turnFigure, withAge, withHeight, withLook, withPreset, type Age, type PersonFigure, type Preset } from '@web/spaces/canvas/pose/pose-figure';
import { buildName, heightText } from '@web/spaces/canvas/pose/pose-words';
import type { PoseDraft } from '@web/stores/canvas-session';

const ANIMALS = ['dog', 'cat', 'horse'] as const;
const PORTRAITS = ANIMALS.map((kind) => ({ kind, f: newFigure(kind, 0.5, { w: 1000, h: 1000 }, []) }));
/** An unseen person, whose settings the panel keeps room for. */
const SOMEWHERE = freshScene();
const SOMEONE = SOMEWHERE.figures[0]!;
/**
 * Takes a change nobody can make.
 * @returns Nothing.
 */
const noop = (): void => undefined;
const GENDERS = ['female', 'male'] as const;
const AGES = ['child', 'teen', 'adult', 'elder'] as const satisfies readonly (keyof typeof BODY)[];

const CHIP = 'rounded-content-sm border border-border px-2 py-1 text-xs tabular-nums transition-colors ';
const CHIP_ON = 'bg-accent-strong text-accent-foreground';
const CHIP_OFF = 'text-muted-foreground hover-enabled:bg-accent hover-enabled:text-accent-foreground';
const EMPTY = 'flex items-center justify-center text-center text-xs text-muted-foreground';

/** The poses the 3D Space has as well, which go by one name in both. */
const SHARED_POSES = new Set<Preset>(['stand', 'sit', 'walk', 'lie', 'wave']);

/**
 * The message that names a pose.
 * @param preset - The pose.
 * @param kind - Who takes it.
 * @returns Its key.
 */
function poseKey(preset: Preset, kind: PoseFigure['kind']): string {
  if (preset === 'lie' && kind !== 'person') return 'canvas.pose.preset.lieAnimal';
  return SHARED_POSES.has(preset) ? `spaces.threeD.pose.${preset}` : `canvas.pose.preset.${preset}`;
}

/** Say how many figures one picture holds. */
export function warnFull(): void {
  toast.warning(t('canvas.pose.full', { max: POSE_MAX_FIGURES }));
}

/**
 * A small icon button with its name in a tip.
 * @param root0 - Component props.
 * @param root0.id - Its test id.
 * @param root0.tip - Its name.
 * @param root0.icon - Its icon.
 * @param root0.onClick - What it does.
 * @param root0.disabled - Whether there is nothing for it to do.
 * @param root0.held - Whether it is dimmed yet still answers a click with why.
 * @returns The button.
 */
function IconButton({ id, tip, icon: Icon, onClick, disabled = false, held = false }: {
  id: string; tip: string; icon: LucideIcon; onClick: () => void; disabled?: boolean; held?: boolean;
}): React.JSX.Element {
  return (
    <Tip tip={tip}>
      <Button type='button' variant='ghost' size={null} data-testid={id} aria-label={tip} disabled={disabled} aria-disabled={held || undefined}
        onFocusCapture={suppressTooltipFocusOpen} onClick={onClick} className={cn('size-6 shrink-0 p-0 text-muted-foreground', held && 'opacity-50')}>
        <Icon className='size-3.5' aria-hidden='true' />
      </Button>
    </Tip>
  );
}

/**
 * A named setting, with its value read out when a control does not show it.
 * @param root0 - Component props.
 * @param root0.label - The setting's name.
 * @param root0.value - The value read out.
 * @param root0.children - The control.
 * @returns The setting.
 */
function Setting({ label, value, children }: { label: string; value?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className='flex min-w-0 flex-col justify-between gap-1.5'>
      <div className='flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground'>
        <span className='font-medium'>{label}</span>
        {value === undefined ? null : <span className='tabular-nums'>{value}</span>}
      </div>
      {children}
    </div>
  );
}

/** The widest name a quarter of a row holds, and half a row beside the icons of the two that add someone, in Latin characters. */
const QUARTER_LABEL = 8;
const ADD_LABEL = 14;

/**
 * One of two or four values, all in view and equally wide: four take two rows where a name is long.
 * @param root0 - Component props.
 * @param root0.name - What its test ids start with.
 * @param root0.items - The values and their names.
 * @param root0.value - The value held.
 * @param root0.onPick - Called with another value.
 * @returns The buttons.
 */
function Pick<T extends string>({ name, items, value, onPick }: {
  name: string; items: readonly (readonly [value: T, label: string])[]; value: T; onPick: (value: T) => void;
}): React.JSX.Element {
  return (
    <div className={cn('grid flex-1 gap-1', items.length === 4 && items.every(([, label]) => labelWidth(label) <= QUARTER_LABEL) ? 'grid-cols-4' : 'grid-cols-2')}>
      {items.map(([item, label]) => (
        <Button key={item} type='button' variant={null} size={null} data-testid={`${name}-${item}`} aria-pressed={item === value}
          onClick={() => { if (item !== value) onPick(item); }} className={cn(CHIP, 'whitespace-nowrap px-1', item === value ? CHIP_ON : CHIP_OFF)}>
          {label}
        </Button>
      ))}
    </div>
  );
}

/**
 * One side of the picture, typed; it is taken when the box is left.
 * @param root0 - Component props.
 * @param root0.id - Its test id.
 * @param root0.label - Width or height.
 * @param root0.value - The side held.
 * @param root0.onChange - Called with another side.
 * @returns The box.
 */
function SideInput({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (side: number) => void }): React.JSX.Element {
  const { spaceId } = useCanvasContext();
  const [typed, setTyped] = React.useState<string | null>(null);
  return (
    <label className='flex items-center gap-1'>
      {label}
      <Input autoComplete='off' type='text' inputMode='numeric' data-testid={id} value={typed ?? String(value)}
        onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, ''))}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={() => whenBlurLeaves(spaceId, () => {
          if (typed === null) return;
          setTyped(null);
          const side = Number(normalizeDimensionInput(typed));
          if (side !== value) onChange(side);
        })}
        className='h-auto w-16 rounded-content-sm px-2 text-sm tabular-nums text-popover-foreground' />
    </label>
  );
}

/** What the settings of one figure are read from, and where a change goes. */
interface FigureSettingsProps {
  /** What the test ids start with. */
  id: string;
  /** The figure as it shows, a slider under way included. */
  selected: PoseFigure;
  /** The figure as it was before a slider moved it. */
  base: PoseFigure;
  /** The kept picture. */
  kept: PoseScene;
  /** Keep a changed picture, as one step. */
  onCommit: (scene: PoseScene) => void;
  /** Keep a changed figure, as one step, unless it looks the same. */
  onKeep: (f: PoseFigure) => void;
  /** Show a changed figure without keeping it; null goes back to the kept one. */
  onPreview: (f: PoseFigure | null) => void;
}

/**
 * How one figure looks: its pose, which way it faces, and its body.
 * @param root0 - Component props.
 * @param root0.id - What the test ids start with.
 * @param root0.selected - The figure as it shows.
 * @param root0.base - The figure as it was before a slider moved it.
 * @param root0.kept - The kept picture.
 * @param root0.onCommit - Keep a changed picture, as one step.
 * @param root0.onKeep - Keep a changed figure, as one step, unless it looks the same.
 * @param root0.onPreview - Show a changed figure without keeping it.
 * @returns The settings.
 */
function FigureSettings({ id, selected, base, kept, onCommit, onKeep, onPreview }: FigureSettingsProps): React.JSX.Element {
  /**
   * The kept picture with the chosen figure changed.
   * @param next - The changed figure.
   * @returns The picture.
   */
  const withChosen = (next: PoseFigure): PoseScene => replaceFigure(kept, next);
  const thumbs = React.useMemo(() => posesOf(base.kind).map((preset) => ({ preset, f: withPreset(base, preset, kept) })), [base, kept]);
  // A person's poses tell apart by how high they reach. A rearing horse is so much taller that its other poses would be too small to read.
  const room = React.useMemo(() => (base.kind === 'person' ? roomFor(thumbs.map(({ f }) => f)) : undefined), [base, thumbs]);

  return (
    <>
      <Setting label={t('canvas.pose.pose')}>
        <div className='grid grid-cols-4 gap-1'>
          {thumbs.map(({ preset, f }) => {
            const on = selected.preset === preset && isPreset(selected);
            return (
              <Button key={preset} type='button' variant={null} size={null} data-testid={`${id}-preset-${preset}`} aria-pressed={on}
                onClick={() => { if (!on) onCommit(withChosen(f)); }}
                className={cn('flex min-w-0 flex-col items-center gap-0.5 whitespace-normal rounded-content-sm border py-1 text-center text-xs transition-colors',
                  on ? 'border-active-border bg-accent-strong text-accent-foreground' : 'border-border text-muted-foreground hover-enabled:bg-accent hover-enabled:text-accent-foreground')}>
                <FigureThumb f={f} width={50} height={36} room={room} />
                {t(poseKey(preset, selected.kind))}
              </Button>
            );
          })}
        </div>
      </Setting>
      <Setting label={t('canvas.pose.facing')}>
        <div className='flex items-center gap-1'>
          <Pick name={`${id}-facing`} value={selected.facing} items={FACINGS.map((f) => [f, t(`canvas.pose.facings.${f}`)] as const)}
            onPick={(facing) => onCommit(withChosen(turnFigure(base, facing, kept)))} />
          <IconButton id={`${id}-flip`} tip={t('canvas.pose.flip')} icon={FlipHorizontal2} onClick={() => onKeep(flipFigure(base, kept))} />
        </div>
      </Setting>
      {selected.kind === 'person' && base.kind === 'person' ? (
        <>
          <Setting label={t('canvas.pose.gender')}>
            <Pick name={`${id}-gender`} value={selected.gender} items={GENDERS.map((g) => [g, t(`canvas.pose.${g}`)] as const)}
              onPick={(gender) => onCommit(withChosen(withLook(base, { gender }, kept)))} />
          </Setting>
          <Setting label={t('canvas.pose.age')}>
            <Pick<Age> name={`${id}-age`} value={selected.age} items={AGES.map((a) => [a, t(`canvas.pose.ages.${a}`)] as const)}
              onPick={(age) => onCommit(withChosen(withAge(base, age, kept)))} />
          </Setting>
        </>
      ) : null}
      <div className='grid auto-cols-fr grid-flow-col gap-3'>
        {selected.kind === 'person' && base.kind === 'person' ? (
          <Setting label={t('canvas.pose.height')} value={heightText(selected.height)}>
            <Measure key={base.id} id={`${id}-height`} label={t('canvas.pose.height')} value={base.height} range={POSE_HEIGHT} step={1}
              changed={(height) => withHeight(base as PersonFigure, height, kept)} onPreview={onPreview} onCommit={onKeep} />
          </Setting>
        ) : null}
        <Setting label={t('canvas.pose.build')} value={t(`canvas.pose.builds.${buildName(selected.build)}`)}>
          <Measure key={base.id} id={`${id}-build`} label={t('canvas.pose.build')} value={base.build} range={POSE_BUILD} step={0.02}
            changed={(build) => withLook(base, { build }, kept)} onPreview={onPreview} onCommit={onKeep} />
        </Setting>
      </div>
    </>
  );
}

interface PosePanelProps {
  /** The figures being posed and their history. */
  pose: PoseDraft;
  /** Draw the picture and write it into the node; settles when Create may be pressed again. */
  onCreate: (scene: PoseScene) => Promise<void>;
  /** Close the panel without changing the node. */
  onExit: () => void;
}

/**
 * The pose panel (inner#1827 design 5.1): the picture on the left with its size below, and on the right who is in it
 * and how the chosen one looks. The figures live in the canvas session; a drag or a slider shows here first and
 * becomes one step when it is let go.
 * @param root0 - Component props.
 * @param root0.pose - The figures being posed and their history.
 * @param root0.onCreate - Draw the picture and write it into the node.
 * @param root0.onExit - Close the panel without changing the node.
 * @returns The panel.
 */
export const PosePanel = React.memo(function PosePanel({ pose, onCreate, onExit }: PosePanelProps): React.JSX.Element {
  const t = useTranslation();
  const commit = useCanvasSession((s) => s.editPose);
  const select = useCanvasSession((s) => s.selectPoseFigure);
  const stepPose = useCanvasSession((s) => s.stepPose);
  // The figure under a drag or a slider, shown over the kept picture until it is let go.
  const [live, setLive] = React.useState<PoseFigure | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [animalsOpen, setAnimalsOpen] = React.useState(false);
  useFollowCanvasViewport(animalsOpen);

  const kept = pose.scene;
  const scene = React.useMemo(() => (live === null ? kept : replaceFigure(kept, live)), [kept, live]);
  const selected = scene.figures.find((f) => f.id === pose.selectedId) ?? null;
  const full = isFull(kept);
  const numbers = figureNumbers(scene.figures);
  const ratio = CROP_RATIOS.find((r) => Math.abs(scene.w / scene.h - r.value) < 0.002)?.key;

  const keep = React.useCallback((f: PoseFigure): void => {
    setLive(null);
    // A key pressed during the drag may have deleted it, and one let go where it began changed nothing.
    const was = kept.figures.find((g) => g.id === f.id);
    if (was !== undefined && !drawnAlike(was, f, kept)) commit(replaceFigure(kept, f));
  }, [commit, kept]);
  /**
   * Take a change that may not fit.
   * @param edit - The change, or null when the picture is full.
   */
  const take = (edit: PoseEdit | null): void => {
    if (edit === null) warnFull();
    else commit(edit.scene, edit.selectedId);
  };
  /** The chosen figure as it was before a slider moved it. */
  const base = kept.figures.find((f) => f.id === pose.selectedId) ?? null;
  const adds = [t('canvas.pose.addPerson'), t('canvas.pose.addAnimal')];

  /** Draw the picture and hand it over, once at a time. */
  const create = async (): Promise<void> => {
    setCreating(true);
    await onCreate(kept);
    setCreating(false);
  };

  return (
    <div data-testid='pose-panel' className='nowheel nodrag flex flex-col gap-3 rounded-overlay border border-border bg-popover p-3 text-popover-foreground shadow-md'>
      <div className='flex items-center justify-between'>
        <span className='text-sm font-medium'>{t('canvas.pose.title')}</span>
        <div className='flex items-center gap-1'>
          <IconButton id='pose-undo' tip={t('canvas.miniTool.draw.undo')} icon={MirroredUndo2} disabled={pose.steps.length === 0} onClick={() => stepPose('undo')} />
          <IconButton id='pose-redo' tip={t('canvas.miniTool.draw.redo')} icon={MirroredRedo2} disabled={pose.undone.length === 0} onClick={() => stepPose('redo')} />
          <IconButton id='pose-exit' tip={t('canvas.emptyImage.exit')} icon={X} onClick={onExit} />
        </div>
      </div>
      <div className='flex gap-3'>
        <div className='flex flex-col gap-3'>
          <PoseStage scene={scene} selected={selected} onSelect={select} onPreview={setLive} onCommit={keep} />
          <div className='flex flex-wrap gap-1'>
            {CROP_RATIOS.map((r) => (
              <Button key={r.key} type='button' variant={null} size={null} data-testid={`pose-ratio-${r.key}`} aria-pressed={ratio === r.key}
                onClick={() => {
                  if (ratio === r.key) return;
                  const { width: w, height: h } = sizeForRatio(r.value);
                  commit(resizeScene(kept, { w, h }));
                }}
                className={cn(CHIP, ratio === r.key ? CHIP_ON : CHIP_OFF)}>
                {r.key}
              </Button>
            ))}
          </div>
          <div className='flex items-center gap-2 text-xs text-muted-foreground'>
            <SideInput id='pose-width' label={t('canvas.emptyImage.width')} value={scene.w} onChange={(w) => commit(resizeScene(kept, { w }))} />
            <span aria-hidden='true'>×</span>
            <SideInput id='pose-height-side' label={t('canvas.emptyImage.height')} value={scene.h} onChange={(h) => commit(resizeScene(kept, { h }))} />
          </div>
        </div>
        <div className='flex w-[304px] flex-col gap-3'>
          <div className={cn('grid gap-1', adds.every((label) => labelWidth(label) <= ADD_LABEL) ? 'grid-cols-2' : 'grid-cols-1')}>
            <Button type='button' variant={null} size={null} data-testid='pose-add-person' aria-disabled={full || undefined} onClick={() => take(addFigure(kept, 'person'))}
              className={cn(CHIP, CHIP_OFF, 'flex items-center justify-center gap-1 whitespace-nowrap', full && 'opacity-50')}>
              <Plus className='size-3.5' aria-hidden='true' />
              {adds[0]}
            </Button>
            <DropdownMenu open={animalsOpen} onOpenChange={(next) => { if (next && full) warnFull(); else setAnimalsOpen(next); }}>
              <DropdownMenuTrigger asChild>
                <Button type='button' variant={null} size={null} data-testid='pose-add-animal' aria-disabled={full || undefined}
                  className={cn(CHIP, CHIP_OFF, 'flex items-center justify-center gap-1 whitespace-nowrap', full && 'opacity-50')}>
                  <Plus className='size-3.5' aria-hidden='true' />
                  {adds[1]}
                  <ChevronDown className='size-3' aria-hidden='true' />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' avoidCollisions={false}>
                {PORTRAITS.map(({ kind, f }) => (
                  <DropdownMenuItem key={kind} data-testid={`pose-add-${kind}`} onSelect={() => take(addFigure(kept, kind))} className='[&_svg]:h-[22px] [&_svg]:w-7'>
                    <FigureThumb f={f} width={28} height={22} />
                    {t(`canvas.pose.kinds.${kind}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className='h-[95px] overflow-hidden rounded-content-sm border border-border'>
            {scene.figures.length === 0 ? <div className={cn(EMPTY, 'h-full')}>{t('canvas.pose.empty')}</div> : (
              <ScrollArea className='h-full'>
                {scene.figures.map((f, i) => (
                  <div key={f.id} className={cn('flex h-[31px] items-center pe-1.5', f.id === pose.selectedId ? 'bg-accent-strong' : 'hover:bg-accent')}>
                    <Button type='button' variant={null} size={null} data-testid={`pose-row-${f.id}`} aria-pressed={f.id === pose.selectedId} onClick={() => select(f.id)}
                      className='flex h-full min-w-0 flex-1 items-center gap-1.5 ps-1.5 text-start text-xs'>
                      <FigureThumb f={f} width={22} height={24} />
                      <span dir='auto' className='min-w-0 flex-1 truncate'>{`${t(`canvas.pose.kinds.${f.kind}`)} ${numbers.get(f.id)}`}</span>
                    </Button>
                    <IconButton id={`pose-forward-${f.id}`} tip={t('canvas.pose.forward')} icon={ChevronUp} disabled={i === scene.figures.length - 1} onClick={() => commit(shiftFigure(kept, f.id, 1))} />
                    <IconButton id={`pose-backward-${f.id}`} tip={t('canvas.pose.backward')} icon={ChevronDown} disabled={i === 0} onClick={() => commit(shiftFigure(kept, f.id, -1))} />
                    <IconButton id={`pose-duplicate-${f.id}`} tip={t('spaces.threeD.duplicate')} icon={CopyPlus} held={full} onClick={() => take(copyOf(kept, f.id))} />
                    <IconButton id={`pose-delete-${f.id}`} tip={t('spaces.threeD.delete')} icon={Trash2} onClick={() => take(removeFigure(kept, f.id, pose.selectedId))} />
                  </div>
                )).reverse()}
              </ScrollArea>
            )}
          </div>
          {/* A person has the most to set: the room for that is kept whoever is chosen, so the panel stays as tall. */}
          <div className='grid flex-1 *:[grid-area:1/1]'>
            <div inert className='invisible flex flex-col gap-3'>
              <FigureSettings id='pose-room' selected={SOMEONE} base={SOMEONE} kept={SOMEWHERE} onCommit={noop} onKeep={noop} onPreview={noop} />
            </div>
            {selected === null || base === null ? <div className={EMPTY}>{kept.figures.length === 0 ? null : t('canvas.pose.choose')}</div> : (
              <div className='flex flex-col gap-3'>
                <FigureSettings id='pose' selected={selected} base={base} kept={kept} onCommit={commit} onKeep={keep} onPreview={setLive} />
              </div>
            )}
          </div>
          <div className='mt-auto flex justify-end'>
            <Tip tip={t('canvas.emptyImage.execute')}>
              <Button type='button' variant={null} size={null} data-testid='pose-create' aria-label={t('canvas.emptyImage.execute')} loading={creating} disabled={kept.figures.length === 0}
                onFocusCapture={suppressTooltipFocusOpen} onClick={() => void create()} icon={<ArrowUp className='size-4' aria-hidden='true' />}
                className='flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover-enabled:bg-primary-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50' />
            </Tip>
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * A slider that shows its change as it moves and keeps it when it is let go.
 * @param root0 - Component props.
 * @param root0.id - Its test id.
 * @param root0.label - Its name.
 * @param root0.value - The value kept.
 * @param root0.range - The least and the most.
 * @param root0.range.min - The least.
 * @param root0.range.max - The most.
 * @param root0.step - How far one step goes.
 * @param root0.changed - The figure for a value.
 * @param root0.onPreview - Show a changed figure without keeping it; null goes back to the kept one.
 * @param root0.onCommit - Keep a changed figure, as one step.
 * @returns The slider.
 */
function Measure({ id, label, value, range, step, changed, onPreview, onCommit }: {
  id: string; label: string; value: number; range: { min: number; max: number }; step: number;
  changed: (value: number) => PoseFigure; onPreview: (f: PoseFigure | null) => void; onCommit: (f: PoseFigure) => void;
}): React.JSX.Element {
  const { shown = value, handlers } = useSliderGesture({
    value,
    onDraft: (v) => onPreview(changed(v)),
    onDraftEnd: () => onPreview(null),
    onCommit: (v) => onCommit(changed(v)),
  });
  // Nothing it shows outlives it: its figure may be deleted or let go of while a key or the mouse still holds it.
  React.useEffect(() => () => onPreview(null), [onPreview]);
  return <Slider data-testid={id} aria-label={label} value={[shown]} min={range.min} max={range.max} step={step} {...handlers} />;
}
