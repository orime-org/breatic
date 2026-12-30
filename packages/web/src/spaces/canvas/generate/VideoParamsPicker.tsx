// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ChevronDown } from 'lucide-react';
import * as React from 'react';

import type { ModelEntry, ShotsChoice } from '@breatic/shared';

import { valuesLine } from '@web/lib/values-line';
import { Button } from '@web/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@web/components/ui/popover';
import { useTranslation } from '@web/i18n/use-translation';
import {
  ParamOptionGroup,
  type ParamOption,
} from '@web/spaces/canvas/generate/ParamOptionGroup';
import { PARAMS_PILL_CLASS, ToolTip } from '@web/spaces/canvas/generate/generate-tools';
import { ParamSliderRow } from '@web/spaces/canvas/generate/ParamSliderRow';
import { ParamToggleRow } from '@web/spaces/canvas/generate/ParamToggleRow';
import { paramValues } from '@breatic/shared';
import { modelControls } from '@web/spaces/canvas/generate/model-controls';
import { lockNotice, ModelParamControls } from '@web/spaces/canvas/generate/ModelParamControls';
import { DRAFT } from '@web/spaces/canvas/generate/gateway-params';
import type { ModelControl } from '@web/spaces/canvas/generate/model-controls';
import { optionLabel, ownControlSummary } from '@web/spaces/canvas/generate/model-controls';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';

/** The subset of generate params this picker edits. */
export interface VideoParamsValue {
  aspect_ratio?: string;
  resolution?: string;
  /** Seconds — a number in every catalog family that declares it. */
  duration?: number;
  generate_audio?: boolean;
}

interface VideoParamsPickerProps {
  /** The current model, whose params define what is offered. */
  model: ModelEntry;
  /** The mode the panel is in; a control declared only for other modes is not drawn. */
  mode: string;
  /**
   * What a submission through this panel would carry, keyed as the model
   * declares it: the node's params reconciled against the model. The whole
   * record, so the model's own controls read their values out of it too.
   */
  params: Readonly<Record<string, unknown>>;
  /** Called with the changed field only. */
  onChange: (partial: object) => void;
  /**
   * Durations below this cannot be picked: on Multi-shot every shot
   * needs a second. Undefined when nothing is held back.
   */
  durationFloor?: number;
  /** The Shots choice the node is on; undefined where the model takes no shots in the mode, and no section is drawn. */
  shots?: ShotsChoice;
  /** Called with a newly picked Shots choice. */
  onSelectShots?: (choice: ShotsChoice) => void;
  /** The params a forced value of the model holds, with what a press says (a draft holds 480p, inner#2410). */
  locked?: Readonly<Record<string, string>>;
}

/**
 * Narrows a param value to a string.
 * @param value - The raw value.
 * @returns The string, or undefined when it is anything else.
 */
function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Narrows a param value to a number — every catalog family states duration
 * numerically, and a string would be rejected by the provider.
 * @param value - The raw value.
 * @returns The number, or undefined when it is anything else.
 */
function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Two rows of four buttons; a model offering more durations gets a slider. */
const DURATION_BUTTONS_MAX = 8;

/**
 * The slider a model's durations are drawn as: more of them than two rows of
 * buttons hold, evenly spaced so that every stop of the slider is one of them,
 * starting at the shortest one the shots allow.
 * @param values - The durations the model offers, ascending.
 * @param floor - The fewest seconds the duration may be set to, if any.
 * @returns The slider's range, or null when the durations stay buttons.
 */
function durationSlider(values: readonly number[], floor: number | undefined): { min: number; max: number; step: number } | null {
  if (values.length <= DURATION_BUTTONS_MAX) return null;
  const step = values[1] - values[0];
  if (step <= 0 || values.some((v, i) => i > 0 && v - values[i - 1] !== step)) return null;
  const min = values.find((v) => floor === undefined || v >= floor);
  return min === undefined ? null : { min, max: values[values.length - 1], step };
}

/**
 * Narrows a param value to a boolean, reading anything else as off.
 * @param value - The raw value.
 * @returns True only for a literal true.
 */
function asBoolean(value: unknown): boolean {
  return value === true;
}

/**
 * The params this pill edits, each with how its control reads a raw value.
 *
 * Two readers take it from here: the has-anything check below, and the value
 * the container hands down, so the two cannot fall out of step.
 *
 * The groups in the component are a third copy kept in step by hand: a group
 * whose name is missing here gets no pill at all, so a model declaring only
 * that param renders nothing.
 */
const READERS = {
  aspect_ratio: asString,
  resolution: asString,
  duration: asNumber,
  generate_audio: asBoolean,
} as const;

/** The names {@link READERS} covers, for the has-anything check below. */
export const EDITED_PARAMS = Object.keys(READERS) as ReadonlyArray<
  keyof typeof READERS
>;

/**
 * Whether this model offers that control.
 * @param model - The current model.
 * @param param - The control's name.
 * @returns True when the model declares the param.
 */
function offers(model: ModelEntry, param: string): boolean {
  return model.params?.[param] != null;
}

/**
 * Reads the values this picker edits off a model's resolved params.
 *
 * Each value goes through its own narrowing, so a catalog or a collaborator
 * writing the wrong shape leaves that one control unset instead of putting a
 * string where a number is read.
 * @param params - The model's resolved params, as the view model builds them.
 * @returns Just the values this picker edits.
 */
export function editedParams(
  params: Readonly<Record<string, unknown>>,
): VideoParamsValue {
  const value: Record<string, unknown> = {};
  for (const [name, read] of Object.entries(READERS)) {
    value[name] = read(params[name]);
  }
  return value;
}

/**
 * Whether this pill would have anything to show for a model (#1935).
 *
 * Each group already renders nothing when its model declares no options — see
 * this component's own rule, "a model that does not declare a parameter simply
 * has no group for it". This is the same question one level up, for the pill
 * that holds the groups: a model declaring none of them (the talking-head one
 * declares two sources and a seed, none of which this pill edits) would
 * otherwise get a pill with an empty label that opens onto nothing.
 * @param model - The model the panel currently has selected.
 * @param mode - The mode the panel is in.
 * @returns True when the model declares at least one param this pill edits.
 */
export function videoParamsPickerHasOptions(model: ModelEntry, mode: string): boolean {
  return (
    EDITED_PARAMS.some((name) => model.params?.[name] != null) ||
    modelControls(model, mode).length > 0
  );
}

/**
 * Whether a control is the draft switch, which the popover draws first (inner#2410, inner#2425).
 * @param control - The control.
 * @returns True for the draft switch.
 */
const isDraftControl = (control: ModelControl): boolean => control.name === DRAFT;

/**
 * Whether a control is the dynamic range, drawn under the resolution it decides (inner#2496).
 * @param control - The control.
 * @returns True for the dynamic range.
 */
const isRangeControl = (control: ModelControl): boolean => control.name === 'dynamic_range';

/**
 * Whether a control is drawn after the ones every video model shares.
 * @param control - The control.
 * @returns True for every control but the draft switch and the dynamic range.
 */
const isLastControl = (control: ModelControl): boolean => !isDraftControl(control) && !isRangeControl(control);

/**
 * The video panel's parameter picker: a pill that states, in the popover's
 * order, the current ratio, resolution, dynamic range and duration, the Shots
 * choice unless it is Single shot, the sound switch while it is on, and the
 * model's own controls; it opens a popover with the first four as option
 * rows (the duration as a slider past DURATION_BUTTONS_MAX lengths), then the
 * Shots row, with Multi-shot's hint while it is held, where the model takes
 * shots in the mode, followed by the sound switch and the controls only this
 * model has.
 *
 * A group appears only when the active model declares its param, so a model
 * that does not simply has no group for it — several video models declare no
 * resolution, and not all of them can generate sound.
 * @param root0 - Component props.
 * @param root0.model - The current model.
 * @param root0.mode - The mode the panel is in.
 * @param root0.params - The node's params for this model.
 * @param root0.onChange - Called with the changed field.
 * @param root0.durationFloor - The fewest seconds the duration may be set to.
 * @param root0.shots - The Shots choice, when the model takes shots in the mode.
 * @param root0.onSelectShots - Called with a newly picked Shots choice.
 * @param root0.locked - The params a forced value holds, with what a press says.
 * @returns The video params picker.
 */
export const VideoParamsPicker = React.memo(function VideoParamsPicker({
  model,
  mode,
  params,
  onChange,
  durationFloor,
  shots,
  onSelectShots,
  locked,
}: VideoParamsPickerProps): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  // Keep the popover glued to its trigger as the canvas pans / zooms, matching
  // the generate panel (a ReactFlow NodeToolbar that tracks its node).
  useFollowCanvasViewport(open);

  const value = editedParams(params);

  // Ratios and resolutions are strings in the catalog; duration is a number,
  // and it keeps that type all the way to the payload (a provider given "6"
  // where it expects 6 is a rejected request).
  const ratios: ParamOption[] = offers(model, 'aspect_ratio')
    ? paramValues(model, 'aspect_ratio').map((v) => ({ value: String(v), label: optionLabel({}, String(v)) }))
    : [];
  // A resolution reads as the model labels it (`4k` as `4K`); the value sent stays the catalog's.
  const resolutionSpec = model.params.resolution ?? {};
  const resolutions: ParamOption[] = offers(model, 'resolution')
    ? paramValues(model, 'resolution').map((v) => ({ value: String(v), label: optionLabel(resolutionSpec, String(v)) }))
    : [];
  const durations: ParamOption[] = offers(model, 'duration')
    ? paramValues(model, 'duration')
      .filter((v): v is number => typeof v === 'number')
      .map((v) => ({
        value: v,
        label: t('canvas.generatePanel.durationSeconds', { n: v }),
        disabled: durationFloor !== undefined && v < durationFloor,
      }))
    : [];
  const slider = durationSlider(durations.map((d) => d.value as number), durationFloor);
  const audioSupported = offers(model, 'generate_audio');
  // Shots (inner#2037): one shot from the prompt, or the shots written out one
  // by one.
  const shotsSingle = t('canvas.generatePanel.storyboard.single');
  const shotsMulti = t('canvas.generatePanel.storyboard.multi');
  const shotOptions: ParamOption[] = shots === undefined
    ? []
    : [
      { value: 'single', label: shotsSingle },
      { value: 'multi', label: shotsMulti },
    ];
  const shotsHint = shots === 'multi' ? t('canvas.generatePanel.storyboard.multiHint') : undefined;
  const shotsShown = shotOptions.length > 0;

  // Every gap in this popover is the preceding block's `mb-3`, carried only
  // while something follows. A group renders nothing when the model declares
  // no options for it, so what follows is read off the options rather than off
  // the group being written — otherwise the last thing rendered leaves room
  // under itself that the popover's own padding never asked for (#2115).

  // The trigger reads in the popover's order and states only what this model
  // actually has: a fixed
  // `ratio · resolution · duration` shape would show gaps for the several
  // models that declare no resolution.
  const durationLabel =
    typeof value.duration === 'number'
      ? t('canvas.generatePanel.durationSeconds', { n: value.duration })
      : undefined;
  const resolutionLabel = resolutions.length > 0 && value.resolution !== undefined ? optionLabel(resolutionSpec, value.resolution) : undefined;
  /**
   * What the pill says of some of the model's own controls.
   * @param include - Which controls.
   * @returns One part per control with something to show.
   */
  const ownSummary = (include: (control: ModelControl) => boolean): string[] =>
    ownControlSummary(model, mode, params, (name) => t(`canvas.generatePanel.param.${name}`), include);
  // A draft leads the pill, since the popover draws it first; the rest still shows what its final keeps (inner#2410).
  const label = valuesLine([
    params[DRAFT] === true ? t(`canvas.generatePanel.param.${DRAFT}`) : undefined,
    ratios.length > 0 && value.aspect_ratio !== undefined ? optionLabel({}, value.aspect_ratio) : undefined,
    resolutionLabel,
    ...ownSummary(isRangeControl),
    durations.length > 0 ? durationLabel : undefined,
    shots === 'multi' ? shotsMulti : undefined,
    audioSupported && value.generate_audio === true ? t('canvas.generatePanel.generateAudio') : undefined,
    ...ownSummary(isLastControl),
  ]) || t('canvas.generatePanel.videoParams');
  const rangeShown = modelControls(model, mode).some(isRangeControl);
  const sharedShown =
    ratios.length + resolutions.length + durations.length > 0 || rangeShown || shotsShown || audioSupported;

  const onSelectRatio = React.useCallback(
    (v: string | number) => onChange({ aspect_ratio: String(v) }),
    [onChange],
  );
  const onSelectResolution = React.useCallback(
    (v: string | number) => onChange({ resolution: String(v) }),
    [onChange],
  );
  const onSelectDuration = React.useCallback(
    (v: string | number) => onChange({ duration: Number(v) }),
    [onChange],
  );
  const onSlideDuration = React.useCallback(
    (partial: Record<string, number>) => onChange({ duration: partial.duration }),
    [onChange],
  );
  const formatSeconds = React.useCallback(
    (n: number) => t('canvas.generatePanel.durationSeconds', { n }),
    [t],
  );
  const onPickShots = React.useCallback(
    (v: string | number) => onSelectShots?.(v as ShotsChoice),
    [onSelectShots],
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ToolTip tip={label}>
        <PopoverTrigger asChild>
          <Button
            type='button'
            variant={null}
            size={null}
            data-testid='generate-video-params-trigger'
            // shrink-0: a full settings row must not squeeze the pill down to its
            // chevron; the label truncates inside the pill's own max width.
            className={PARAMS_PILL_CLASS}
          >
            {/* truncate: catalog values carry no length cap at the sanitize
                boundary — unbounded, a verbose value would stretch the footer. */}
            <span className='truncate'>{label}</span>{/* direction:allow -- short settings, each in one piece */}
            <ChevronDown
              className='h-3.5 w-3.5 shrink-0 opacity-60'
              aria-hidden='true'
            />
          </Button>
        </PopoverTrigger>
      </ToolTip>
      <PopoverContent
        side='top'
        align='center'
        // Freeze on open (user 2026-07-18): no collision flip/shift — clips at
        // the screen edge like the generate panel instead of jumping near a border.
        avoidCollisions={false}
        aria-label={t('canvas.generatePanel.videoParams')}
        className='w-64 p-3 shadow-md'
      >
        <ModelParamControls
          model={model}
          mode={mode}
          value={params}
          onChange={onChange}
          locked={locked}
          lockNotes
          include={isDraftControl}
          className='mb-3 border-b border-border pb-3'
        />
        <ParamOptionGroup
          label={t('canvas.generatePanel.ratio')}
          options={ratios}
          value={value.aspect_ratio}
          onSelect={onSelectRatio}
          onLocked={lockNotice(locked?.aspect_ratio)}
          note={locked?.aspect_ratio}
          testIdPrefix='generate-video-ratio-option'
          className={
            resolutions.length > 0 || rangeShown || durations.length > 0 || shotsShown || audioSupported
              ? 'mb-3'
              : undefined
          }
        />
        <ParamOptionGroup
          label={t('canvas.generatePanel.resolution')}
          options={resolutions}
          value={value.resolution}
          onSelect={onSelectResolution}
          onLocked={lockNotice(locked?.resolution)}
          note={locked?.resolution}
          testIdPrefix='generate-video-resolution-option'
          className={rangeShown || durations.length > 0 || shotsShown || audioSupported ? 'mb-3' : undefined}
        />
        <ModelParamControls
          model={model}
          mode={mode}
          value={params}
          onChange={onChange}
          locked={locked}
          lockNotes
          include={isRangeControl}
          className={durations.length > 0 || shotsShown || audioSupported ? 'mb-3' : undefined}
        />
        {slider === null ? (
          <ParamOptionGroup
            label={t('canvas.generatePanel.duration')}
            options={durations}
            value={value.duration}
            onSelect={onSelectDuration}
            onLocked={lockNotice(locked?.duration)}
            note={locked?.duration}
            testIdPrefix='generate-video-duration-option'
            className={shotsShown || audioSupported ? 'mb-3' : undefined}
          />
        ) : (
          <ParamSliderRow
            name='duration'
            label={t('canvas.generatePanel.duration')}
            min={slider.min}
            max={slider.max}
            step={slider.step}
            value={value.duration}
            format={formatSeconds}
            onChange={onSlideDuration}
            testIdPrefix='generate-video'
            className={shotsShown || audioSupported ? 'mb-3' : undefined}
          />
        )}
        {shotsShown ? (
          <div className={audioSupported ? 'mb-3' : undefined}>
            <ParamOptionGroup
              label={t('canvas.generatePanel.storyboard.shots')}
              options={shotOptions}
              value={shots}
              onSelect={onPickShots}
              testIdPrefix='generate-video-shots'
            />
            {shotsHint === undefined ? null : (
              <p data-testid='generate-video-shots-hint' className='mt-1.5 text-xs text-muted-foreground'>{shotsHint}</p>
            )}
          </div>
        ) : null}
        {audioSupported ? (
          <ParamToggleRow
            id='generate-video-audio-toggle'
            label={t('canvas.generatePanel.generateAudio')}
            checked={value.generate_audio === true}
            onCheckedChange={(checked) => onChange({ generate_audio: checked })}
          />
        ) : null}
        <ModelParamControls
          model={model}
          mode={mode}
          value={params}
          onChange={onChange}
          locked={locked}
          lockNotes
          include={isLastControl}
          className={sharedShown ? 'mt-3 border-t border-border pt-3' : undefined}
        />
      </PopoverContent>
    </Popover>
  );
});
