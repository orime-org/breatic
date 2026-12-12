// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { getActiveLocale, type Locale } from "@shared/i18n/index.js";

/**
 * The words of the model catalog in one language (`locales/model-catalog/<code>.json`,
 * inner#2384). The catalog's yaml holds them in English, which is what the model
 * reads; these are what a screen in that language shows instead.
 */
export interface ModelWords {
  /** A value's or camera command's English name on screen, to its name in this language; shared by every model. */
  readonly values?: Readonly<Record<string, string>>;
  /** A model's name, to its one-line description in this language. */
  readonly descriptions?: Readonly<Record<string, string>>;
  /** `<model>.<param>` of a switch that changes the model, to the hint under it in this language. */
  readonly switchHints?: Readonly<Record<string, string>>;
  /** A voice id, to its description in this language. */
  readonly voices?: Readonly<Record<string, string>>;
}

const words = new Map<Locale, ModelWords>();

/** Params whose values are product names: cameras, lenses and f-stops read the same everywhere. */
const NAMED_AS_WRITTEN_PARAMS: ReadonlySet<string> = new Set(["camera", "lens", "aperture"]);

/** Value names that read the same in every language. */
const KEPT_VALUE_NAMES: ReadonlySet<string> = new Set(["HDR", "SDR", "Webm_vp9"]);

/**
 * Set one language's model catalog words.
 * @param locale - The language.
 * @param table - Its words.
 * @returns Nothing.
 */
export function setModelWords(locale: Locale, table: ModelWords): void {
  words.set(locale, table);
}

/**
 * The words of the active language.
 * @returns Its table, empty when none is set.
 */
function active(): ModelWords {
  return words.get(getActiveLocale()) ?? {};
}

/**
 * Whether a value name reads the same in every language: a name with a digit
 * in it (4K, 1080p, v3.0), a camera, lens or f-stop, or a dynamic range or
 * codec name.
 * @param param - The param the value belongs to.
 * @param name - The value's English name on screen.
 * @returns True when it is shown as written.
 */
export function valueKeepsItsName(param: string, name: string): boolean {
  return /\d/.test(name) || NAMED_AS_WRITTEN_PARAMS.has(param) || KEPT_VALUE_NAMES.has(name);
}

/**
 * A value's or camera command's name in the interface language.
 * @param english - Its English name on screen.
 * @returns The translation, or the English name where none is written.
 */
export function modelValueName(english: string): string {
  return active().values?.[english] ?? english;
}

/**
 * A model's one-line description in the interface language.
 * @param model - The model's name.
 * @param english - Its English description from the catalog.
 * @returns The translation, or the English description where none is written.
 */
export function modelDescriptionText(model: string, english: string): string {
  return active().descriptions?.[model] ?? english;
}

/**
 * The hint under a switch that changes the model, in the interface language.
 * @param model - The model's name.
 * @param param - The switch's param.
 * @param english - Its English hint from the catalog.
 * @returns The translation, or the English hint where none is written.
 */
export function switchHintText(model: string, param: string, english: string): string {
  return active().switchHints?.[`${model}.${param}`] ?? english;
}

/**
 * A voice's description in the interface language.
 * @param voice - The voice id.
 * @param english - Its English description from the catalog.
 * @returns The translation, or the English description where none is written.
 */
export function voiceDescriptionText(voice: string, english: string): string {
  return active().voices?.[voice] ?? english;
}
