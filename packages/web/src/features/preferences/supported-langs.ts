// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getLocale, INTERFACE_LOCALE_CODES, t, type InterfaceLocale, type Locale } from '@breatic/shared';

import { usersApi } from '@web/data/api/users';
import { changeLocale, type LocaleSwitch } from '@web/i18n/locale-bootstrap';
import { toast } from '@web/lib/toast';
import { useTranslation } from '@web/i18n/use-translation';
import { useCurrentUserStore } from '@web/stores/current-user';

export interface SupportedLang {
  code: Locale;
  glyph: string;
  nativeName: string;
}

/** How each language shows in a switcher: its glyph and its name in its own script. */
const LANGUAGE_NAMES: Record<InterfaceLocale, Omit<SupportedLang, 'code'>> = {
  en: { glyph: 'EN', nativeName: 'English' },
  'zh-CN': { glyph: '中', nativeName: '简体中文' },
  'zh-TW': { glyph: '繁', nativeName: '繁體中文' },
  ja: { glyph: '日', nativeName: '日本語' },
  ko: { glyph: '한', nativeName: '한국어' },
  es: { glyph: 'ES', nativeName: 'Español' },
  'pt-BR': { glyph: 'PT', nativeName: 'Português (Brasil)' },
  de: { glyph: 'DE', nativeName: 'Deutsch' },
  fr: { glyph: 'FR', nativeName: 'Français' },
  ar: { glyph: 'ع', nativeName: 'العربية' },
  ru: { glyph: 'РУ', nativeName: 'Русский' },
  uk: { glyph: 'УК', nativeName: 'Українська' },
  tr: { glyph: 'TR', nativeName: 'Türkçe' },
  th: { glyph: 'ไทย', nativeName: 'ไทย' },
};

/**
 * The locales every language switcher offers (project + studio share
 * this list). Each `nativeName` is written in its own script so the
 * option reads correctly to a speaker of that language regardless of
 * the active UI locale; these are constant product data, intentionally
 * NOT localized (hence this file's entry in the no-cjk check's allowlist).
 */
export const SUPPORTED_LANGS: SupportedLang[] = INTERFACE_LOCALE_CODES.map((code) => ({ code, ...LANGUAGE_NAMES[code] }));

/**
 * Resolve the language descriptor for a locale, falling back to English.
 * @param code - Active locale to look up.
 * @returns the matching language entry, or the English entry when none matches.
 */
export function langFor(code: Locale): SupportedLang {
  return (
    SUPPORTED_LANGS.find((l) => l.code === code) ??
    SUPPORTED_LANGS.find((l) => l.code === 'en') ??
    SUPPORTED_LANGS[0]
  );
}

export interface UseLocaleSwitch {
  locale: Locale;
  setLocale: (code: Locale) => Promise<LocaleSwitch>;
  langs: SupportedLang[];
}

/**
 * Switch the interface language and, when someone is signed in, record it on
 * the account. The interface switches once the language's strings are on the
 * page (at once when they already are) and the choice is kept on this device;
 * only then does the account write run, behind it, and when it fails the
 * user is told the choice was not saved to the account. A visitor on a
 * sign-in page has no account to write to, so their choice stays on the
 * device only.
 * @param code - The locale the user picked.
 * @returns How the switch ended, as `changeLocale` reports it.
 */
async function switchLocale(code: Locale): Promise<LocaleSwitch> {
  const result = await changeLocale(code);
  if (result !== 'switched' || useCurrentUserStore.getState().user === null) return result;
  usersApi.setLocale(code).catch(() => {
    toast.error(t('chrome.languageNotSaved'));
  });
  return result;
}

/**
 * Shared locale-switch hook used by every language switcher (project +
 * studio). The i18n engine is the single source of truth — there is no
 * Zustand mirror (see
 * `.claude/skills/react-state-traps/SKILL.md#do-not-mirror-engine-state-in-zustand`).
 * Subscribes via `useTranslation()` so the caller re-renders when the
 * locale changes through any code path.
 * @returns the active locale, a setter, and the selectable locale list.
 */
export function useLocaleSwitch(): UseLocaleSwitch {
  useTranslation(); // subscribe so the trigger re-renders on locale change
  return {
    locale: getLocale(),
    setLocale: switchLocale,
    langs: SUPPORTED_LANGS,
  };
}
