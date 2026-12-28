// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { FlipHorizontal2, FlipVertical2, Film, ImageIcon, Music, RotateCcw, RotateCw } from 'lucide-react';
import * as React from 'react';

import {
  ADJUST_RANGES,
  defaultAdjustValue,
  isAdjustValueNeutral,
  denoiseReductionDb,
  getLocale,
  parseAdjustValue,
  type AdjustValue,
  type DynamicsValue,
  type EqValue,
  type ModelEntry,
} from '@breatic/shared';
import {
  gridShapeOf,
  isModelTool,
  localParamLabelKey,
  outputsOf,
  noteKeyOf,
  paramsOf,
  pickedCellsOf,
  placeholderKeyOf,
  promptOf,
  UPRIGHT,
  variantKeyOf,
  type LocalToolSpec,
  type PlannedToolSpec,
  type MiniToolMedium,
  type MiniToolParam,
  type MiniToolSlotValue,
  type MiniToolSpec,
  type NumberParam,
  miniToolOptionKey,
  nodeNamePrefix,
} from '@breatic/shared/mini-tools';

import { formatDecimal, formatPercent } from '@web/lib/format-decimal';
import { secondsText } from '@web/lib/seconds-text';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { Button } from '@web/components/ui/button';
import { Input } from '@web/components/ui/input';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Slider } from '@web/components/ui/slider';
import { Textarea } from '@web/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { corsUrl } from '@web/lib/cors-url';
import { cn } from '@web/lib/utils';
import { CanvasPanel } from '@web/spaces/canvas/_shared/CanvasPanel';
import { PanelRunFooter } from '@web/spaces/canvas/_shared/PanelRunFooter';
import { useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { SlotTool, type SlotPick } from '@web/spaces/canvas/generate/generate-tools';
import { controlParams, paramLabelKey, type ModelControl } from '@web/spaces/canvas/generate/model-controls';
import { ModelParamControls } from '@web/spaces/canvas/generate/ModelParamControls';
import { PARAM_OPTION_CLASS, ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { ParamSliderRow } from '@web/spaces/canvas/generate/ParamSliderRow';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { AudioDynamicsControl } from '@web/spaces/canvas/mini-tool/AudioDynamicsControl';
import { AudioBandWaveform } from '@web/spaces/canvas/mini-tool/AudioBandWaveform';
import { AudioEqControl } from '@web/spaces/canvas/mini-tool/AudioEqControl';
import { DrawingControls } from '@web/spaces/canvas/mini-tool/DrawingControls';
import { signedReading } from '@web/spaces/canvas/mini-tool/signed-reading';
import { EXPAND_RATIOS, expandLayout, type ExpandRatio } from '@web/spaces/canvas/mini-tool/expand-frame';
import { PresentedFilmStrip } from '@web/spaces/canvas/mini-tool/FilmStrip';
import { ExpandSizeRow } from '@web/spaces/canvas/mini-tool/ExpandSizeRow';
import { PlaybackStrip, type VideoPlaybackLiveClock } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';
import { MINI_TOOL_ICONS } from '@web/spaces/canvas/mini-tool/tool-icons';
import { isJoinTool, joinClipsOf, joinCrossfadeCap, joinShortestClip, joinTotalSeconds } from '@web/spaces/canvas/mini-tool/join';
import { JoinClipRow } from '@web/spaces/canvas/mini-tool/JoinClipRow';
import {
  BLOCKING_REFUSALS,
  aspectRatioOf,
  rectForAspect,
  setRectSide,
  hiddenParams,
  slotOptional,
  pointParamKeys,
  type CropRect,
  type MiniToolRefusal,
  type MiniToolSourceInfo,
  type SizeTierChoice,
} from '@web/spaces/canvas/mini-tool/mini-tool-view';

/** What a slot holds in the draft. */
type HeldSlot = MiniToolSlotValue | readonly MiniToolSlotValue[] | undefined;

export interface MiniToolPanelProps {
  spec: MiniToolSpec;
  /** Approved tool-specific content inside the standard panel and footer. */
  customBody?: React.ReactNode;
  /** Whether the approved controls need the wide panel. */
  customWide?: boolean;
  /** Whether the title starts with the tool's icon (demo 2026-10-23-1306 main.tsx, the video tool panels). */
  titleIcon?: boolean;
  /** A count beside the title, such as the outputs a run plans. */
  aside?: React.ReactNode;
  /** A model tool's controls, read from its pinned model. */
  modelControls: readonly ModelControl[] | undefined;
  /** The pinned model's catalog entry, for a model tool. */
  modelEntry: ModelEntry | undefined;
  /** The params the run would be sent. */
  params: Readonly<Record<string, unknown>>;
  /** Called with the changed params only. */
  onParams: (partial: Record<string, unknown>) => void;
  source: MiniToolSourceInfo;
  /** A model tool's params chosen as output sizes, as they fall on the source. */
  sizeTiers: readonly SizeTierChoice[];
  slots: Readonly<Record<string, HeldSlot>>;
  /** How many items each list slot holds at most. */
  slotCaps: Readonly<Record<string, number | undefined>>;
  /** The slot whose pick is running, if any. */
  pickingSlot: string | null;
  onPickSlot: (slotKey: string) => void;
  onClearSlot: (slotKey: string, url?: string) => void;
  /** Move a list item, by the node it was picked from, to a new place: a join's reorder. */
  onMoveSlotItem?: (slotKey: string, nodeId: string, toIndex: number) => void;
  /** Take a list item out by the node it was picked from: a join's remove. */
  onRemoveSlotItem?: (slotKey: string, nodeId: string) => void;
  prompt: string;
  onPrompt: (prompt: string) => void;
  /** The cost line beside Run. */
  creditText: string;
  /** On the payer's key, the full sentence its short name stands for (inner#1953). */
  creditDetail?: string;
  /** On the payer's key, the credits the run takes as well (inner#2048). */
  creditAlso?: string;
  refusal: MiniToolRefusal;
  /** Why Run cannot run now although its inputs are there; a press shows it (packages/web/AGENTS.md#disabled-controls). */
  runBlockedReason?: string;
  /** A line at the body's end saying why Run waits, such as a video's preparation and its Retry (inner#2261). */
  notice?: React.ReactNode;
  onRun: () => void;
  /** Told when Compare in an adjust's panel is pressed and let go. */
  onCompare?: (comparing: boolean) => void;
  onClose: () => void;
  /** An expand tool's ratio presets: the one in use, which fit under the model's cap, and the setter. */
  expand?: {
    ratio: ExpandRatio;
    fits: (ratio: ExpandRatio) => boolean;
    onRatio: (ratio: ExpandRatio) => void;
    /** The source's size in pixels; with it the result's size is read under the presets, from the frame as it is dragged. */
    source?: { width: number; height: number };
  };
  /** The source player's clock for a tool that picks a span: the time strip shows its playhead and seeks it. */
  timeline?: MiniToolTimeline;
}

/** The source player a span is picked against (inner#2263 design §5.2): its time, its seek and its frame step. */
export interface MiniToolTimeline {
  /** The presented time, null while no frame is shown. */
  presentedTime: number | null;
  /** Lets the head follow playback, which the panel does not re-render for. */
  liveClock?: VideoPlaybackLiveClock;
  /** Seeks the source player. */
  onSeek?: (time: number) => void;
  /** Seconds one range step moves: one grid frame for a video whose grid is known. */
  rangeStep?: number;
}

/**
 * An expand tool's ratio presets. A ratio whose frame would pass the model's
 * cap reads as unavailable and says why on hover; it stays a hoverable
 * control, since a natively disabled button takes no pointer and could not
 * say so.
 * @param props - Component props.
 * @param props.expand - The presets.
 * @returns The group.
 */
const ExpandRatioGroup = React.memo(function ExpandRatioGroup({
  expand,
}: {
  expand: NonNullable<MiniToolPanelProps['expand']>;
}): React.JSX.Element {
  const t = useTranslation();
  // The draft's own export, as the frame and the drawing controls read it.
  const exporting = useCanvasSession((s) => s.miniTool?.exporting ?? false);
  // The frame as it is dragged, read here so only this group follows the drag; laid out as the export lays it out.
  const frame = useCanvasSession((s) => s.miniTool?.expand?.frame);
  const result = frame === undefined || expand.source === undefined ? null : expandLayout(frame, expand.source);
  return (
    <div>
      <p className='mb-1.5 text-xs font-medium text-muted-foreground'>{t('canvas.miniTool.param.aspect.label')}</p>
      {/* Free and seven fixed ratios in two even rows of four, each portrait and landscape pair side by side. */}
      <div className='grid grid-cols-4 gap-1.5'>
        {EXPAND_RATIOS.map((ratio) => {
          const fits = expand.fits(ratio);
          const button = (
            <Button
              key={ratio}
              type='button'
              variant={null}
              size={null}
              data-testid={`mini-tool-expand-ratio-${ratio}`}
              aria-current={expand.ratio === ratio}
              aria-disabled={!fits || exporting}
              onClick={() => {
                if (fits && !exporting) expand.onRatio(ratio);
              }}
              className={`${PARAM_OPTION_CLASS} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
            >
              {ratio === 'free' ? t('common.freeRatio') : ratio}
            </Button>
          );
          return fits ? (
            button
          ) : (
            <Tooltip key={ratio}>
              <TooltipTrigger asChild>{button}</TooltipTrigger>
              <TooltipContent side='top'>{t('canvas.miniTool.panel.ratioTooLarge')}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      {result === null ? null : <div className='mt-2'><ExpandSizeRow width={result.width} height={result.height} /></div>}
    </div>
  );
});

/**
 * Stands in for a list callback the caller does not pass.
 * @returns Nothing.
 */
const IGNORE = (): void => undefined;

/** The icon an empty slot shows: what it wants. */
const SLOT_ICONS = { image: ImageIcon, audio: Music, video: Film } as const;

/** The adjust's channels in titled groups (light, color, detail, effects), in the order the panel lists them; each slider runs over its `ADJUST_RANGES` range. */
const ADJUST_GROUPS: readonly { id: 'light' | 'color' | 'detail' | 'effects'; fields: readonly (keyof AdjustValue)[] }[] = [
  { id: 'light', fields: ['exposure', 'highlights', 'shadows', 'contrast'] },
  { id: 'color', fields: ['saturation', 'vibrance', 'temperature', 'tint', 'hue'] },
  { id: 'detail', fields: ['sharpness', 'noiseReduction', 'clarity'] },
  { id: 'effects', fields: ['vignette', 'grain', 'fade'] },
];

/**
 * A slot's picks as a list.
 * @param held - What the slot holds.
 * @returns Zero or more picks.
 */
function picksOf(held: HeldSlot): readonly MiniToolSlotValue[] {
  if (held === undefined) return [];
  return Array.isArray(held) ? (held as readonly MiniToolSlotValue[]) : [held as MiniToolSlotValue];
}

/**
 * What a slot button paints for one pick.
 * @param accepts - The slot's medium.
 * @param value - The pick.
 * @returns The pick as the slot button takes it.
 */
function slotPick(accepts: MiniToolMedium, value: MiniToolSlotValue): SlotPick {
  const thumbnail = accepts === 'image' ? value.url : value.cover;
  return { kind: accepts, url: value.url, ...(thumbnail !== undefined && { thumbnail }) };
}

/** One size tier: its name over the pixel size it comes to, in the option chrome. */
const SIZE_TIER_CLASS =
  'flex min-w-0 flex-col items-center gap-0.5 rounded-overlay border border-border px-2 py-1.5 text-xs text-foreground ' +
  'transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ' +
  'aria-[current=true]:border-active-border aria-[current=true]:bg-accent-strong aria-[current=true]:hover:bg-accent-strong ' +
  'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent';

/**
 * A megapixel param as output sizes: each tier names its size on the source.
 * @param props - Component props.
 * @param props.choice - The tiers on the source and the one in use.
 * @param props.label - The control's name.
 * @param props.onParams - Called with the picked tier's label.
 * @returns The group.
 */
const SizeTierGroup = React.memo(function SizeTierGroup({
  choice,
  label,
  onParams,
}: {
  choice: SizeTierChoice;
  label: string;
  onParams: (partial: Record<string, unknown>) => void;
}): React.JSX.Element {
  return (
    <div>
      <p className='mb-1.5 text-xs font-medium text-muted-foreground'>{label}</p>
      <div className='grid grid-cols-3 gap-1.5'>
        {choice.options.map((option) => (
          <Button
            key={option.label}
            type='button'
            variant={null}
            size={null}
            data-testid={`mini-tool-size-${choice.key}-${option.label}`}
            aria-current={option.label === choice.selected}
            disabled={!option.usable}
            onClick={() => onParams({ [choice.key]: option.label })}
            className={SIZE_TIER_CLASS}
          >
            <span>{option.label}</span>
            <bdi className={cn('text-2xs tabular-nums', option.label === choice.selected ? 'text-foreground' : 'text-muted-foreground')}>
              {/* The model settles the exact size on its own rounding. */}
              ≈{option.width}×{option.height}
            </bdi>
          </Button>
        ))}
      </div>
    </div>
  );
});

/**
 * A picked picture shown large in place of the controls it decides, with a
 * line saying so (inner#1304). It is removed from its slot's thumbnail; the
 * picture fills the column's height, whole.
 * @param root0 - Props.
 * @param root0.url - The picture.
 * @param root0.note - The line under it.
 * @param root0.title - The heading the column keeps in both states.
 * @param root0.source - Where the light now comes from, beside the heading.
 * @returns The preview.
 */
function ReferencePreview({
  url,
  note,
  title,
  source,
}: {
  url: string;
  note: string;
  title: string;
  source: string;
}): React.JSX.Element {
  return (
    <div className='flex flex-1 flex-col gap-1.5'>
      <div className='flex items-center justify-between gap-2 text-xs font-medium'>
        <span className='shrink-0 whitespace-nowrap text-muted-foreground'>{title}</span>
        <span dir='auto' className='truncate text-foreground'>{source}</span>
      </div>
      <div className='relative aspect-[4/3] flex-1 overflow-hidden rounded-chrome border border-border bg-muted'>
        <img
          data-testid='mini-tool-reference-preview'
          src={corsUrl(url)}
          alt=''
          className='absolute inset-0 h-full w-full object-contain'
        />
      </div>
      <p className='text-xs text-muted-foreground'>{note}</p>
    </div>
  );
}

/**
 * Seconds as `m:ss.s`.
 * @param seconds - The time.
 * @returns The text.
 */
function clock(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = (tenths % 600) / 10;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(1).padStart(4, '0')}`;
}

/**
 * Seconds as a join's lines read them: to the tenth, as the crossfade slider
 * reads its own value.
 * @param seconds - The time.
 * @returns The rounded number.
 */
function joinSeconds(seconds: number): number {
  return Math.round(seconds * 10) / 10;
}

/** A point's step on the source, in seconds, and how far it stays off either end. */
const POINT_STEP = 0.1;

/**
 * One time on an audio source, picked on its waveform: a line where it stands, the part after it dimmed, and where it
 * stands of the whole (inner#2370). Drawn once the source's length is known.
 * @param root0 - Component props.
 * @param root0.name - The param it writes.
 * @param root0.label - The control's name.
 * @param root0.value - The time it holds, in seconds.
 * @param root0.source - The source as the panel knows it.
 * @param root0.onParams - Writes the time picked.
 * @returns The band, or null while the length is unknown.
 */
function PointBand({
  name,
  label,
  value,
  source,
  onParams,
}: {
  name: string;
  label: string;
  value: unknown;
  source: MiniToolSourceInfo;
  onParams: (patch: Record<string, unknown>) => void;
}): React.JSX.Element | null {
  const duration = source.duration;
  if (duration === undefined || duration <= 0) return null;
  // The point falls inside the source, a step off either end, as a continuation from its very start or end is refused.
  const min = POINT_STEP;
  const max = Math.max(min, duration - POINT_STEP);
  const at = typeof value === 'number' ? value : min;
  // The line is the slider's thumb, so it stands where Radix puts the thumb;
  // a 1px thumb keeps Radix's in-bounds shift under half a pixel, and the
  // dimmed part starts at the same fraction of the slider's range.
  const left = `${((at - min) / (max - min || 1)) * 100}%`;
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='text-xs font-medium text-muted-foreground'>{label}</span>
      <DirectionRegion dir='ltr' data-testid='mini-tool-point-band' className='relative h-9 overflow-hidden rounded-chrome-sm bg-muted'>
        {source.url !== undefined ? <AudioBandWaveform url={source.url} duration={duration} sizeBytes={source.sizeBytes} /> : null}
        <div data-part='after' className='absolute inset-y-0 inset-e-0 bg-background/70' style={{ left }} />
        <Slider
          data-testid='mini-tool-point'
          aria-label={label}
          min={min}
          max={max}
          step={POINT_STEP}
          value={[at]}
          onValueChange={([next]) => {
            if (next !== undefined) onParams({ [name]: next });
          }}
          className='absolute inset-0 h-full py-0 text-foreground'
          trackClassName='opacity-0'
          thumbClassName='relative h-9 w-px rounded-none shadow-none hover:scale-100'
          thumbChildren={<span data-part='mark' className='absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current' />}
        />
      </DirectionRegion>
      <div data-testid='mini-tool-point-reading' className='text-xs tabular-nums text-muted-foreground'>
        <span className='text-foreground'>{clock(at)}</span> / {clock(duration)}
      </div>
    </div>
  );
}

/**
 * The parameter panel of one mini-tool (inner#888 §7.6): the tool's controls,
 * its slots and prompt, and a footer with the cost and Run.
 * @param props - Component props.
 * @returns The panel.
 */
export const MiniToolPanel = React.memo(function MiniToolPanel(props: MiniToolPanelProps): React.JSX.Element {
  const {
    spec,
    modelControls,
    modelEntry,
    params,
    onParams,
    sizeTiers,
    slots,
    slotCaps,
    pickingSlot,
    onPickSlot,
    onClearSlot,
    prompt,
    onPrompt,
    creditText,
    creditDetail,
    creditAlso,
    refusal,
    runBlockedReason,
    notice,
    onRun,
    onCompare,
    onClose,
  } = props;
  const t = useTranslation();
  const TitleIcon = MINI_TOOL_ICONS[spec.icon];
  const blocked = BLOCKING_REFUSALS.has(refusal);
  // Fields showing what cannot be stored (a span's Start or End) hold Run back, as the video tools do.
  const [invalidFields, setInvalidFields] = React.useState<ReadonlySet<string>>(new Set());
  const invalidChange = React.useCallback((key: string, invalid: boolean): void => {
    setInvalidFields((before) => { const next = new Set(before); if (invalid) next.add(key); else next.delete(key); return next.size === before.size && [...next].every((value) => before.has(value)) ? before : next; });
  }, []);
  // A prompt that may stay empty is an addition, drawn last across the panel;
  // one that holds Run back is the tool's main input, drawn before the params.
  // The picked way's prompt box, which a way without one does not draw (inner#2441).
  const box = promptOf(spec, params);
  const note = noteKeyOf(spec, params);
  const promptFirst = box?.defaultText === undefined || box.leads === true;
  const promptArea = box !== undefined ? (
    <Textarea
      data-testid='mini-tool-prompt'
      value={prompt}
      placeholder={t(placeholderKeyOf(box, params))}
      onChange={(event) => onPrompt(event.target.value)}
      rows={3}
      className='resize-none text-sm'
    />
  ) : null;
  const promptBox = box?.labelKey === undefined ? promptArea : (
    <label className='flex flex-col gap-1.5'>
      <span data-testid='mini-tool-prompt-label' className='text-xs font-medium text-muted-foreground'>{t(box.labelKey)}</span>
      {promptArea}
    </label>
  );
  const columns = spec.panel?.columns;
  const filledRule = spec.panel?.whenSlotFilled;
  const hidden = new Set(hiddenParams(spec, slots));
  const reference = filledRule === undefined ? undefined : picksOf(slots[filledRule.slot])[0];
  const referenceShown = filledRule !== undefined && reference !== undefined ? { key: filledRule.slot, url: reference.url } : undefined;
  const visibleControls = (modelControls ?? []).filter((control) => !controlParams(control).some((key) => hidden.has(key)));
  const leftKeys = new Set(columns?.left ?? []);
  const leftControls = visibleControls.filter((control) => controlParams(control).some((key) => leftKeys.has(key)));
  // The way is picked first; the settings of the way picked, output sizes included, follow it (inner#2441).
  const wayKey = variantKeyOf(spec);
  const wayControls = visibleControls.filter((control) => control.name === wayKey);
  const rightControls = visibleControls.filter((control) => !leftControls.includes(control) && !wayControls.includes(control));
  // The names this tool gives its params in place of the generation panel's (inner#2467).
  const paramLabelKeys = isModelTool(spec)
    ? Object.fromEntries(paramsOf(spec, params).flatMap((param) => (param.labelKey === undefined ? [] : [[param.key, param.labelKey]])))
    : undefined;
  /**
   * The model's controls, drawn on the source.
   * @param controls - Which of them.
   * @param className - In a column, `contents`: each control is spaced as one of the column's own groups.
   * @returns The block, or null when there are none.
   */
  const controlsOf = (controls: readonly ModelControl[], className?: string): React.ReactNode =>
    modelEntry !== undefined && controls.length > 0 ? (
      <ModelParamControls
        model={modelEntry}
        mode=''
        value={params}
        onChange={onParams}
        controls={controls}
        labelKeys={paramLabelKeys}
        evenOptions
        {...(className !== undefined && { className })}
        {...(props.source.url !== undefined && { subjectUrl: props.source.url })}
        {...(referenceShown !== undefined && { autoNote: t('canvas.miniTool.relight.fromReference') })}
      />
    ) : null;
  const sizeTierGroups = sizeTiers.map((choice) => (
    <SizeTierGroup
      key={choice.key}
      choice={choice}
      label={t(`canvas.generatePanel.param.${choice.key}`)}
      onParams={onParams}
    />
  ));
  const tiles = spec.slots.length > 0 ? (
    <div className='flex flex-wrap gap-1.5'>
      {spec.slots.map((slot) => {
        const picks = picksOf(slots[slot.key]);
        // A required slot says so only while it holds nothing; a filled
        // tile is as wide as its empty word, so the picture is not a strip.
        const required = !slotOptional(slot, modelEntry) && picks.length === 0;
        const label = t('canvas.miniTool.panel.slot', { kind: slot.accepts, required: required ? 'yes' : 'no' });
        const testId = `mini-tool-slot-${spec.id}-${slot.key}`;
        const cap = slotCaps[slot.key];
        const room = slot.many ? cap === undefined || picks.length < cap : picks.length === 0;
        return (
          <React.Fragment key={slot.key}>
            {/* A one-item slot is one button, filled or not, so focus
                      returns to it by its test id when a pick ends. */}
            {(slot.many ? picks : []).map((value) => (
              <SlotTool
                key={value.url}
                testId={`${testId}-${value.url}`}
                thumbnailTestId={`${testId}-thumb`}
                clearTestId={`${testId}-clear`}
                Icon={SLOT_ICONS[slot.accepts]}
                onPick={() => onPickSlot(slot.key)}
                active={pickingSlot === slot.key}
                pick={slotPick(slot.accepts, value)}
                onClear={() => onClearSlot(slot.key, slot.many ? value.url : undefined)}
                disabled={false}
                clearLabel={t('canvas.miniTool.panel.clearSlot')}
                label={label}
                tip={t(slot.bannerKey)}
              />
            ))}
            {room || !slot.many ? (
              <SlotTool
                testId={testId}
                thumbnailTestId={`${testId}-thumb`}
                clearTestId={`${testId}-clear`}
                Icon={SLOT_ICONS[slot.accepts]}
                onPick={() => onPickSlot(slot.key)}
                active={pickingSlot === slot.key}
                {...(!slot.many && picks[0] !== undefined && { pick: slotPick(slot.accepts, picks[0]) })}
                onClear={() => onClearSlot(slot.key)}
                disabled={false}
                clearLabel={t('canvas.miniTool.panel.clearSlot')}
                label={label}
                tip={t(slot.bannerKey)}
              />
            ) : null}
          </React.Fragment>
        );
      })}
    </div>
  ) : null;
  const titled = spec.slots.find((slot) => slot.titleKey !== undefined);
  // A join draws its list as a numbered row it reorders (inner#1825 §6.5).
  const joinSlot = isJoinTool(spec) ? spec.slots.find((slot) => slot.many) : undefined;
  const joinClips = joinSlot === undefined ? [] : joinClipsOf(slots);
  const slotTiles =
    joinSlot !== undefined ? (
      <JoinClipRow
        slot={joinSlot}
        clips={joinClips}
        cap={slotCaps[joinSlot.key]}
        picking={pickingSlot === joinSlot.key}
        onPick={onPickSlot}
        onMove={props.onMoveSlotItem ?? IGNORE}
        onRemove={props.onRemoveSlotItem ?? IGNORE}
      />
    ) : tiles === null ? null : filledRule === undefined ? (
      titled?.titleKey === undefined ? (
        tiles
      ) : (
        <div>
          <p className='mb-1.5 text-xs font-medium text-muted-foreground'>{t(titled.titleKey, { max: slotCaps[titled.key] ?? 0 })}</p>
          {tiles}
        </div>
      )
    ) : (
      <div>
        <div className='mb-1.5 flex items-center justify-between gap-2 text-xs font-medium'>
          <span className='text-muted-foreground'>{t('canvas.miniTool.relight.referenceTitle')}</span>
          <span className='truncate text-muted-foreground'>
            {t(referenceShown === undefined ? 'canvas.miniTool.relight.optional' : 'canvas.miniTool.relight.followsReference')}
          </span>
        </div>
        {tiles}
      </div>
    );
  // A model tool's slots, main prompt, sizes and controls: the whole panel, or
  // its second column; without columns every control is in it.
  const pointBands = pointParamKeys(spec).map((key) => (
    <PointBand key={key} name={key} label={t(paramLabelKey(key))} value={params[key]} source={props.source} onParams={onParams} />
  ));
  const modelBody = (
    <>
      {pointBands}
      {slotTiles}
      {promptFirst ? promptBox : null}
      {controlsOf(wayControls, columns ? 'contents' : undefined)}
      {sizeTierGroups}
      {controlsOf(rightControls, columns ? 'contents' : undefined)}
    </>
  );
  // A join says how long it comes out once every clip's length is known,
  // with the crossfade the run would be sent.
  const crossfadeParam = joinSlot === undefined || isModelTool(spec) ? undefined : spec.params.find((param): param is NumberParam => param.kind === 'number');
  const crossfade = crossfadeParam === undefined ? 0 : typeof params[crossfadeParam.key] === 'number' ? (params[crossfadeParam.key] as number) : crossfadeParam.default;
  const joinTotal = joinSlot === undefined ? undefined : joinTotalSeconds(slots, crossfade);
  // The adjust's sliders, whose Reset sits in the footer.
  const adjustParam = isModelTool(spec) ? undefined : spec.params.find((param) => param.kind === 'adjust');
  const untouched = adjustParam !== undefined && isAdjustValueNeutral(parseAdjustValue(params[adjustParam.key]));
  return (
    <CanvasPanel
      title={
        <span data-testid='mini-tool-panel-title' className={props.titleIcon === true ? 'flex items-center gap-2 text-sm font-semibold' : 'text-sm font-semibold'}>
          {props.titleIcon === true ? <TitleIcon className='size-4' aria-hidden='true' /> : null}
          {t(spec.labelKey)}
        </span>
      }
      aside={props.aside}
      closeLabel={t('canvas.miniTool.panel.close')}
      closeTestId='mini-tool-panel-close'
      onClose={onClose}
      // The camera sphere lays itself beside its sliders, which takes the wide panel too.
      wide={props.customWide === true || columns !== undefined || visibleControls.some((control) => control.kind === 'cameraAngle')}
      testId='mini-tool-panel'
    >
      <div data-testid={joinSlot === undefined ? undefined : 'join-panel'} className='flex flex-col gap-2.5 px-3 pb-2.5'>
        {props.customBody ?? <>
          {spec.drawing !== undefined ? <DrawingControls kind={spec.drawing.kind} /> : null}
          {props.expand !== undefined ? (
            <ExpandRatioGroup expand={props.expand} />
          ) : null}
          {isModelTool(spec) ? (
            columns ? (
              <div className='grid grid-cols-2 gap-5'>
                <div data-testid='mini-tool-column-left' className='flex flex-col gap-2.5'>
                  {referenceShown !== undefined ? (
                    <ReferencePreview
                      url={referenceShown.url}
                      note={t('canvas.miniTool.relight.referenceNote')}
                      title={t('canvas.miniTool.relight.lightTitle')}
                      source={t('canvas.miniTool.relight.sourceFromReference')}
                    />
                  ) : (
                    controlsOf(leftControls)
                  )}
                </div>
                <div data-testid='mini-tool-column-right' className='flex flex-col justify-between gap-2.5'>
                  {modelBody}
                </div>
              </div>
            ) : (
              modelBody
            )
          ) : (
            <>
              {slotTiles}
              {spec.params.map((param) => (
                <LocalParamControl
                  key={param.key}
                  param={param}
                  spec={spec}
                  params={params}
                  onParams={onParams}
                  source={props.source}
                  slots={slots}
                  timeline={props.timeline}
                  onInvalidChange={invalidChange}
                />
              ))}
              {invalidFields.size === 0 ? null : <p data-testid='mini-tool-invalid' className='text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.invalidNumber')}</p>}
              {joinSlot !== undefined && joinClips.length < 2 ? (
                <p data-testid='join-needs-clip' className='text-xs text-muted-foreground'>
                  {t('canvas.miniTool.panel.joinNeedsClip')}
                </p>
              ) : null}
              {refusal === 'joinTooMany' && joinSlot !== undefined ? (
                <p data-testid='join-too-many' className='text-xs text-muted-foreground'>
                  {t('canvas.miniTool.panel.joinTooMany', { n: slotCaps[joinSlot.key] ?? 0 })}
                </p>
              ) : null}
            </>
          )}
          {note === undefined ? null : (
            <p data-testid='mini-tool-note' className='text-xs text-muted-foreground'>
              {t(note)}
            </p>
          )}
          {/* A tool whose ways make different nodes says which the picked one makes (inner#2082, inner#2441). */}
          {isModelTool(spec) && spec.variant !== undefined && new Set(spec.variant.options.map((option) => JSON.stringify(option.outputs))).size > 1 ? (
            <p data-testid='mini-tool-outputs-note' className='text-xs text-muted-foreground'>
              {t('canvas.miniTool.panel.outputsNote', {
                count: outputsOf(spec, params).length,
                names: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(outputsOf(spec, params).map((output) => nodeNamePrefix(output.namePrefix))),
              })}
            </p>
          ) : null}
          {promptFirst ? null : promptBox}
        </>}
        {notice}
      </div>
      <PanelRunFooter
        creditText={creditText}
        creditDetail={creditDetail}
        creditAlso={creditAlso}
        runLabel={t('canvas.miniTool.panel.run')}
        disabled={blocked}
        blockedReason={blocked ? undefined : invalidFields.size > 0 ? t('canvas.miniTool.videoUI.invalidNumber') : runBlockedReason}
        loading={refusal === 'exporting'}
        onRun={onRun}
        creditTestId='mini-tool-credit'
        runTestId='mini-tool-run'
        beforeCost={
          joinTotal === undefined ? undefined : (
            <span data-testid='join-total' className='text-xs font-medium tabular-nums text-muted-foreground'>
              {t('canvas.miniTool.panel.joinTotal', { seconds: joinSeconds(joinTotal) })}
            </span>
          )
        }
      >
        {/* The adjust's Reset clears every slider and Compare shows the node's own picture while it is held; they sit in
            the footer beside the credit, at the other end of the row from Run. */}
        {adjustParam === undefined ? null : (
          <div className='flex gap-3'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              data-testid='mini-tool-adjust-reset'
              disabled={untouched}
              onClick={() => onParams({ [adjustParam.key]: defaultAdjustValue })}
              className='gap-1 text-xs'
            >
              <RotateCcw className='h-3 w-3' aria-hidden='true' />
              {t('canvas.miniTool.panel.reset')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              data-testid='mini-tool-adjust-compare'
              disabled={untouched}
              // Captured, so letting go anywhere ends it; a canceled press ends it through the lost capture as well.
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                onCompare?.(true);
              }}
              onLostPointerCapture={() => onCompare?.(false)}
              className='text-xs'
            >
              {t('canvas.miniTool.panel.compare')}
            </Button>
          </div>
        )}
      </PanelRunFooter>
    </CanvasPanel>
  );
});

interface LocalParamControlProps {
  param: MiniToolParam;
  spec: LocalToolSpec | PlannedToolSpec;
  params: Readonly<Record<string, unknown>>;
  onParams: (partial: Record<string, unknown>) => void;
  source: MiniToolSourceInfo;
  /** The draft's slots, which a join's crossfade is held to. */
  slots: Readonly<Record<string, HeldSlot>>;
  /** The source player a span is picked against. */
  timeline: MiniToolTimeline | undefined;
  /** Told when a field starts or stops showing a value that cannot be stored. */
  onInvalidChange: (key: string, invalid: boolean) => void;
}

interface RectSideInputProps {
  side: 'w' | 'h';
  /** The side's size in source pixels. */
  value: number;
  onCommit: (side: 'w' | 'h', value: number) => void;
}

/**
 * One side of the crop, typed as digits. The field holds what is being typed
 * and writes it when the field is left or Enter is pressed, so a side can be
 * cleared and retyped; a field left empty goes back to the side's size.
 * @param root0 - Component props.
 * @param root0.side - Which side.
 * @param root0.value - The side's size.
 * @param root0.onCommit - Receives the typed size.
 * @returns The field.
 */
function RectSideInput({ side, value, onCommit }: RectSideInputProps): React.JSX.Element {
  const [draft, setDraft] = React.useState<string | null>(null);
  /**
   * Write what was typed, if anything, and stop holding it.
   */
  const commit = (): void => {
    if (draft !== null && draft !== '') onCommit(side, Number(draft));
    setDraft(null);
  };
  return (
    <Input
      type='text'
      inputMode='numeric'
      autoComplete='off'
      data-testid={`mini-tool-rect-${side}`}
      value={draft ?? String(value)}
      onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ''))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
      }}
      className='h-[var(--control-height)] min-w-0 flex-1 text-xs tabular-nums md:text-xs'
    />
  );
}

/**
 * How a number param's value reads beside its slider: signed, as a balance
 * (centre, left n, right n, in the interface language), as the noise
 * reduction it sets, or as the number and its unit.
 * @param value - The value.
 * @param param - The param.
 * @param t - The translator.
 * @returns The reading.
 */
function numberReading(value: number, param: NumberParam, t: (key: string, values?: Record<string, number>) => string): string {
  if (param.format === 'signed') return signedReading(value);
  if (param.format === 'denoiseDb') return `${formatDecimal(denoiseReductionDb(value))} dB`;
  if (param.format === 'balance') {
    if (value === 0) return t('canvas.miniTool.audio.pan.center');
    return value < 0 ? t('canvas.miniTool.audio.pan.left', { n: -value }) : t('canvas.miniTool.audio.pan.right', { n: value });
  }
  if (param.unit === 's') return secondsText(formatDecimal(value));
  if (param.unit === '%') return formatPercent(value / 100);
  return `${formatDecimal(value)}${param.unit ?? ''}`;
}

/**
 * The control one browser or container param calls for.
 * @param root0 - Component props.
 * @param root0.param - The param.
 * @param root0.spec - The tool.
 * @param root0.params - The draft params.
 * @param root0.onParams - Called with the changed params.
 * @param root0.source - What the source is showing.
 * @param root0.slots - The draft's slots.
 * @param root0.timeline - The source player a span is picked against.
 * @param root0.onInvalidChange - Told when a field shows a value that cannot be stored.
 * @returns The control, or null when it waits on the source's size or length.
 */
function LocalParamControl({ param, spec, params, onParams, source, slots, timeline, onInvalidChange }: LocalParamControlProps): React.JSX.Element | null {
  const t = useTranslation();
  const label = t(localParamLabelKey(param.key));
  const size =
    source.width !== undefined && source.height !== undefined ? { width: source.width, height: source.height } : null;
  switch (param.kind) {
    case 'number': {
      const cap = joinCrossfadeCap(spec, param, slots);
      const shortest = joinShortestClip(slots);
      const slider = (
        <ParamSliderRow
          name={param.key}
          label={label}
          min={param.min}
          max={cap ?? param.max}
          step={param.step}
          value={typeof params[param.key] === 'number' ? (params[param.key] as number) : param.default}
          format={(value) => numberReading(value, param, t)}
          onChange={onParams}
          testIdPrefix='mini-tool-param'
          className={undefined}
          // A value that runs both ways fills from its neutral point.
          origin={param.format === 'signed' || param.format === 'balance' ? 0 : undefined}
          // The left ear is on the left in every language.
          leftToRight={param.format === 'balance'}
        />
      );
      // A join's clips holding the crossfade under the tool's own maximum say so under it.
      return cap === undefined || cap >= param.max || shortest === undefined ? slider : (
        <div className='flex flex-col gap-1'>
          {slider}
          <p data-testid='join-crossfade-cap' className='text-xs text-muted-foreground'>
            {t('canvas.miniTool.panel.joinCrossfadeCap', { cap: joinSeconds(cap), shortest: joinSeconds(shortest) })}
          </p>
        </div>
      );
    }
    case 'toggle': {
      const on = typeof params[param.key] === 'boolean' ? (params[param.key] as boolean) : param.default;
      return (
        <ParamToggleRow
          id={`mini-tool-param-${param.key}-switch`}
          label={label}
          checked={on}
          onCheckedChange={(checked) => onParams({ [param.key]: checked })}
        />
      );
    }
    case 'eq':
      return (
        <AudioEqControl
          value={params[param.key] as EqValue | undefined}
          label={label}
          onChange={(value) => onParams({ [param.key]: value })}
        />
      );
    case 'dynamics':
      return (
        <AudioDynamicsControl
          value={params[param.key] as DynamicsValue | undefined}
          label={label}
          onChange={(value) => onParams({ [param.key]: value })}
        />
      );
    case 'enum': {
      // A rectangle locked to this choice is reshaped with it.
      const locked = spec.params.find((p) => p.kind === 'rect' && p.aspect === param.key);
      return (
        <ParamOptionGroup
          label={label}
          options={param.options.map((option) => ({
            value: option.value,
            label: option.label === undefined ? option.value : t(miniToolOptionKey(spec.id, param.key, option.value)),
          }))}
          value={typeof params[param.key] === 'string' ? (params[param.key] as string) : param.default}
          onSelect={(value) => {
            const ratio = size === null ? null : aspectRatioOf(value, size);
            onParams(
              locked !== undefined && size !== null && ratio !== null
                ? { [param.key]: value, [locked.key]: rectForAspect(ratio, size) }
                : { [param.key]: value },
            );
          }}
          testIdPrefix={`mini-tool-param-${param.key}`}
          stack={param.layout === 'stack'}
        />
      );
    }
    case 'rect': {
      if (size === null) return null;
      const rect = (params[param.key] as CropRect | null | undefined) ?? { x: 0, y: 0, w: size.width, h: size.height };
      const ratio = param.aspect === undefined ? null : aspectRatioOf(params[param.aspect], size);
      /**
       * Write the rectangle after one side is typed.
       * @param side - Which side.
       * @param value - The typed size.
       * @returns Nothing.
       */
      const set = (side: 'w' | 'h', value: number): void =>
        onParams({ [param.key]: setRectSide(rect, side, value, ratio, size) });
      return (
        <div className='flex flex-col gap-1.5'>
          <span className='text-xs font-medium text-muted-foreground'>{label}</span>
          <div className='flex items-center gap-2 text-xs'>
            <label className='flex min-w-0 flex-1 items-center gap-1.5'>
              <span className='text-muted-foreground'>{t('canvas.miniTool.param.rect.width')}</span>
              <RectSideInput side='w' value={Math.round(rect.w)} onCommit={set} />
            </label>
            <label className='flex min-w-0 flex-1 items-center gap-1.5'>
              <span className='text-muted-foreground'>{t('canvas.miniTool.param.rect.height')}</span>
              <RectSideInput side='h' value={Math.round(rect.h)} onCommit={set} />
            </label>
          </div>
        </div>
      );
    }
    case 'range': {
      const duration = source.duration;
      if (duration === undefined || duration <= 0) return null;
      const held = params[param.key] as { start: number; end: number } | null | undefined;
      const range = held ?? { start: 0, end: duration };
      // The one time strip (inner#2263): the source's filmstrip or waveform, the span's bars on it, Start and End below.
      const background = source.url !== undefined && source.width !== undefined && source.height !== undefined
        ? <PresentedFilmStrip src={source.url} duration={duration} aspect={source.width / source.height} />
        : spec.source === 'audio' && source.url !== undefined
          ? <AudioBandWaveform url={source.url} duration={source.duration} sizeBytes={source.sizeBytes} />
          : null;
      /**
       * Writes a picked span.
       * @param next - The span in seconds.
       * @param next.start - Its start.
       * @param next.end - Its end.
       * @returns Nothing.
       */
      const write = (next: { start: number; end: number }): void => onParams({ [param.key]: next });
      return (
        <PlaybackStrip background={background} duration={duration} presentedTime={timeline?.presentedTime ?? null} liveClock={timeline?.liveClock}
          onSeek={timeline?.onSeek} range={range} rangeLabel={label} rangeStep={timeline?.rangeStep ?? (spec.source === 'audio' ? 0.01 : 0.1)}
          onRangeChange={write} onRangeInvalidChange={onInvalidChange} />
      );
    }
    case 'adjust': {
      const value = parseAdjustValue(params[param.key]);
      return (
        <div className='flex flex-col gap-1.5'>
          {/* The height cuts a row in half, which says the list goes on below.
              The scroller runs into the panel's end gutter, so the rows end
              where Reset and the other tools' controls do and the bar shows
              in the gutter. */}
          <ScrollArea className='-me-3' viewportClassName='max-h-72 pe-3'>
            <div className='flex flex-col gap-3'>
              {ADJUST_GROUPS.map((group) => (
                <section key={group.id} data-testid={`mini-tool-adjust-group-${group.id}`} className='flex flex-col gap-2'>
                  {/* A step smaller and dimmer than the slider labels, so a
                      group's name reads as a heading over them. */}
                  <h3 className='text-2xs font-medium text-foreground-disabled'>{t(`canvas.miniTool.adjustGroup.${group.id}`)}</h3>
                  {group.fields.map((field) => (
                    <ParamSliderRow
                      key={field}
                      name={field}
                      label={t(`canvas.miniTool.adjust.${field}`)}
                      min={ADJUST_RANGES[field].min}
                      max={ADJUST_RANGES[field].max}
                      step={1}
                      origin={0}
                      value={value[field]}
                      format={formatDecimal}
                      // Each step goes into the session draft as the thumb moves,
                      // so the node's picture follows it (A2); nothing here is in
                      // the document, so no step becomes an undo entry.
                      onDraft={(next) => onParams({ [param.key]: { ...value, [field]: next } })}
                      onChange={(partial) => onParams({ [param.key]: { ...value, ...partial } })}
                      testIdPrefix='mini-tool-adjust'
                      className={undefined}
                    />
                  ))}
                </section>
              ))}
            </div>
          </ScrollArea>
        </div>
      );
    }
    case 'orient': {
      const held = (params[param.key] as typeof UPRIGHT | undefined) ?? UPRIGHT;
      // Each button is one value the orientation can take: a turn named by its
      // angle, a flip by its axis in the interface language. The turns stand over
      // the flips.
      const buttons = [
        { id: 'left', Icon: RotateCcw, label: '−90°', next: { ...held, turns: (held.turns + 3) % 4 } },
        { id: 'right', Icon: RotateCw, label: '90°', next: { ...held, turns: (held.turns + 1) % 4 } },
        { id: 'flipX', Icon: FlipHorizontal2, label: t('canvas.miniTool.image.rotate.flipX'), next: { ...held, flipX: !held.flipX } },
        { id: 'flipY', Icon: FlipVertical2, label: t('canvas.miniTool.image.rotate.flipY'), next: { ...held, flipY: !held.flipY } },
      ] as const;
      return (
        <div className='grid grid-cols-2 gap-1.5'>
          {buttons.map((button) => (
            <Button
              key={button.id}
              type='button'
              variant='outline'
              size='sm'
              data-testid={`mini-tool-orient-${button.id}`}
              aria-pressed={button.id === 'flipX' ? held.flipX : button.id === 'flipY' ? held.flipY : undefined}
              onClick={() => onParams({ [param.key]: button.next })}
              className='min-w-0 gap-1 px-2 text-xs aria-pressed:border-active-border aria-pressed:bg-accent-strong aria-pressed:hover-enabled:bg-accent-strong'
            >
              <button.Icon className='h-3.5 w-3.5' aria-hidden='true' />
              <bdi>{button.label}</bdi>
            </Button>
          ))}
        </div>
      );
    }
    case 'cells': {
      // The tiles themselves are picked on the node (NodeGridLayer); this row
      // counts them and picks all or none.
      const shape = gridShapeOf(spec, params);
      if (shape === null) return null;
      const total = shape.rows * shape.cols;
      const picked = pickedCellsOf(spec, params)?.length ?? total;
      const all = picked === total;
      return (
        <div className='flex items-center gap-2'>
          <span data-testid='mini-tool-grid-picked' className='text-xs text-muted-foreground'>
            {t('canvas.miniTool.grid.picked', { picked, total })}
          </span>
          <Button
            type='button'
            variant='outline'
            size='sm'
            data-testid='mini-tool-grid-pick-all'
            className='ms-auto text-xs'
            onClick={() =>
              onParams({ [param.key]: all ? Array.from({ length: total }, (_, index) => index) : [] })
            }
          >
            {t(all ? 'canvas.miniTool.grid.pickNone' : 'canvas.miniTool.grid.pickAll')}
          </Button>
        </div>
      );
    }
    case 'list':
      // No tool declares a list yet; video split (inner#1306) brings its cut-point control.
      return null;
  }
}
