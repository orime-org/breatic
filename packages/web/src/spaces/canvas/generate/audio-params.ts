// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which generation parameters the audio panel offers, and what each one looks
 * like (#1960).
 *
 * A model states its own: ElevenLabs takes stability and similarity, MiniMax
 * takes speed and volume, and a sound-effect model takes a clip length. The
 * worker sends each under the name its catalog entry maps it to.
 *
 * The table below is the list of params this panel knows how to SHOW: a
 * parameter needs a human label, and a label has to be written by a human —
 * so a param nobody has named yet renders nothing rather than putting its
 * internal catalog name on screen. The table is also the whole rule: the label
 * key, the way its value reads, and nothing else decides what appears.
 */

import type { ModelEntry, ParamDescriptor } from '@breatic/shared';

import { formatDecimal } from '@web/lib/format-decimal';
import { rangeStops } from '@web/spaces/canvas/generate/model-controls';

/** The control a parameter's declaration calls for. */
export type AudioParamControl =
  | {
    name: string;
    labelKey: string;
    /** A short list of named stops — the model states `values`. */
    kind: 'choice';
    options: readonly number[];
  }
  | {
    name: string;
    labelKey: string;
    /** A continuous range — the model states bounds and an increment. */
    kind: 'range';
    min: number;
    max: number;
    step: number;
    /**
     * Positions on this range that the vendor gave a name, in ascending order.
     *
     * Absent on a range whose numbers speak for themselves. Present on one
     * where they do not: nothing about 0.50 says what it will sound like, and
     * the vendor describes exactly three points on that scale.
     */
    stops?: readonly { value: number; label: string }[];
  };

/** The app's translator, as `useTranslation` hands it over. */
type Translate = (
  key: string,
  params?: Record<string, string | number | Date>,
) => string;

/** How one parameter is named and read, for the params this panel shows. */
interface AudioParamSpec {
  labelKey: string;
  /** Renders a value for display — the unit belongs to the number. */
  format: (value: number, t: Translate) => string;
}

/**
 * Every param this panel knows how to draw, by the name a model declares.
 *
 * Exported so the catalog test can walk it: each entry carries the
 * translation keys the panel prints, and a hand-written list of them in the
 * test would not grow with a param added here — the panel would print the raw
 * key at whichever locale forgot it, with nothing failing to compile.
 */
export const PARAMS: Readonly<Record<string, AudioParamSpec>> = {
  stability: {
    labelKey: 'canvas.generatePanel.voiceStability',
    format: (v) => formatDecimal(v, 2, 2),
  },
  similarity: {
    labelKey: 'canvas.generatePanel.voiceSimilarity',
    format: (v) => formatDecimal(v, 2, 2),
  },
  speed: {
    labelKey: 'canvas.generatePanel.voiceSpeed',
    // A multiplier, and `x` reads as one in every locale we ship.
    format: (v) => `${formatDecimal(v, 2, 2)}x`,
  },
  volume: {
    labelKey: 'canvas.generatePanel.voiceVolume',
    // A gain multiplier, 1 being unchanged (minimax/speech-2.8-hd).
    format: (v) => `${formatDecimal(v, 2, 2)}x`,
  },
  duration: {
    labelKey: 'canvas.generatePanel.sfxDuration',
    // Seconds is a word in most catalogs, so it goes through the
    // translator; the `x` above is translated nowhere, which is what makes it a
    // symbol. The key is this panel's own: a
    // sound effect's length and a video's generated length read alike today
    // and are separate quantities, so wording either later leaves the other
    // alone (user 2026-09-05).
    format: (v, t) => t('canvas.generatePanel.sfxDurationSeconds', { n: formatDecimal(v) }),
  },
};

/**
 * The control one descriptor calls for, or null when it calls for none.
 *
 * `values` wins over bounds, the same precedence `paramValues` uses: a list is
 * the more precise statement, and a param stating both means the list. Bounds
 * without a step are refused rather than given a step of our choosing — how
 * finely a value may be set is the model's statement, and inventing one would
 * offer stops the vendor never described.
 * @param name - The catalog param name.
 * @param spec - How this panel names and reads that param.
 * @param descriptor - The model's own declaration.
 * @returns The control, or null when the declaration cannot drive one.
 */
function controlFor(
  name: string,
  spec: AudioParamSpec,
  descriptor: ParamDescriptor,
): AudioParamControl | null {
  if (descriptor.values) {
    const options = descriptor.values.filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    );
    return options.length > 0
      ? { name, labelKey: spec.labelKey, kind: 'choice', options }
      : null;
  }
  const { min, max, step } = descriptor;
  if (typeof min !== 'number' || typeof max !== 'number' || typeof step !== 'number') {
    return null;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step)) {
    return null;
  }
  // A step of zero or one that runs backwards leaves a control with no reachable
  // stop, and an empty range leaves it with exactly one.
  if (step <= 0 || max <= min) return null;
  // The positions the model names in its value_labels.
  const stops = rangeStops(descriptor);
  return {
    name,
    labelKey: spec.labelKey,
    kind: 'range',
    min,
    max,
    step,
    ...(stops.length > 0 ? { stops } : {}),
  };
}

/**
 * The controls this model's declarations call for, in the table's order.
 *
 * Order comes from the table rather than from the model so that two models
 * declaring the same pair present it the same way round.
 * @param model - The model the panel currently has selected.
 * @returns One control per param the model declares and this panel can show.
 */
export function audioParamControls(model: ModelEntry): AudioParamControl[] {
  const out: AudioParamControl[] = [];
  for (const [name, spec] of Object.entries(PARAMS)) {
    const descriptor = model.params?.[name];
    if (!descriptor) continue;
    const control = controlFor(name, spec, descriptor);
    if (control) out.push(control);
  }
  return out;
}

/**
 * A value as the user reads it, in that parameter's own unit.
 * @param name - The catalog param name.
 * @param value - The current value.
 * @param t - The app's translator, for units that are words in some locale.
 * @returns The display string; the bare value when the param is unknown.
 */
export function formatAudioParam(
  name: string,
  value: number,
  t: Translate,
): string {
  const spec = PARAMS[name];
  return spec ? spec.format(value, t) : String(value);
}
