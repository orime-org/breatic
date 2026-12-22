// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * English is bundled into the entry; every other language is downloaded as
 * its own chunk at startup or on a switch (breatic#1374).
 *
 * Each case starts from a fresh module registry, so `@breatic/shared`, the
 * bootstrap module and the mocked chunks are imported together and share one
 * engine. The engine is then reset to English alone, which is what a user
 * has before any other locale's chunk arrives. A chunk waits on the gate a
 * case sets for it, set only after the bootstrap module has loaded so that
 * module load never waits on a gate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SharedModule from '@breatic/shared';
import en from '@locales/en.json';
import type * as BootstrapModule from '@web/i18n/locale-bootstrap';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';
import { INTERFACE_LOCALE_CODES } from '@breatic/shared';

const h = vi.hoisted(() => ({
  captureException: vi.fn(),
  /** The locales a case has written right to left, whichever the list says are. */
  rightToLeft: new Set<string>(),
}));

vi.mock('@sentry/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/react')>()),
  captureException: h.captureException,
}));

/** The locales downloaded as chunks of their own. */
const DOWNLOADED = INTERFACE_LOCALE_CODES.filter((code) => code !== 'en');

/** What a chunk download waits on before it hands its catalog over. */
type ChunkWait = () => Promise<void>;
const gates = new Map<string, ChunkWait>();

type Shared = typeof SharedModule;
type Bootstrap = typeof BootstrapModule;

const STORAGE_KEY = 'breatic.locale';

let shared: Shared;
let boot: Bootstrap;

interface Gate {
  open: () => void;
  fail: (error: Error) => void;
}

/**
 * Hold a locale's chunk download until the case opens or fails it.
 * @param locale - The locale whose chunk waits.
 * @returns Handles that let the download finish or reject.
 */
function hold(locale: string): Gate {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  gates.set(locale, () => promise);
  return { open, fail };
}

/**
 * Make a locale's chunk download reject.
 * @param locale - The locale whose chunk fails.
 * @param error - The rejection.
 */
function failChunk(locale: string, error: Error): void {
  gates.set(locale, () => Promise.reject(error));
}

beforeEach(async () => {
  vi.resetModules();
  gates.clear();
  // Registered per case, after the registry reset: a hoisted `vi.mock` hands
  // every case the one module its factory produced first.
  for (const locale of DOWNLOADED) {
    vi.doMock(`@locales/${locale}.json`, async (importOriginal) => {
      await gates.get(locale)?.();
      return { ...(await importOriginal<Record<string, unknown>>()) };
    });
  }
  vi.doMock('@breatic/shared', async (importOriginal) => ({
    ...(await importOriginal<Shared>()),
    directionOf: (locale: string) => (h.rightToLeft.has(locale) ? 'rtl' : 'ltr'),
  }));
  h.rightToLeft.clear();
  h.captureException.mockClear();
  window.localStorage.clear();
  shared = await import('@breatic/shared');
  boot = await import('@web/i18n/locale-bootstrap');
  shared.resetLocales();
  shared.setLocaleMessages('en', en as Record<string, unknown>);
  shared.setLocale('en');
});

afterEach(() => {
  // The shared teardown imports modules after this hook; no chunk it reaches
  // may still be held or failing.
  gates.clear();
  shared.resetLocales();
});

describe('bootstrapLocale', () => {
  it('waits for the stored locale to download before switching to it', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    const ja = hold('ja');

    const started = boot.bootstrapLocale();
    expect(shared.getLocale()).toBe('en');

    ja.open();
    await started;
    expect(shared.getLocale()).toBe('ja');
    expect(shared.getAvailableLocales()).toContain('ja');
  });

  it('shows English, keeps the stored choice and reports once when the chunk fails', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    const error = new Error('chunk download failed');
    failChunk('ja', error);

    await boot.bootstrapLocale();

    expect(shared.getLocale()).toBe('en');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('ja');
    expect(h.captureException).toHaveBeenCalledTimes(1);
    expect(h.captureException).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tags: expect.objectContaining({ error_boundary: 'locale-chunk' }) }),
    );
  });
});

// inner#2466 design 3.3: a first visit opens in the first language the browser
// lists that the interface has, matched as the server matches Accept-Language.
describe('the language of a first visit', () => {
  /**
   * Make the browser prefer these languages.
   * @param languages - What `navigator.languages` reports, most wanted first.
   */
  function browserPrefers(languages: readonly string[]): void {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the interface languages, in their order', () => {
    expect(boot.getSupportedLocales()).toEqual(shared.INTERFACE_LOCALE_CODES);
  });

  it.each([
    ['ko-KR', 'ko'],
    ['ja-JP', 'ja'],
    ['en-GB', 'en'],
    ['zh-HK', 'zh-TW'],
    ['zh-MO', 'zh-TW'],
    ['zh-Hant', 'zh-TW'],
    ['zh-Hant-HK', 'zh-TW'],
    ['zh-Hans-HK', 'zh-CN'],
    ['zh', 'zh-CN'],
    ['KO', 'ko'],
    ['ZH-tw', 'zh-TW'],
    ['ru-RU', 'ru'],
    ['uk-UA', 'uk'],
    ['th-TH', 'th'],
    ['es-MX', 'es'],
    ['pt-PT', 'pt-BR'],
    ['de-AT', 'de'],
    ['fr-CA', 'fr'],
    ['ar-EG', 'ar'],
    ['tr-TR', 'tr'],
  ])('opens for a browser set to %s in %s', async (preferred, locale) => {
    browserPrefers([preferred]);

    await boot.bootstrapLocale();

    expect(shared.getLocale()).toBe(locale);
  });

  it.each([
    [['ko-KR', 'ja', 'en'], 'ko'],
    [['zh-Hant', 'zh-CN'], 'zh-TW'],
    [['nl', 'sv-SE', 'ja-JP', 'en'], 'ja'],
    // Konkani is not Korean.
    [['kok-IN', 'ja'], 'ja'],
  ])('walks %j in order and opens in %s', async (preferred, locale) => {
    browserPrefers(preferred);

    await boot.bootstrapLocale();

    expect(shared.getLocale()).toBe(locale);
  });

  it('opens in English when no preferred language is an interface language', async () => {
    browserPrefers(['nl', 'kok', '']);

    await boot.bootstrapLocale();

    expect(shared.getLocale()).toBe('en');
  });

  it('opens in the stored choice whatever the browser prefers', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    browserPrefers(['ko-KR', 'ko']);

    await boot.bootstrapLocale();

    expect(shared.getLocale()).toBe('ja');
  });
});

describe('changeLocale', () => {
  it('switches a registered locale at once and downloads nothing', async () => {
    shared.setLocaleMessages('ko', {});
    const chunk = vi.fn(() => Promise.resolve());
    gates.set('ko', chunk);

    const result = boot.changeLocale('ko');
    expect(shared.getLocale()).toBe('ko');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('ko');

    expect(await result).toBe('switched');
    expect(chunk).not.toHaveBeenCalled();
  });

  it('downloads a locale not registered yet, then switches and remembers it', async () => {
    const ja = hold('ja');

    const result = boot.changeLocale('ja');
    expect(shared.getLocale()).toBe('en');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    ja.open();
    expect(await result).toBe('switched');
    expect(shared.getLocale()).toBe('ja');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('ja');
    expect(shared.getAvailableLocales()).toContain('ja');
  });

  it('keeps the last request when an earlier download lands after it', async () => {
    const ja = hold('ja');
    const ko = hold('ko');

    const first = boot.changeLocale('ja');
    const second = boot.changeLocale('ko');

    ko.open();
    expect(await second).toBe('switched');
    expect(shared.getLocale()).toBe('ko');

    ja.open();
    expect(await first).toBe('superseded');
    expect(shared.getLocale()).toBe('ko');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('ko');
  });

  it('stays on English when English is picked while another locale downloads', async () => {
    const ja = hold('ja');

    const first = boot.changeLocale('ja');
    expect(await boot.changeLocale('en')).toBe('switched');

    ja.open();
    expect(await first).toBe('superseded');
    expect(shared.getLocale()).toBe('en');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('en');
  });

  it('leaves the language and the stored choice alone when the download fails', async () => {
    shared.setLocaleMessages('ko', {});
    await boot.changeLocale('ko');
    failChunk('ja', new Error('chunk download failed'));

    expect(await boot.changeLocale('ja')).toBe('failed');
    expect(shared.getLocale()).toBe('ko');
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('ko');
    expect(h.captureException).toHaveBeenCalledTimes(1);
  });
});

/** What the build hands the bootstrap: each locale's wording of the keys every locale needs. */
declare const __EVERY_LOCALE_MESSAGES__: Record<string, unknown>;

describe('__EVERY_LOCALE_MESSAGES__', () => {
  it('holds the reference wording of every locale, as each locale file writes it', () => {
    const expected = Object.fromEntries(
      LOCALE_CATALOGS.map(([tag, catalog]) => [
        tag,
        { 'canvas.promptMark.reference': readPath(catalog, 'canvas.promptMark.reference') },
      ]),
    );
    expect(__EVERY_LOCALE_MESSAGES__).toEqual(expected);
  });
});

// inner#1737, inner#960: the page declares the interface language, so the
// browser breaks lines, picks fonts and offers translation by it. `<html>`
// starts each case on a value no locale has, so an assertion cannot pass on
// the attribute index.html writes.
describe('the page language (inner#1737 test spec LB-01 to LB-06)', () => {
  beforeEach(() => {
    document.documentElement.lang = 'xx';
  });

  it.each(INTERFACE_LOCALE_CODES)('LB-01 bootstrap declares the stored locale %s on <html>', async (locale) => {
    window.localStorage.setItem(STORAGE_KEY, locale);

    await boot.bootstrapLocale();

    expect(document.documentElement.lang).toBe(locale);
  });

  it('LB-02 bootstrap declares English when the stored locale fails to download', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    failChunk('ja', new Error('chunk download failed'));

    await boot.bootstrapLocale();

    expect(document.documentElement.lang).toBe('en');
  });

  it('LB-03 a switch that lands declares the new locale', async () => {
    await boot.bootstrapLocale();

    await expect(boot.changeLocale('ja')).resolves.toBe('switched');

    expect(document.documentElement.lang).toBe('ja');
  });

  it('LB-04 a switch whose download fails leaves the page language alone', async () => {
    await boot.bootstrapLocale();
    failChunk('ja', new Error('chunk download failed'));

    await expect(boot.changeLocale('ja')).resolves.toBe('failed');

    expect(document.documentElement.lang).toBe('en');
  });

  it('LB-05 an unsupported locale leaves the page language alone', async () => {
    await boot.bootstrapLocale();

    await expect(boot.changeLocale('nl' as never)).resolves.toBe('failed');

    expect(document.documentElement.lang).toBe('en');
  });

  it('LB-06 a switch superseded by a later one leaves the later language', async () => {
    await boot.bootstrapLocale();
    const ja = hold('ja');

    const first = boot.changeLocale('ja');
    await expect(boot.changeLocale('en')).resolves.toBe('switched');
    ja.open();

    await expect(first).resolves.toBe('superseded');
    expect(document.documentElement.lang).toBe('en');
  });
});

// inner#2466 design 5.1: the page declares its text direction with its
// language, or an Arabic interface lays out left to right. `<html>` starts
// each case on a value neither direction has, as above.
describe('the page direction', () => {
  beforeEach(() => {
    document.documentElement.lang = 'xx';
    document.documentElement.setAttribute('dir', 'xx');
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  /**
   * What the page declares about its text.
   * @returns The language and the direction on `<html>`.
   */
  function declared(): readonly [string | null, string | null] {
    return [document.documentElement.getAttribute('lang'), document.documentElement.getAttribute('dir')];
  }

  it.each([
    ['ja', 'rtl'],
    ['ko', 'ltr'],
  ] as const)('startup in %s declares %s', async (locale, dir) => {
    h.rightToLeft.add('ja');
    window.localStorage.setItem(STORAGE_KEY, locale);

    await boot.bootstrapLocale();

    expect(declared()).toEqual([locale, dir]);
  });

  it('startup declares left to right when a right-to-left language fails to download', async () => {
    h.rightToLeft.add('ja');
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    failChunk('ja', new Error('chunk download failed'));

    await boot.bootstrapLocale();

    expect(declared()).toEqual(['en', 'ltr']);
  });

  it('every switch turns the page over, to right to left and back', async () => {
    h.rightToLeft.add('ja');
    await boot.bootstrapLocale();
    expect(declared()).toEqual(['en', 'ltr']);

    await expect(boot.changeLocale('ja')).resolves.toBe('switched');
    expect(declared()).toEqual(['ja', 'rtl']);

    await expect(boot.changeLocale('ko')).resolves.toBe('switched');
    expect(declared()).toEqual(['ko', 'ltr']);

    await expect(boot.changeLocale('ja')).resolves.toBe('switched');
    expect(declared()).toEqual(['ja', 'rtl']);
  });

  it('the page keeps its direction until the new language has downloaded', async () => {
    h.rightToLeft.add('ja');
    await boot.bootstrapLocale();
    const ja = hold('ja');

    const switching = boot.changeLocale('ja');
    expect(declared()).toEqual(['en', 'ltr']);

    ja.open();
    await switching;
    expect(declared()).toEqual(['ja', 'rtl']);
  });

  it('a switch that fails leaves the page right to left', async () => {
    h.rightToLeft.add('ja');
    window.localStorage.setItem(STORAGE_KEY, 'ja');
    await boot.bootstrapLocale();
    failChunk('ko', new Error('chunk download failed'));

    await expect(boot.changeLocale('ko')).resolves.toBe('failed');

    expect(declared()).toEqual(['ja', 'rtl']);
  });

  it('a switch superseded by a later one leaves the later direction', async () => {
    h.rightToLeft.add('ja');
    await boot.bootstrapLocale();
    const ja = hold('ja');

    const first = boot.changeLocale('ja');
    await expect(boot.changeLocale('ko')).resolves.toBe('switched');
    ja.open();

    await expect(first).resolves.toBe('superseded');
    expect(declared()).toEqual(['ko', 'ltr']);
  });
});
