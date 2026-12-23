// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ChevronUp, ChevronDown } from 'lucide-react';
import * as React from 'react';

import type { ModelEntry } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { Switch } from '@web/components/ui/switch';
import { useTranslation } from '@web/i18n/use-translation';
import {
  paramValues,
  type ParamOptionValue,
} from '@breatic/shared';

/** The camera-cluster params this control edits (all declared by the model, #1788). */
export interface CameraValue {
  camera?: string;
  lens?: string;
  /** Focal length in mm — a NUMBER in the catalog (values `[14,24,…,200]`). */
  focal_length?: number;
  aperture?: string;
  /** Master opt-in gate; the worker omits the `technical` block when false. */
  enable_camera?: boolean;
}

/**
 * Column config: which param each wheel edits, how its glyph renders, and the
 * unit its values read with, on the wheel and on the params row.
 */
const COLUMNS = [
  { key: 'camera', capKey: 'cameraBody', glyph: 'camera', unit: '' },
  { key: 'lens', capKey: 'lens', glyph: 'lens', unit: '' },
  { key: 'focal_length', capKey: 'focalLength', glyph: 'num', unit: ' mm' },
  { key: 'aperture', capKey: 'aperture', glyph: 'iris', unit: '' },
] as const;

/** The switch that opens this cluster. */
export const CAMERA_SWITCH_PARAM = 'enable_camera';

/**
 * The parameters this cluster edits, including that switch.
 *
 * Exported so the declarations can be held to what this component draws.
 */
export const CAMERA_PARAMS: ReadonlyArray<string> = [
  ...COLUMNS.map((column) => column.key),
  CAMERA_SWITCH_PARAM,
];

interface GlyphProps {
  glyph: (typeof COLUMNS)[number]['glyph'];
  value: ParamOptionValue;
}

/**
 * Renders the grayscale glyph for a column's current value.
 * @param root0 - The glyph props.
 * @param root0.glyph - The glyph kind (camera / lens / num / iris).
 * @param root0.value - The current selection (sizes the iris / shows the focal number).
 * @returns The glyph element.
 */
function Glyph({ glyph, value }: GlyphProps): React.JSX.Element {
  if (glyph === 'num') {
    // Muted grey to match the SVG glyphs' line colour (user 2026-07-18) — the
    // big number was the only bright-white element, breaking the grayscale set.
    return <span className='text-4xl font-semibold leading-none tracking-tight text-muted-foreground'>{value}</span>;
  }
  if (glyph === 'iris') {
    // Iris opening shrinks as the f-number grows.
    const f = parseFloat(String(value).replace('f/', '')) || 2.8;
    const open = Math.max(3, 15 - f * 0.8);
    return (
      <svg viewBox='0 0 80 64' className='h-14 w-[72px] text-muted-foreground' aria-hidden='true'>
        {/* Monochrome glyph: `currentColor` (= muted-foreground) with opacity
            layers for depth, so it renders correctly in both themes — a static
            dark palette only read right on a dark surface (matches ModelIcon). */}
        <circle
          cx='40'
          cy='32'
          r='22'
          fill='currentColor'
          fillOpacity={0.1}
          stroke='currentColor'
          strokeOpacity={0.55}
          strokeWidth='2'
        />
        <polygon
          points='40,18 53,27 48,45 32,45 27,27'
          fill='currentColor'
          fillOpacity={0.18}
          stroke='currentColor'
          strokeWidth='2'
        />
        <circle cx='40' cy='32' r={open} fill='currentColor' fillOpacity={0.85} />
      </svg>
    );
  }
  if (glyph === 'lens') {
    return (
      <svg
        viewBox='0 0 80 64'
        className='h-14 w-[72px] text-muted-foreground'
        fill='none'
        stroke='currentColor'
        strokeWidth='2.4'
        aria-hidden='true'
      >
        <rect x='18' y='18' width='44' height='28' rx='6' fill='currentColor' fillOpacity={0.1} />
        <ellipse cx='40' cy='32' rx='12' ry='12' fill='currentColor' fillOpacity={0.16} />
        <ellipse cx='40' cy='32' rx='6' ry='6' fill='currentColor' fillOpacity={0.3} stroke='none' />
        <line x1='24' y1='24' x2='56' y2='24' strokeOpacity={0.45} />
        <line x1='24' y1='40' x2='56' y2='40' strokeOpacity={0.45} />
      </svg>
    );
  }
  return (
    <svg
      viewBox='0 0 80 64'
      className='h-14 w-[72px] text-muted-foreground'
      fill='none'
      stroke='currentColor'
      strokeWidth='2.4'
      aria-hidden='true'
    >
      <rect x='12' y='22' width='42' height='28' rx='4' fill='currentColor' fillOpacity={0.1} />
      <circle cx='33' cy='36' r='9' fill='currentColor' fillOpacity={0.16} />
      <circle cx='33' cy='36' r='4' fill='currentColor' fillOpacity={0.3} stroke='none' />
      <rect x='54' y='28' width='16' height='16' rx='2' fill='currentColor' fillOpacity={0.12} />
      <rect x='20' y='14' width='16' height='9' rx='2' fill='currentColor' fillOpacity={0.12} />
    </svg>
  );
}

interface CameraWheelProps {
  cap: string;
  glyph: (typeof COLUMNS)[number]['glyph'];
  values: ParamOptionValue[];
  value: ParamOptionValue | undefined;
  unit?: string;
  onSelect: (value: ParamOptionValue) => void;
  prevLabel: string;
  nextLabel: string;
}

/**
 * One carousel column: the up/down chevrons move the selection through the
 * param's catalog values; the centered value renders large with faded
 * neighbours above/below. Clamped at the ends (no wrap).
 * @param root0 - The wheel props.
 * @param root0.cap - The column caption (section header).
 * @param root0.glyph - The glyph kind for the centered value.
 * @param root0.values - The catalog values for this param.
 * @param root0.value - The current selection.
 * @param root0.unit - Optional unit suffix appended to labels (e.g. ` mm`).
 * @param root0.onSelect - Called with the newly selected value.
 * @param root0.prevLabel - The faded label above the centered value.
 * @param root0.nextLabel - The faded label below the centered value.
 * @returns The wheel column.
 */
function CameraWheel({
  cap,
  glyph,
  values,
  value,
  unit,
  onSelect,
  prevLabel,
  nextLabel,
}: CameraWheelProps): React.JSX.Element {
  const idx = Math.max(
    0,
    values.findIndex((v) => v === value),
  );
  /**
   * Shifts the selection by `delta` positions, clamped to the value range.
   * @param delta - Positions to move (−1 up, +1 down).
   */
  const move = (delta: number): void => {
    const next = Math.min(values.length - 1, Math.max(0, idx + delta));
    if (next !== idx) onSelect(values[next]!);
  };
  const nameLabel = value === undefined ? '' : `${value}${unit ?? ''}`;
  return (
    <div className='flex flex-col items-center'>
      <Button
        type='button'
        variant={null}
        size={null}
        // Icon-only, a 24px-tall strip wider than it is tall — the bespoke
        // h-6 / px-3 in className keep the wheel's own proportions.
        aria-label={`${cap} ▲`}
        disabled={idx <= 0}
        onClick={() => move(-1)}
        className='h-6 rounded-content-xs px-3 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30'
      >
        <ChevronUp className='h-4 w-4' aria-hidden='true' />
      </Button>
      <span className='h-[18px] max-w-full truncate text-2xs text-muted-foreground'><bdi>{prevLabel}</bdi></span>
      <div className='my-0.5 flex min-h-[112px] w-full flex-col items-center justify-center gap-2 rounded-content-sm border border-border bg-card px-2 py-3'>
        <span className='text-xs text-muted-foreground'>{cap}</span>
        {/* Fixed-height glyph box so every column's cap sits on the same
            baseline: the focal column's big number is shorter than the SVG
            glyphs, and a content-hugging box would drift its cap up. */}
        <div className='flex h-14 items-center justify-center'>
          <Glyph glyph={glyph} value={value ?? ''} />
        </div>
      </div>
      <span className='h-[18px] max-w-full truncate text-2xs text-muted-foreground'><bdi>{nextLabel}</bdi></span>
      <Button
        type='button'
        variant={null}
        size={null}
        aria-label={`${cap} ▼`}
        disabled={idx >= values.length - 1}
        onClick={() => move(1)}
        className='h-6 rounded-content-xs px-3 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30'
      >
        <ChevronDown className='h-4 w-4' aria-hidden='true' />
      </Button>
      <span className='mt-1.5 min-h-[16px] max-w-full truncate text-center text-xs text-foreground'><bdi>{nameLabel}</bdi></span>
    </div>
  );
}

interface CameraPickerProps {
  /** The current model, whose params define the camera-cluster catalogs. */
  model: ModelEntry;
  /** The current camera-cluster selection (resolved from the model's record). */
  value: CameraValue;
  /** Merge a changed camera param (or the enable gate) into the model's record. */
  onChange: (partial: CameraValue) => void;
}

/**
 * The camera panel (#1788) the params popover opens beside itself (#2254): a
 * header with the master `enable_camera` switch, and four wheels (camera /
 * lens / focal length / aperture) sourced from the active model's catalog
 * enums. Focal length round-trips as a NUMBER (the catalog values are numeric
 * — a string would fail the worker's enum check and silently reset to the
 * default).
 * @param root0 - Component props.
 * @param root0.model - The current model.
 * @param root0.value - The current camera-cluster selection.
 * @param root0.onChange - Merge a changed param into the model's record.
 * @returns The camera panel's content.
 */
export const CameraPicker = React.memo(function CameraPicker({
  model,
  value,
  onChange,
}: CameraPickerProps): React.JSX.Element {
  const t = useTranslation();
  const enabled = value[CAMERA_SWITCH_PARAM] === true;
  const nameId = React.useId();
  return (
    <div>
      <div className='mb-2 flex items-center justify-between'>
        <span id={nameId} className='text-xs text-muted-foreground'>{t('canvas.generatePanel.camera')}</span>
        {/* Only the switch throws it, as in every switch row (ParamToggleRow). */}
        <span className='flex items-center gap-2'>
          <span aria-hidden='true' className='text-xs text-muted-foreground'>
            {enabled ? t('canvas.generatePanel.switchOn') : t('canvas.generatePanel.switchOff')}
          </span>
          <Switch
            aria-labelledby={nameId}
            data-testid='generate-camera-toggle'
            checked={enabled}
            onCheckedChange={(checked) => onChange({ [CAMERA_SWITCH_PARAM]: checked })}
          />
        </span>
      </div>
      <div className='grid grid-cols-4 gap-2.5'>
        {COLUMNS.map((col) => {
          const values = paramValues(model, col.key);
          const current = value[col.key];
          const idx = Math.max(
            0,
            values.findIndex((v) => v === current),
          );
          const unit = col.unit;
          return (
            <CameraWheel
              key={col.key}
              cap={t(`canvas.generatePanel.${col.capKey}`)}
              glyph={col.glyph}
              values={values}
              value={current}
              unit={unit}
              prevLabel={idx > 0 ? `${values[idx - 1]}${unit}` : ''}
              nextLabel={idx < values.length - 1 ? `${values[idx + 1]}${unit}` : ''}
              onSelect={(v) => onChange({ [col.key]: v })}
            />
          );
        })}
      </div>
    </div>
  );
});

/**
 * The four camera settings as the params popover's row reads them while the
 * camera is on: camera · lens · focal length · aperture, in the wheels' order.
 * @param value - The current camera-cluster selection.
 * @returns The settings joined, skipping any the node does not hold.
 */
export function cameraSummary(value: CameraValue): string {
  return COLUMNS.map((col) => {
    const held = value[col.key];
    return held === undefined ? '' : `${held}${col.unit}`;
  })
    .filter((part) => part !== '')
    .join(' · ');
}
