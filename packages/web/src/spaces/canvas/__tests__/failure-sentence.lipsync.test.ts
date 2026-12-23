// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.6 (tools design §2 acceptance item 3; restore DD lip-sync web row "gap: the output
 * node task row names Person N"): a failed lip-sync run's task row says one sentence, and for its three own causes the
 * sentence names the person, so the user knows which dialogue rows to change in the panel:
 * - `lipsync_no_face` (a person has no face anywhere in the range the run uses) names "Person N";
 * - `lipsync_rejected` (the lip-sync model would not take a person's input) names "Person N";
 * - `lipsync_model_failed` (the model could not finish a person's run) names "Person N";
 * - the person is the stored failure's `person` (the frozen plan's `detectionNumber`), handed to
 *   `canvas.task.failure.<code>` as its `person` parameter; a stored failure without one takes the arm that names no
 *   person, and ICU never throws or leaves a placeholder (as `reading ?? 'other'` does);
 * - every language says it without a placeholder or the bare code left over.
 *
 * `failureSentence` is the one home of the row and history sentences (failure-sentence.ts), so this is asserted there.
 */

import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { INTERFACE_LOCALE_CODES, encodeTaskFailure, setLocale, type InterfaceLocale } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

const CODES = ['lipsync_no_face', 'lipsync_rejected', 'lipsync_model_failed'] as const;
const MODEL_CODES = ['lipsync_rejected', 'lipsync_model_failed'] as const;
const LOCALES = INTERFACE_LOCALE_CODES;

/**
 * The stored failure of a lip-sync cause, with the person's number and the model's words when given.
 * @param code - The cause.
 * @param person - The person's number (`detectionNumber`), or none.
 * @param said - The model's own words, or none.
 * @returns What the task row holds.
 */
function stored(code: (typeof CODES)[number], person?: number, said?: string): string {
  return encodeTaskFailure(code, { person, said });
}

/**
 * The translator in a locale.
 * @param locale - The locale.
 * @returns The translator.
 */
function translator(locale: string): ReturnType<typeof useTranslation> {
  setLocale(locale);
  return renderHook(() => useTranslation()).result.current;
}

afterEach(() => setLocale('en'));

describe('a lip-sync failure names the person (§13.6)', () => {
  it.each(CODES)('%s names Person 2 in English', (code) => {
    const sentence = failureSentence(stored(code, 2), translator('en'), 'video');
    expect(sentence).toContain('Person 2');
    expect(sentence).not.toMatch(/lipsync_|\{|\}/);
  });

  it('the no-face sentence and the refused-input sentence differ', () => {
    const t = translator('en');
    expect(failureSentence(stored('lipsync_no_face', 1), t, 'video')).not.toBe(failureSentence(stored('lipsync_rejected', 1), t, 'video'));
  });

  it.each(CODES)('%s without a person says the cause without naming anyone', (code) => {
    const sentence = failureSentence(stored(code), translator('en'), 'video');
    expect(sentence).not.toBe('');
    expect(sentence).not.toMatch(/Person|lipsync_|\{|\}/);
  });

  it.each(CODES)('%s says so in each language, naming the number and leaving no placeholder', (code) => {
    for (const locale of LOCALES) {
      const t = translator(locale);
      const named = failureSentence(stored(code, 3), t, 'video');
      const unnamed = failureSentence(stored(code), t, 'video');
      expect(named, locale).toContain('3');
      expect(named, locale).not.toMatch(/lipsync_|\{|\}/);
      expect(unnamed, locale).not.toMatch(/lipsync_|\{|\}/);
      expect(named, locale).not.toBe(unnamed);
    }
  });

  it('names exactly the stored person for any person number (property)', () => {
    const t = translator('en');
    fc.assert(fc.property(fc.constantFrom(...CODES), fc.integer({ min: 1, max: 99 }), (code, person) => {
      const sentence = failureSentence(stored(code, person), t, 'video');
      expect(sentence).toContain(`Person ${person}`);
      // The number is the person's and no other person's: "Person 1" is not inside "Person 12".
      expect(sentence).not.toMatch(new RegExp(`Person ${person}\\d`));
    }));
  });
});

describe('a lip-sync model\'s own failure says the vendor\'s words', () => {
  const SAID = 'The job failed unexpectedly. Please try again.';

  it.each(MODEL_CODES)('%s names the person and quotes the vendor in each language', (code) => {
    for (const locale of LOCALES) {
      const sentence = failureSentence(stored(code, 2, SAID), translator(locale), 'video');
      expect(sentence, locale).toContain('2');
      expect(sentence, locale).toContain(SAID);
      expect(sentence, locale).not.toMatch(/lipsync_|\{|\}/);
    }
  });

  it.each(MODEL_CODES)('%s keeps the quote in one piece in Arabic, and a right-to-left one in any language (inner#2466)', (code) => {
    expect.soft(pulledApart(failureSentence(stored(code, 2, SAID), translator('ar'), 'video'), [SAID])).toEqual([]);
    expect.soft(pulledApart(failureSentence(stored(code, 2, 'فشلت المهمة'), translator('en'), 'video'), ['فشلت المهمة'])).toEqual([]);
  });

  it.each(MODEL_CODES)('%s quotes nothing in any language when the vendor said nothing', (code) => {
    for (const locale of LOCALES) {
      const t = translator(locale);
      for (const person of [undefined, 1]) {
        const sentence = failureSentence(stored(code, person), t, 'video');
        expect(sentence, locale).not.toMatch(/[“”„"「」«»]|none/);
        expect(sentence.length, locale).toBeLessThan(failureSentence(stored(code, person, SAID), t, 'video').length - SAID.length);
      }
    }
  });

  // The model refuses the person's clip and dialogue audio together, and does not say which one it would not take.
  it('a refusal blames neither input alone and names the next step', () => {
    expect(failureSentence(stored('lipsync_rejected', 2), translator('en'), 'video'))
      .toBe('The model would not take Person 2\'s video or dialogue audio. Change the dialogue audio or the range, then run again.');
  });

  // inner#2403: lip-sync runs on one configured model, so no next step asks the user to choose another.
  it('offers no other model as a next step, in any language', () => {
    const others: Record<InterfaceLocale, string> = {
      en: 'another model', 'zh-CN': '换一个模型', 'zh-TW': '換一個模型', ja: '別のモデル', ko: '다른 모델',
      ru: 'другую модель', uk: 'іншу модель', th: 'โมเดลอื่น',
      es: 'otro modelo', 'pt-BR': 'outro modelo', de: 'anderes Modell', fr: 'autre modèle', ar: 'نموذج آخر', tr: 'başka bir model',
    };
    for (const locale of LOCALES) {
      const t = translator(locale);
      for (const code of MODEL_CODES) {
        for (const person of [undefined, 2]) expect(failureSentence(stored(code, person), t, 'video'), locale).not.toContain(others[locale]);
      }
    }
  });
});
