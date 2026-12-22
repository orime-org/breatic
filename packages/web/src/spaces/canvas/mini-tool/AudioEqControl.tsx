// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  EQ_BANDS_HZ,
  EQ_GAIN_RANGE,
  EQ_PRESETS,
  eqPresetKey,
  getLocale,
  eqValueOfPreset,
  type EqPreset,
  type EqValue,
} from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { Slider } from '@web/components/ui/slider';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { useSliderGesture } from '@web/spaces/canvas/generate/use-slider-gesture';
import { signedReading } from '@web/spaces/canvas/mini-tool/signed-reading';

/**
 * A band's centre as it is printed under its slider.
 * @param hz - The centre.
 * @returns `31` … `500`, then `1k` … `16k`.
 */
function bandName(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : String(hz);
}

/**
 * A gain as it reads above its band, with its sign.
 * @param gain - The gain in dB.
 * @returns The reading.
 */
function gainReading(gain: number): string {
  return signedReading(gain);
}

interface EqBandProps {
  hz: number;
  band: number;
  gain: number;
  onCommit: (band: number, gain: number) => void;
}

/**
 * One band: its gain above a vertical slider and its centre below, written
 * once per gesture ({@link useSliderGesture}).
 * @param root0 - Props.
 * @param root0.hz - The band's centre.
 * @param root0.band - The band's index from 31 Hz up.
 * @param root0.gain - The stored gain.
 * @param root0.onCommit - Called with the band and the gain a gesture ends on.
 * @returns The band.
 */
const EqBand = React.memo(function EqBand({ hz, band, gain, onCommit }: EqBandProps): React.JSX.Element {
  const commit = React.useCallback((next: number) => onCommit(band, next), [onCommit, band]);
  const { shown, handlers } = useSliderGesture({ value: gain, onCommit: commit });
  const reading = shown ?? gain;
  return (
    <div className='flex flex-col items-center gap-1'>
      <span
        data-testid={`mini-tool-eq-band-${band}-value`}
        // A moved band stands out from the ones left at 0.
        className={cn('text-xs tabular-nums', reading === 0 ? 'text-muted-foreground' : 'text-foreground')}
      >
        {gainReading(reading)}
      </span>
      <Slider
        data-testid={`mini-tool-eq-band-${band}-slider`}
        aria-label={`${bandName(hz)} Hz`}
        orientation='vertical'
        min={EQ_GAIN_RANGE.min}
        max={EQ_GAIN_RANGE.max}
        step={EQ_GAIN_RANGE.step}
        origin={0}
        value={[reading]}
        {...handlers}
        className='h-24 text-foreground'
      />
      <span data-testid={`mini-tool-eq-band-${band}-label`} className='text-2xs tabular-nums text-muted-foreground'>
        {bandName(hz)}
      </span>
    </div>
  );
});

interface AudioEqControlProps {
  /** The draft value, or undefined before one is held. */
  value: EqValue | undefined;
  label: string;
  onChange: (value: EqValue) => void;
}

/**
 * The audio equaliser (inner#1305 §8): a row of presets over ten vertical
 * band sliders. A preset fills every band; moving a band makes the curve
 * Custom, which shows as a preset only then.
 * @param root0 - Props.
 * @param root0.value - The draft value.
 * @param root0.label - The presets' heading.
 * @param root0.onChange - Called with the whole new value.
 * @returns The control.
 */
export const AudioEqControl = React.memo(function AudioEqControl({
  value,
  label,
  onChange,
}: AudioEqControlProps): React.JSX.Element {
  const held = React.useMemo(() => value ?? eqValueOfPreset('flat'), [value]);
  const t = useTranslation();
  // The preset names read the active locale, so the list is rebuilt when it changes (inner#2384).
  const locale = getLocale();
  const presets = React.useMemo(
    () => [
      ...(Object.keys(EQ_PRESETS) as EqPreset[]).map((preset) => ({ value: preset, label: t(eqPresetKey(preset)) })),
      ...(held.preset === 'custom' ? [{ value: 'custom', label: t(eqPresetKey('custom')) }] : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the preset names read the active locale
    [held.preset, locale],
  );
  const onBand = React.useCallback(
    (band: number, gain: number) => {
      const gains = [...held.gains];
      gains[band] = gain;
      onChange({ preset: 'custom', gains });
    },
    [held.gains, onChange],
  );
  const onPreset = React.useCallback(
    (preset: string | number) => {
      if (preset !== 'custom') onChange(eqValueOfPreset(preset as EqPreset));
    },
    [onChange],
  );
  return (
    <div className='flex flex-col gap-2.5'>
      <ParamOptionGroup
        label={label}
        options={presets}
        value={held.preset}
        onSelect={onPreset}
        testIdPrefix='mini-tool-eq-preset'
        columns={4}
      />
      {/* Low to high from the left, as an equaliser reads in every language. */}
      <DirectionRegion dir='ltr' className='relative grid grid-cols-10 gap-0.5'>
        {/* The 0 dB line through the middle of every band's track: the reading
            row (1rem), its gap (0.25rem) and half the 6rem track. */}
        <div
          data-testid='mini-tool-eq-zero'
          aria-hidden='true'
          className='pointer-events-none absolute inset-x-0 top-[4.25rem] border-t border-dashed border-border'
        />
        {EQ_BANDS_HZ.map((hz, band) => (
          <EqBand key={hz} hz={hz} band={band} gain={held.gains[band] ?? 0} onCommit={onBand} />
        ))}
      </DirectionRegion>
    </div>
  );
});
