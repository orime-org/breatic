// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The audio modes the panel's mode picker offers, in display order.
 *
 * Each `value` is the string the models spell in their yaml `mode` field:
 * availability is decided by matching the two, so a mode named anything else
 * is filtered out and never reaches the picker.
 *
 * The list grows one entry per slice, and the modes it will hold live in two
 * catalog buckets — text to speech and voice cloning in `tts`, sound effects
 * and music in `audio` — which is why the panel reads both
 * (`modality-buckets`).
 *
 * Labels are English only, never localized (user 2026-07-10 item 15): these
 * are product mode names in the do-not-translate spirit of the DNT glossary,
 * so they read identically across all locales.
 */

import type { ModelEntry } from '@breatic/shared';

import type { AudioSlot } from '@web/spaces/canvas/generate/audio-slots';
import type { ModeOption } from '@web/spaces/canvas/generate/ModeToggle';

/** An audio mode and what its prompt box asks for. */
export interface AudioModeOption extends ModeOption {
  /**
   * The i18n key for what the prompt box asks for under this mode.
   *
   * It rides on the mode rather than being chosen in the container so that a
   * mode added later cannot reach the picker without one — a single panel-wide
   * string told someone writing a sound effect to write lines to speak.
   */
  placeholderKey: string;
  /**
   * The i18n key naming the prompt box, on a mode whose box asks for
   * something other than the plain prompt every mode starts from. It rides on
   * the mode for the same reason the placeholder does: a music mode asks for
   * a style brief whichever of its models is picked, including one that takes
   * no lyrics and so shows no second box (user 2026-09-06).
   */
  promptLabelKey?: string;
  /**
   * Every place a run under this mode can collect a source, in toolbar order.
   * A model draws the ones it declares (#2156, design §6); one param can be a
   * different place in different modes — `audio` is the voice sample here
   * and the song to cover there.
   */
  slots: readonly AudioSlot[];
}

/** The audio modes offered so far. */
export const AUDIO_MODE_OPTIONS: ReadonlyArray<AudioModeOption> = [
  {
    value: 'tts',
    label: 'Text to Speech',
    testId: 'generate-audio-mode-tts',
    slots: [],
    placeholderKey: 'canvas.generatePanel.audioPromptPlaceholder',
  },
  {
    value: 'voice_clone',
    label: 'Voice Cloning',
    testId: 'generate-audio-mode-voice-clone',
    slots: ['refAudio'],
    // The same words as text to speech: both ask for lines to be spoken, and
    // the difference between them is whose voice speaks them.
    placeholderKey: 'canvas.generatePanel.audioPromptPlaceholder',
  },
  {
    value: 'sfx',
    label: 'Sound Effects',
    testId: 'generate-audio-mode-sfx',
    slots: ['soundVideo'],
    placeholderKey: 'canvas.generatePanel.sfxPromptPlaceholder',
  },
  {
    value: 't2m',
    label: 'Text to Music',
    testId: 'generate-audio-mode-t2m',
    slots: ['moodImage'],
    // A style brief, not lines to speak — the words go in the lyrics box.
    placeholderKey: 'canvas.generatePanel.musicPromptPlaceholder',
    promptLabelKey: 'canvas.generatePanel.musicStyleLabel',
  },
  {
    value: 'a2m',
    label: 'Reference to Music',
    testId: 'generate-audio-mode-a2m',
    slots: ['musicSong', 'coverSong', 'musicMelody', 'musicVocal', 'soundVideo'],
    placeholderKey: 'canvas.generatePanel.musicPromptPlaceholder',
    promptLabelKey: 'canvas.generatePanel.musicStyleLabel',
  },
];

/** What a mode this panel does not offer collects and asks for: nothing. */
const NOT_OURS: AudioModeOption = {
  value: '',
  label: '',
  testId: 'generate-audio-mode-none',
  slots: [],
  placeholderKey: 'canvas.generatePanel.audioPromptPlaceholder',
};

/**
 * The i18n key naming the prompt box: the model's own when its prompt asks for something other than the mode's brief
 * (inner#2370), else the mode's.
 * @param option - The active mode's option.
 * @param entry - The active model.
 * @returns The key, or undefined for a box with no name.
 */
export function promptLabelKeyOf(option: AudioModeOption, entry: Pick<ModelEntry, 'prompt_label'> | undefined): string | undefined {
  return entry?.prompt_label === undefined ? option.promptLabelKey : `canvas.generatePanel.promptLabel.${entry.prompt_label}`;
}

/**
 * The option behind a mode string.
 *
 * One lookup for every field rather than one function per field: the node's
 * `mode` is shared with the other panels, so it can hold a value this one
 * never shows, and each caller would otherwise repeat the same `find` and the
 * same answer for that case. What comes back for a mode this panel does not
 * offer collects nothing and asks for nothing, which is what a panel showing
 * no such mode should do.
 * @param mode - The active mode.
 * @returns Its option, or a collects-nothing stand-in.
 */
export function audioModeOption(mode: string): AudioModeOption {
  return AUDIO_MODE_OPTIONS.find((o) => o.value === mode) ?? NOT_OURS;
}
