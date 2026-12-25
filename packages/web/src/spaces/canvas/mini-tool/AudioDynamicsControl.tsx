// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  DYNAMICS_PRESETS,
  dynamicsPresetKey,
  getLocale,
  DYNAMICS_RANGES,
  dynamicsValueOfPreset,
  type DynamicsField,
  type DynamicsPreset,
  type DynamicsValue,
} from '@breatic/shared';

import { formatDecimal } from '@web/lib/format-decimal';
import { useTranslation } from '@web/i18n/use-translation';
import { ParamOptionGroup } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { ParamSliderRow } from '@web/spaces/canvas/generate/ParamSliderRow';
import { signedReading } from '@web/spaces/canvas/mini-tool/signed-reading';

/** How each setting reads beside its slider, in its own unit. */
const READING: Readonly<Record<DynamicsField, (value: number) => string>> = {
  threshold: (value) => `${signedReading(value)} dB`,
  ratio: (value) => `${formatDecimal(value)}:1`,
  attack: (value) => `${formatDecimal(value)} ms`,
  release: (value) => `${formatDecimal(value)} ms`,
  makeup: (value) => `${signedReading(value)} dB`,
};

const FIELDS = Object.keys(DYNAMICS_RANGES) as DynamicsField[];

interface AudioDynamicsControlProps {
  value: DynamicsValue | undefined;
  label: string;
  onChange: (value: DynamicsValue) => void;
}

/**
 * The audio compressor (inner#1305 §8): a row of presets over the five
 * settings. A preset fills every setting; moving one makes the settings
 * Custom, which shows as a preset only then.
 * @param root0 - Props.
 * @param root0.value - The draft value.
 * @param root0.label - The presets' heading.
 * @param root0.onChange - Called with the whole new value.
 * @returns The control.
 */
export const AudioDynamicsControl = React.memo(function AudioDynamicsControl({
  value,
  label,
  onChange,
}: AudioDynamicsControlProps): React.JSX.Element {
  const t = useTranslation();
  const held = React.useMemo(() => value ?? dynamicsValueOfPreset('medium'), [value]);
  // The preset names read the active locale, so the list is rebuilt when it changes (inner#2384).
  const locale = getLocale();
  const presets = React.useMemo(
    () => [
      ...(Object.keys(DYNAMICS_PRESETS) as DynamicsPreset[]).map((preset) => ({ value: preset, label: t(dynamicsPresetKey(preset)) })),
      ...(held.preset === 'custom' ? [{ value: 'custom', label: t(dynamicsPresetKey('custom')) }] : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the preset names read the active locale
    [held.preset, locale],
  );
  const onField = React.useCallback(
    (partial: Record<string, number>) => onChange({ ...held, ...partial, preset: 'custom' }),
    [held, onChange],
  );
  const onPreset = React.useCallback(
    (preset: string | number) => {
      if (preset !== 'custom') onChange(dynamicsValueOfPreset(preset as DynamicsPreset));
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
        testIdPrefix='mini-tool-dynamics-preset'
        even
      />
      {FIELDS.map((field) => (
        <ParamSliderRow
          key={field}
          name={field}
          label={t(`canvas.miniTool.dynamics.${field}`)}
          min={DYNAMICS_RANGES[field].min}
          max={DYNAMICS_RANGES[field].max}
          step={DYNAMICS_RANGES[field].step}
          value={held[field]}
          format={READING[field]}
          onChange={onField}
          testIdPrefix='mini-tool-dynamics'
          className={undefined}
        />
      ))}
    </div>
  );
});
