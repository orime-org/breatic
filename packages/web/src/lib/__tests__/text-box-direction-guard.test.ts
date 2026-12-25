// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which way the words in a text box run (inner#2466). `Input` and `Textarea`
 * follow what is typed by default, and their own tests hold that. This holds
 * the two kinds of box they cannot answer for: an `<input>` written by hand,
 * which says for itself, and a box whose text is an address or a code, which
 * runs left to right whatever stands in it and which only its caller knows.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../..');

/** Boxes that hold no words: a file, a tick, a value nobody sees. */
const WORDLESS = /^(?:file|hidden|checkbox|radio)$/;
/** Boxes that hold a number. */
const NUMERIC = /^(?:numeric|decimal)$/;

/** Every box holding an address or a code, by file and the attribute that tells it apart there. */
const LEFT_TO_RIGHT: readonly (readonly [holds: string, file: string, mark: string])[] = [
  ['the address of a Studio or a Project', 'pages/studio/container/dialogs/SlugField.tsx', 'id={id}'],
  ['the address a link goes to', 'spaces/document/DocumentLinkForm.tsx', 'data-testid=\'doc-link-input\''],
  ['a promoter\'s own link', 'features/referral/PromoterDialog.tsx', 'value={promoter.link}'],
  ['a referral code on the membership page', 'features/referral/ReferralCodeSection.tsx', 'value={value}'],
  ['a referral code at sign-up', 'pages/auth/RegisterPage.tsx', 'id=\'register-referral\''],
  ['a referral code at sign-in', 'pages/auth/LoginPage.tsx', 'id=\'login-referral\''],
  ['a recovery code', 'pages/auth/ResetPasswordPage.tsx', 'id=\'recovery-code\''],
  ['the source of a formula', 'spaces/document/document-math.tsx', 'value={draft}'],
];

/** One text box in the source. */
interface Box {
  readonly at: string;
  readonly tag: string;
  /** Its attributes as written, by name. */
  readonly attributes: ReadonlyMap<string, string>;
}

/**
 * The text boxes a source file draws.
 * @param file - Its path under `src`.
 * @param text - Its source.
 * @returns The boxes, in the order of the file.
 */
function boxesIn(file: string, text: string): Box[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const boxes: Box[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningLikeElement(node) && /^(?:input|textarea|Input|Textarea)$/.test(node.tagName.getText())) {
      boxes.push({
        at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
        tag: node.tagName.getText(),
        attributes: new Map(node.attributes.properties.filter(ts.isJsxAttribute).map((one) => [one.name.getText(), one.initializer?.getText() ?? ''])),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return boxes;
}

/**
 * An attribute written as plain text.
 * @param box - The box.
 * @param name - The attribute.
 * @returns Its text without the quotes, empty when it is absent or worked out.
 */
function plain(box: Box, name: string): string {
  return /^\{?['"]([^'"]*)['"]\}?$/.exec(box.attributes.get(name) ?? '')?.[1] ?? '';
}

/**
 * The boxes written by hand that hold words and do not say which way they run.
 * @param file - The file's path under `src`.
 * @param text - Its source.
 * @returns Where they are.
 */
function silentBoxes(file: string, text: string): string[] {
  return boxesIn(file, text)
    .filter((box) => /^[a-z]/.test(box.tag) && !WORDLESS.test(plain(box, 'type')) && !NUMERIC.test(plain(box, 'inputMode')))
    .filter((box) => !box.attributes.has('dir'))
    .map((box) => box.at);
}

describe('text boxes', () => {
  it('say which way their words run when they are written by hand', () => {
    const silent = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .map((path) => path.replaceAll('\\', '/'))
      // The primitives pass on what their caller gives; `input.test.tsx` and `textarea.test.tsx` hold them.
      .filter((path) => path.endsWith('.tsx') && !path.includes('__tests__/') && !path.startsWith('components/ui/') && !path.startsWith('pages/_dev/'))
      .sort()
      .flatMap((path) => silentBoxes(path, readFileSync(join(SRC, path), 'utf8')));
    expect(silent).toEqual([]);
  });

  it.each(LEFT_TO_RIGHT)('run left to right when they hold %s', (_, file, mark) => {
    const held = boxesIn(file, readFileSync(join(SRC, file), 'utf8'))
      .filter((box) => [...box.attributes].some(([name, value]) => `${name}=${value}` === mark));
    expect(held, `${mark} names one box of ${file}`).toHaveLength(1);
    // `Input` runs an e-mail or a web address left to right by its type.
    expect(/^(?:email|url)$/.test(plain(held[0]!, 'type')) ? 'ltr' : plain(held[0]!, 'dir')).toBe('ltr');
  });

  it.each([
    ['a name box that says nothing', '<input value={name} />', 1],
    ['a name box that follows its words', '<input dir="auto" value={name} />', 0],
    ['a file picker', '<input type="file" />', 0],
    ['a number box', '<input inputMode="numeric" value={n} />', 0],
    ['the shared box', '<Input value={name} />', 0],
  ])('the check reads %s', (_, use, silent) => {
    expect(silentBoxes('a.tsx', `const a = ${use};`)).toHaveLength(silent);
  });
});
