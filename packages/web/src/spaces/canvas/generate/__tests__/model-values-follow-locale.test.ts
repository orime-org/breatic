// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { INTERFACE_LOCALE_CODES, modelDescriptionText, modelLabel, modelValueName, setLocale, setLocaleMessages, setModelWords } from '@breatic/shared';
import type { ParamDescriptor } from '@breatic/shared';

import { optionLabel } from '@web/spaces/canvas/generate/model-controls';

const CONFIG = resolve(process.cwd(), '../../config/models');
const LOCALES = resolve(process.cwd(), '../../locales');
const TRANSLATED = INTERFACE_LOCALE_CODES.filter((code) => code !== 'en');

interface YamlModel { name: string; description?: string; params?: Record<string, ParamDescriptor & { fill?: string; value_locales?: unknown }>; camera_commands?: { name: string }[]; variant?: string; voices?: { id: string; description?: string }[] }


/** Params whose values are product names: cameras, lenses and f-stops read the same everywhere. */
const NAMED_AS_WRITTEN_PARAMS: ReadonlySet<string> = new Set(['camera', 'lens', 'aperture']);

/** Value names that read the same in every language: dynamic ranges and codecs. */
const KEPT_VALUE_NAMES: ReadonlySet<string> = new Set(['HDR', 'SDR', 'Webm_vp9']);

/**
 * Whether a value name is shown as written in every language: a name with a
 * digit in it (4K, 1080p, v3.0), a camera, lens or f-stop, or a dynamic range
 * or codec name.
 * @param param - The param the value belongs to.
 * @param name - The value's English name on screen.
 * @returns True when it is shown as written.
 */
function valueKeepsItsName(param: string, name: string): boolean {
  return /\d/.test(name) || NAMED_AS_WRITTEN_PARAMS.has(param) || KEPT_VALUE_NAMES.has(name);
}
/**
 * Every model in the yaml, as written.
 * @returns The models.
 */
function models(): YamlModel[] {
  return readdirSync(CONFIG, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) =>
    readdirSync(resolve(CONFIG, d.name)).filter((f) => f.endsWith('.yaml')).flatMap((f) =>
      ((parse(readFileSync(resolve(CONFIG, d.name, f), 'utf8')) as { models?: YamlModel[] }).models ?? [])));
}

/**
 * Every English value name a panel shows: what optionLabel gives for each value and step, and each camera command.
 * @returns Param name and English name pairs.
 */
function shownValueNames(): [string, string][] {
  return models().flatMap((model) => [
    ...Object.entries(model.params ?? {}).flatMap(([param, spec]) => {
      if (spec.value_locales !== undefined || (spec.fill !== 'panel' && spec.fill !== 'tool')) return [];
      const values = (spec.values ?? []).filter((v): v is string | number => typeof v !== 'boolean');
      return [...values.map((v) => optionLabel({ value_labels: spec.value_labels }, v)), ...Object.values(spec.value_labels ?? {})]
        .map((label): [string, string] => [param, label]);
    }),
    ...(model.camera_commands ?? []).map((command): [string, string] => ['camera_commands', command.name]),
  ]).filter(([param, label]) => /[A-Za-z]/.test(label) && !valueKeepsItsName(param, label)).concat(
    // A variant says what the model does (Image-to-Video, Text-to-3D), so it always reads in the
    // interface language, digits or not (inner#2384).
    models().flatMap((model): [string, string][] => (model.variant === undefined ? [] : [['variant', model.variant]])),
  );
}

/**
 * One translated model catalog.
 * @param lang - Its locale code.
 * @returns Its tables.
 */
function catalog(lang: string): { values?: Record<string, string>; descriptions?: Record<string, string>; switchHints?: Record<string, string>; voices?: Record<string, string> } {
  return JSON.parse(readFileSync(resolve(LOCALES, 'model-catalog', `${lang}.json`), 'utf8')) as never;
}

describe('model value names and descriptions in every interface language (inner#2384)', () => {
  it.each(TRANSLATED)('%s translates every value name a panel shows, and nothing else', (lang) => {
    const names = new Set(shownValueNames().map(([, label]) => label));
    const values = catalog(lang).values ?? {};
    expect([...names].filter((name) => !(values[name] ?? '').trim())).toEqual([]);
    expect(Object.keys(values).filter((name) => !names.has(name))).toEqual([]);
  });

  it.each(TRANSLATED)('%s describes every model', (lang) => {
    const descriptions = catalog(lang).descriptions ?? {};
    expect(models().filter((m) => m.description && !(descriptions[m.name] ?? '').trim()).map((m) => m.name)).toEqual([]);
  });

  it.each(TRANSLATED)('%s has exactly one description per described model, switch hint and described voice', (lang) => {
    const words = catalog(lang);
    const all = models();
    const expected = {
      descriptions: all.filter((m) => m.description).map((m) => m.name),
      switchHints: all.flatMap((m) => Object.entries(m.params ?? {}).filter(([param, spec]) => spec.switches_model === true && spec.description && param !== 'relaxed_moderation').map(([param]) => `${m.name}.${param}`)),
      voices: all.flatMap((m) => (m.voices ?? []).filter((v) => v.description).map((v) => v.id)),
    };
    for (const table of ['descriptions', 'switchHints', 'voices'] as const) {
      const have = words[table] ?? {};
      expect(Object.keys(have).sort(), table).toEqual([...new Set(expected[table])].sort());
      expect(Object.values(have).filter((v) => !v.trim()), table).toEqual([]);
    }
  });

  describe('as the screen shows them', () => {
    beforeEach(() => {
      setLocaleMessages('zh-CN', JSON.parse(readFileSync(resolve(LOCALES, 'zh-CN.json'), 'utf8')) as Record<string, unknown>);
      setModelWords('zh-CN', catalog('zh-CN'));
      setLocale('zh-CN');
    });
    afterEach(() => { setLocale('en'); });

    it('names a value, a labelled step and a camera command in the interface language', () => {
      expect(optionLabel({}, 'high')).not.toMatch(/[A-Za-z]/);
      expect(optionLabel({ value_labels: { '1': 'Medium shot' } }, 1)).not.toMatch(/[A-Za-z]/);
      expect(modelValueName('Pan left')).not.toMatch(/[A-Za-z]/);
    });

    it('keeps a name that reads the same everywhere', () => {
      expect(optionLabel({ value_labels: { '4k': '4K' } }, '4k')).toBe('4K');
    });

    it('describes a model in the interface language', () => {
      const one = models().find((m) => m.description);
      expect(modelDescriptionText(one?.name ?? '', one?.description ?? '')).not.toBe(one?.description);
    });
  });

  it('names a model by its variant in the interface language where two models share a name', () => {
    setLocaleMessages('zh-CN', {});
    setLocale('zh-CN');
    setModelWords('zh-CN', catalog('zh-CN') as never);
    const a = { display_name: 'Kling 2.6', variant: 'Image-to-Video' };
    const b = { display_name: 'Kling 2.6', variant: 'Text-to-Video' };
    expect(modelLabel(a, [a, b])).not.toContain('Image-to-Video');
  });
});

