// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 (execution design §12.2, §12.3, §12.6; restore DD locales rows): the remove background, erase and expand copy
 * comes back in every locale as it read before the part 1 split, every translation keeping the placeholders its English
 * message names. The per-step and per-window failure lines, the next-step sentences, the tracking failure lines and the
 * partial-retry buttons stay out: a failed run or tracking shows one task-row reason (`canvas.task.failure.<code>`, five new
 * codes) and a failed tracking retries with `canvas.task.action.retry`. A run on the payer's key adds the Processing
 * sentences the video tool footer and the tracking estimate show on hover.
 */

import { describe, expect, it } from 'vitest';

import { glossaryNoun, LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

/** Each restored key, its English text before the part 1 split (`336dd430d6^`), and the placeholders it takes. */
const RESTORED: readonly (readonly [string, string, readonly string[]])[] = [
  ['canvas.miniTool.video.erase.label', 'Erase', []],
  ['canvas.miniTool.video.expand.label', 'Expand', []],
  ['canvas.miniTool.video.remove-bg.label', 'Remove background', []],
  ['canvas.miniTool.videoUI.expandPrompt', 'Describe what to fill in, or leave it empty to extend the video naturally', []],
  ['canvas.miniTool.videoUI.eraseRange', 'Erase takes a range of {min}–{max} s.', ['min', 'max']],
  ['canvas.miniTool.videoUI.expandTooLong', 'Expand takes videos up to {max} s long.', ['max']],
  ['canvas.miniTool.videoUI.expandTooLarge', 'The expanded video can be at most {max} px on its long side.', ['max']],
  ['canvas.miniTool.videoUI.anchorOutsideRange', 'Mark the selection on a frame inside the range.', []],
  ['canvas.miniTool.videoUI.transparentSource', 'This tool doesn\'t work on videos with transparency.', []],
  ['canvas.miniTool.videoUI.transparentOutput', 'Transparent source stays available for download and downstream tools.', []],
  ['canvas.miniTool.videoUI.trackObject', 'Track selection', []],
  ['canvas.miniTool.videoUI.tracked', 'Tracked', []],
  ['canvas.miniTool.videoUI.trackingActual', 'Used {credits}', ['credits']],
  ['canvas.miniTool.videoUI.trackingEstimate', 'Est. {credits}', ['credits']],
  ['canvas.miniTool.videoUI.trackingPrompt', 'Describe the object to track, or leave empty to track the selection only', []],
  ['canvas.miniTool.videoUI.trackingReview', 'Review tracking', []],
  ['canvas.miniTool.videoUI.trackingStale', 'The selection changed. Track it again.', []],
  ['canvas.miniTool.videoUI.trackingReady', 'Track the selection', []],
  ['canvas.miniTool.videoUI.drawBox', 'Drag to mark an area', []],
  ['canvas.miniTool.videoUI.rectangle', 'Rectangle', []],
  ['canvas.miniTool.videoUI.point', 'Point', []],
  ['canvas.miniTool.videoUI.clearSelection', 'Clear selection', []],
  ['canvas.miniTool.videoUI.rangeStart', 'Start', []],
  ['canvas.miniTool.videoUI.rangeEnd', 'End', []],
  ['canvas.miniTool.videoUI.timeRange', 'Time range', []],
  ['canvas.miniTool.videoUI.playhead', 'Playhead', []],
  ['canvas.miniTool.videoUI.preserveAudio', 'Keep audio', []],
  ['canvas.miniTool.videoUI.resultsReady', 'Results ready', []],
  ['server.mini_tool.eraseRange', 'Erase takes a range of {min}–{max} s.', ['min', 'max']],
  ['server.mini_tool.anchorOutsideRange', 'The frame you selected on is outside the erase range. Select on a frame inside the range.', []],
  ['server.mini_tool.trackingRunning', 'Tracking is still running. Try again when it finishes.', []],
  ['server.mini_tool.trackingStale', 'The tracking no longer matches this selection. Track the selection again.', []],
  ['server.mini_tool.transparentSource', 'This tool doesn\'t work on videos with transparency.', []],
  ['server.mini_tool.expandTooLong', 'Expand takes videos up to {max} s long.', ['max']],
  ['server.mini_tool.expandTooLarge', 'The expanded video can be at most {max} px on its long side. Make the frame smaller.', ['max']],
  ['server.model.input_limit.seconds_max', '{by, select, way {This way} tool {This tool} other {{model}}} takes at most {max, plural, one {# second} other {# seconds}} of {field} per call.', ['model', 'max', 'field']],
  ['server.model.input_limit.seconds_min', '{by, select, way {This way} tool {This tool} other {{model}}} needs at least {min, plural, one {# second} other {# seconds}} of {field} per call.', ['model', 'min', 'field']],
  ['server.model.input_field.video', 'the video', []],
  ['server.model.input_field.audio', 'the audio', []],
];

/** Keys §12.2 and §12.3 keep out: next steps, per-step and per-window lines, tracking failure lines, partial retries. */
const DROPPED = [
  'canvas.miniTool.videoUI.retryTracking',
  'canvas.miniTool.videoUI.retryFailedItems',
  'canvas.miniTool.videoUI.eraseRejectedNext',
  'canvas.miniTool.videoUI.eraseMismatchNext',
  'canvas.miniTool.videoUI.expandRejectedNext',
  'canvas.miniTool.videoUI.failOutputMismatch',
  'canvas.miniTool.videoUI.windowNumber',
  'canvas.miniTool.videoUI.windowStoppedNext',
  'canvas.miniTool.videoUI.stepFail',
  'canvas.miniTool.videoUI.trackingFailure',
] as const;

/**
 * The five new task-row reasons (§12.3) and what each English and zh-CN sentence must name: the cause and the next step
 * that used to be a separate line.
 */
const NEW_REASONS: Readonly<Record<string, { en: readonly RegExp[]; 'zh-CN': readonly string[] }>> = {
  erase_rejected: { en: [/range/i, /selection/i, /run/i], 'zh-CN': ['区间', '选区'] },
  erase_mismatch: { en: [/frames?/i, /range/i, /run/i], 'zh-CN': ['帧', '区间'] },
  expand_rejected: { en: [/expan/i, /descri/i, /run/i], 'zh-CN': ['外扩', '描述'] },
  tracking_empty: { en: [/selection/i, /descri/i, /track/i], 'zh-CN': ['选区', '描述', '跟踪'] },
  tracking_rejected: { en: [/selection/i, /descri/i, /track/i], 'zh-CN': ['选区', '描述', '跟踪'] },
};

/** The restored keys whose word another language spells exactly as English does. */
const SAME_WORD: ReadonlySet<string> = new Set(['fr canvas.miniTool.videoUI.rectangle', 'fr canvas.miniTool.videoUI.point']);

/** The payer-key sentences a video tool footer and the tracking estimate show on hover (§12.6). */
const PROCESSING = ['canvas.generatePanel.usesOwnKeyProcessing', 'canvas.generatePanel.usesStudioKeyProcessing'] as const;

/**
 * Whether a message keeps an ICU placeholder, plain (`{max}`) or formatted (`{max, number}`).
 * @param message - The message.
 * @param name - The placeholder's name.
 * @returns Whether it does.
 */
function keeps(message: string, name: string): boolean {
  return new RegExp(`\\{${name}[,}]`).test(message);
}

describe('restored remove background, erase and expand copy (§12.6)', () => {
  const [, en] = LOCALE_CATALOGS[0];

  it.each(RESTORED.map(([key, text]) => [key, text] as const))('en %s reads as before the split', (key, text) => {
    expect(readPath(en, key)).toBe(text);
  });

  it.each(LOCALE_CATALOGS)('%s has every restored key with its placeholders', (_tag, catalog) => {
    for (const [key, , placeholders] of RESTORED) {
      const message = readPath(catalog, key);
      expect(typeof message, key).toBe('string');
      expect((message as string).trim(), key).not.toBe('');
      for (const name of placeholders) expect(keeps(message as string, name), `${key} {${name}}`).toBe(true);
    }
  });

  it.each(LOCALE_CATALOGS.slice(1))('%s translates every restored key', (tag, catalog) => {
    for (const [key] of RESTORED.filter(([k]) => !SAME_WORD.has(`${tag} ${k}`))) expect(readPath(catalog, key), `${tag} ${key}`).not.toBe(readPath(en, key));
  });

  it.each(LOCALE_CATALOGS)('%s keeps out the dropped failure lines, next steps and partial retries', (_tag, catalog) => {
    for (const key of DROPPED) expect(readPath(catalog, key), key).toBeUndefined();
  });
});

describe('the five new task-row reasons (§12.3)', () => {
  const codes = Object.keys(NEW_REASONS);

  it.each(LOCALE_CATALOGS)('%s has a non-empty sentence for each', (_tag, catalog) => {
    for (const code of codes) {
      const sentence = readPath(catalog, `canvas.task.failure.${code}`);
      expect(typeof sentence, code).toBe('string');
      expect((sentence as string).trim(), code).not.toBe('');
    }
  });

  it.each(LOCALE_CATALOGS.slice(1))('%s translates each', (tag, catalog) => {
    const [, en] = LOCALE_CATALOGS[0];
    for (const code of codes) {
      const key = `canvas.task.failure.${code}`;
      expect(readPath(catalog, key), `${tag} ${code}`).not.toBe(readPath(en, key));
    }
  });

  it.each(LOCALE_CATALOGS)('%s reads each cause differently from every other task-row reason', (_tag, catalog) => {
    const all = readPath(catalog, 'canvas.task.failure') as Record<string, unknown>;
    for (const code of codes) {
      // Without the sentence, `all[code]` is undefined and no other reason holds it: the check below would pass empty.
      expect(typeof all[code], code).toBe('string');
      expect((all[code] as string).trim(), code).not.toBe('');
      const others = Object.entries(all).filter(([other]) => other !== code).map(([, sentence]) => sentence);
      expect(others, code).not.toContain(all[code]);
    }
  });

  it.each(codes)('en %s names the cause and the next step', (code) => {
    const sentence = String(readPath(LOCALE_CATALOGS[0][1], `canvas.task.failure.${code}`));
    for (const word of NEW_REASONS[code]!.en) expect(sentence, String(word)).toMatch(word);
  });

  it.each(codes)('zh-CN %s names the cause and the next step', (code) => {
    const sentence = String(readPath(LOCALE_CATALOGS[1][1], `canvas.task.failure.${code}`));
    for (const word of NEW_REASONS[code]!['zh-CN']) expect(sentence, word).toContain(word);
  });
});

describe('the payer-key Processing sentences (§12.6)', () => {
  it.each(LOCALE_CATALOGS)('%s has both, apart from the describing ones', (_tag, catalog) => {
    for (const key of PROCESSING) {
      const message = readPath(catalog, key);
      expect(typeof message, key).toBe('string');
      expect((message as string).trim(), key).not.toBe('');
    }
    expect(readPath(catalog, PROCESSING[0])).not.toBe(readPath(catalog, 'canvas.generatePanel.usesOwnKey'));
    expect(readPath(catalog, PROCESSING[1])).not.toBe(readPath(catalog, 'canvas.generatePanel.usesStudioKey'));
    expect(readPath(catalog, PROCESSING[0])).not.toBe(readPath(catalog, PROCESSING[1]));
  });

  it.each(LOCALE_CATALOGS)('%s names Studio by its glossary name in the Studio key sentence', (tag, catalog) => {
    expect(String(readPath(catalog, PROCESSING[1]))).toMatch(glossaryNoun(tag, 'studio'));
  });

  it.each(LOCALE_CATALOGS.slice(1))('%s translates both', (tag, catalog) => {
    const [, en] = LOCALE_CATALOGS[0];
    for (const key of PROCESSING) expect(readPath(catalog, key), `${tag} ${key}`).not.toBe(readPath(en, key));
  });

  it('en says the model runs on the key and processing the video takes credits', () => {
    const [, en] = LOCALE_CATALOGS[0];
    const own = String(readPath(en, PROCESSING[0]));
    const studio = String(readPath(en, PROCESSING[1]));
    expect(own).toMatch(/your key/i);
    expect(studio).toMatch(/Studio's key/);
    for (const sentence of [own, studio]) {
      expect(sentence).toMatch(/process/i);
      expect(sentence).toMatch(/video/i);
      expect(sentence).toMatch(/credits/i);
    }
  });
});
