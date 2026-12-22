// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetLocales, setLocale, setLocaleMessages, t } from '@breatic/shared';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

/** How the catalogs name a project role (inner#2291, inner#2384). */
describe('project role names', () => {
  beforeEach(() => {
    resetLocales();
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      setLocaleMessages(locale, catalog);
    }
    setLocale('en');
  });

  afterEach(() => {
    setLocale('en');
  });

  /**
   * The bell's "Joined as …" subtitle names the role as the product noun in English too, as its Maintainer and Guest
   * siblings already do (inner#2291 A10): never the lowercase word.
   */
  const EN_ROLE_SUBTITLES: ReadonlyArray<readonly [key: string, value: string]> = [
    ['notifications.subtitle.invitedAsMaintainer', 'Joined as a Maintainer'],
    ['notifications.subtitle.invitedAsGuest', 'Joined as a Guest'],
    ['notifications.subtitle.invitedAsEditor', 'Joined as an Editor'],
    ['notifications.subtitle.invitedAsCommenter', 'Joined as a Commenter'],
    ['notifications.subtitle.invitedAsViewer', 'Joined as a Viewer'],
  ];

  describe('English role subtitles name the role as the product noun', () => {
    for (const [key, value] of EN_ROLE_SUBTITLES) {
      it(`en: ${key} → "${value}"`, () => {
        setLocale('en');
        expect(t(key)).toBe(value);
        expect(t(key)).not.toMatch(/\b(editor|commenter|viewer|maintainer|guest)\b/);
      });
    }
  });

  /**
   * The left menu's disabled comment tool names the role a Viewer lacks, Commenter (inner#2291 R4-4). It is the
   * same sentence as `menu.disabledTooltip` with the role swapped, each role named as the catalog names it (inner#2384);
   * inside a sentence a language may write the role in lower case and add a case ending to it, and French shortens the
   * "de" before a role that starts with a vowel.
   */
  describe('the disabled comment tool tooltip names the Commenter role as the catalog does', () => {
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      it(`${locale}: menu.commentDisabledTooltip is menu.disabledTooltip with the Commenter role for the Editor role`, () => {
        const written = (key: string): string => (readPath(catalog, key) as string).toLocaleLowerCase(locale).replace(/(?<!\p{L})d’/gu, 'de ');
        expect(written('menu.disabledTooltip')).toContain(written('role.editor'));
        expect(written('menu.commentDisabledTooltip')).toBe(written('menu.disabledTooltip').replace(written('role.editor'), written('role.commenter')));
      });
    }
  });

  /**
   * Every English reference to a project role is the frozen product noun, capitalised: Owner, Editor, Commenter,
   * Viewer (inner#2291 R3-3), as `decision.body` ("as an Editor"), `server.mail.role_upgrade.lead` ("become Editor")
   * and the bell's `invitedAs*` subtitles write it. The guard reads only the text a user sees: ICU select and plural
   * branch labels (`owner {Owner}`) and placeholders (`{role}`) are not words on screen.
   */
  const LOWERCASE_ROLE = /\b(?:owners?|editors?|commenters?|viewers?)\b/;

  /**
   * English keys whose lowercase word is not a project role. Each entry says what the word means there; a key whose
   * word does name a role belongs in the fix, not here.
   */
  const NON_ROLE_USES: ReadonlyMap<string, string> = new Map([
    // The document Space's text editor (the editing surface) is loading, not the Editor role.
    ['spaces.document.loading', 'the text editor component'],
    // The document Space's editor software was updated; asks for a reload, names no role.
    ['spaces.document.schemaOutdated.headline', 'the text editor component'],
    // A generation template's prompt sent to the video model: the live stream's audience.
    ['canvas.template.livestream-pitch.prompt', 'the audience of a live stream in a video prompt'],
    // A generation template's script: the audience of the episode being written.
    ['canvas.template.comic-drama-episode.node.script.text', 'the audience of a video episode in a script'],
  ]);

  /**
   * The index of the brace that closes the one at `open`.
   * @param message - The ICU message.
   * @param open - The index of an opening brace.
   * @returns The index of its closing brace, or the message length when it has none.
   */
  function closingBrace(message: string, open: number): number {
    let depth = 0;
    for (let i = open; i < message.length; i += 1) {
      if (message[i] === '{') depth += 1;
      else if (message[i] === '}') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return message.length;
  }

  /**
   * The text of an ICU message a user can see: literal text and every select or plural branch's text, without
   * placeholders or branch labels. A brace group that is not an ICU argument (a template's `{✏️ …}` hint) is shown
   * as written, so its words count.
   * @param message - The ICU message.
   * @returns Its visible text, pieces separated by spaces.
   */
  function visibleText(message: string): string {
    let out = '';
    let i = 0;
    while (i < message.length) {
      if (message[i] !== '{') {
        out += message[i];
        i += 1;
        continue;
      }
      const end = closingBrace(message, i);
      const inner = message.slice(i + 1, end);
      i = end + 1;
      const argument = /^\s*\w+\s*(?:,\s*(\w+)\s*(?:,([\s\S]*))?)?$/.exec(inner);
      if (argument === null) {
        out += ` ${visibleText(inner)} `;
        continue;
      }
      const [, kind, branches] = argument;
      if (kind !== 'select' && kind !== 'plural' && kind !== 'selectordinal') {
        out += ' ';
        continue;
      }
      let rest = branches ?? '';
      // Each branch: an optional `offset:n`, a label (`editor`, `=0`, `other`), then its message in braces.
      while (rest.trim() !== '') {
        const open = rest.indexOf('{');
        if (open === -1) break;
        const close = closingBrace(rest, open);
        out += ` ${visibleText(rest.slice(open + 1, close))} `;
        rest = rest.slice(close + 1);
      }
    }
    return out;
  }

  /**
   * Every string in a catalog with its dotted key.
   * @param node - A catalog or part of one.
   * @param path - The key so far.
   * @returns The strings.
   */
  function strings(node: unknown, path = ''): Array<readonly [string, string]> {
    if (typeof node === 'string') return [[path, node]];
    if (node === null || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) => strings(value, path === '' ? key : `${path}.${key}`));
  }

  describe('English names a project role only as the capitalised product noun', () => {
    const en = strings(LOCALE_CATALOGS[0][1]);

    it('reads the visible text of an ICU message, without branch labels or placeholders', () => {
      expect(visibleText('{role, select, editor {Editor} owner {Owner} other {{role}}} on {project}'))
        .not.toMatch(LOWERCASE_ROLE);
      expect(visibleText('{n, plural, one {# viewer} other {# viewers}}')).toMatch(LOWERCASE_ROLE);
      expect(visibleText('Ask the owner {name}')).toMatch(LOWERCASE_ROLE);
    });

    it('no English string outside the non-role list carries a lowercase role word', () => {
      const offenders = en
        .filter(([key, value]) => !NON_ROLE_USES.has(key) && LOWERCASE_ROLE.test(visibleText(value)))
        .map(([key, value]) => `${key}: ${value}`);
      expect(offenders).toEqual([]);
    });

    it('every non-role entry is still an English key using the word, so the list never goes stale', () => {
      const byKey = new Map(en);
      for (const key of NON_ROLE_USES.keys()) {
        expect(visibleText(byKey.get(key) ?? ''), key).toMatch(LOWERCASE_ROLE);
      }
    });
  });
});
