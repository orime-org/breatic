// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What stands beside a line of the document body stands on the side that line's
 * own words start (inner#2466): a list item's marker, a quoted line's rule, and
 * the indent of the items nested under it. A line with no words follows the page.
 *
 * One document is typed on a left-to-right page and on a right-to-left one and
 * measured the same way on both, since only its empty items may differ. A
 * marker or a rule is a pseudo-element, which has no box to ask for, so its
 * place comes from the boxes around it; all of it needs a real layout.
 *
 *   pnpm --filter @breatic/web test:smoke tests/smoke/document-line-direction.spec.ts
 */
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { pressAndSettle } from '../helpers/editor-keys';
import { openSmokeProject } from '../helpers/project';
import { createSpace, deleteSpace, DOCUMENT_EDITOR as EDITOR } from '../helpers/space';

type Side = 'left' | 'right';
interface Edges { readonly left: number; readonly right: number }

/** Where one line of the body stands, in page pixels. */
interface Line {
  /** The block: the marker's gutter and the words' box side by side. */
  readonly block: Edges;
  /** The box the words are written in, which fills what the marker leaves. */
  readonly box: Edges;
  /** The words themselves. */
  readonly words: Edges;
  /** A to-do item's box to tick. */
  readonly tick: Edges | null;
  /** Where the drawn bullet stands. */
  readonly bullet: Edges | null;
  /** A quoted line's rule. */
  readonly rule: Edges | null;
}

/** The widest a marker's gutter may be: the marker is beside the words, not at the other end of the line. */
const GUTTER_MAX = 32;
/** One level of indentation (`--doc-indent-step`). */
const INDENT = 24;
/** What rounding may move an edge by. */
const SLACK = 1;

/** The two languages' lines, each with words no other line has. */
const EN = {
  bullet: 'plain bullet', number: 'plain number', todo: 'plain task',
  parent: 'outer point', child: 'middle point', grandchild: 'inner point', mixedChild: 'point under Arabic',
  quote: 'quoted words', quotedParent: 'quoted outer', quotedMixedChild: 'quoted under Arabic',
} as const;
const AR = {
  bullet: 'نقطة بسيطة', number: 'رقم بسيط', todo: 'مهمة بسيطة',
  parent: 'نقطة خارجية', child: 'نقطة وسطى', grandchild: 'نقطة داخلية', mixedChild: 'نقطة تحت الإنجليزية',
  quote: 'كلمات مقتبسة', quotedParent: 'اقتباس خارجي', quotedMixedChild: 'اقتباس تحت الإنجليزية',
} as const;
const SCRIPTS: readonly { words: Readonly<Record<keyof typeof EN, string>>; starts: Side }[] = [
  { words: EN, starts: 'left' },
  { words: AR, starts: 'right' },
];

/** The empty items, first in the body. */
const EMPTY = ['bulletListItem', 'numberedListItem', 'checkListItem'] as const;

let createdSpaceId: string | null = null;

test.beforeEach(() => {
  createdSpaceId = null;
});

// On a page of its own, in the account's English: the removal presses the
// drawer's Close by its name.
test.afterEach(async ({ page, browser }) => {
  if (createdSpaceId === null) return;
  await page.close();
  const cleaner = await browser.newPage();
  await openSmokeProject(cleaner);
  await deleteSpace(cleaner, createdSpaceId);
  await cleaner.close();
});

/**
 * Show this page in one language without touching the account: the stored
 * choice covers the first frame and `/auth/me` is told the account reads it,
 * so nothing switches it back.
 * @param page - The page, before it loads.
 * @param code - The language.
 */
async function inLanguage(page: Page, code: string): Promise<void> {
  await page.addInitScript((locale) => window.localStorage.setItem('breatic.locale', locale), code);
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, data: { ...body.data, locale: code } } });
  });
}

/**
 * Type lines, each on a new line after the one before.
 * @param page - The page, the caret on an empty line.
 * @param lines - What to press before each line (Tab goes one level in, Shift+Tab one out) and what to type.
 */
async function typeLines(page: Page, lines: readonly (readonly [keys: readonly string[], text: string])[]): Promise<void> {
  for (const [index, [keys, text]] of lines.entries()) {
    if (index > 0) await page.keyboard.press('Enter');
    for (const key of keys) await page.keyboard.press(key);
    await page.keyboard.type(text);
  }
}

/**
 * Write the document every case measures, with the shorthands a user types.
 * @param page - The page, on a fresh document.
 */
async function writeBody(page: Page): Promise<void> {
  await page.locator(EDITOR).click();
  // An empty item has to be made on a line that is already there: Enter on it
  // ends the list.
  for (let made = 0; made < 3; made += 1) await page.keyboard.press('Enter');
  for (let up = 0; up < 3; up += 1) await pressAndSettle(page, 'ArrowUp');
  for (const shorthand of ['- ', '1. ', '[] ']) {
    await page.keyboard.type(shorthand);
    await pressAndSettle(page, 'ArrowDown');
  }

  await typeLines(page, [
    [[], `- ${AR.bullet}`], [[], EN.bullet],
    [[], `1. ${AR.number}`], [[], EN.number],
    [[], `[] ${AR.todo}`], [[], EN.todo],
    [[], `- ${EN.parent}`], [['Tab'], EN.child], [['Tab'], EN.grandchild],
    [['Shift+Tab'], AR.mixedChild],
    [['Shift+Tab'], AR.parent], [['Tab'], AR.child], [['Tab'], AR.grandchild],
    [['Shift+Tab'], EN.mixedChild],
    // Enter on an empty item leaves the list.
    [['Shift+Tab', 'Enter'], `> ${EN.quote}`], [[], AR.quote],
    [[], `- ${EN.quotedParent}`], [['Tab'], AR.quotedMixedChild],
    [['Shift+Tab'], AR.quotedParent], [['Tab'], EN.quotedMixedChild],
  ]);
}

/**
 * Measure every line of the body.
 * @param page - The page.
 * @returns Each line by its words, and an empty one by its kind.
 */
async function measure(page: Page): Promise<Record<string, Line>> {
  return page.evaluate((selector) => {
    const edges = (rect: DOMRect): Edges => ({ left: rect.left, right: rect.right });
    const lines: Record<string, Line> = {};
    for (const block of document.querySelectorAll<HTMLElement>(`${selector} .bn-block-content`)) {
      const inline = block.querySelector('.bn-inline-content');
      if (inline === null) continue;
      const range = document.createRange();
      range.selectNodeContents(inline);
      const outer = edges(block.getBoundingClientRect());
      const box = edges(inline.getBoundingClientRect());
      const input = block.querySelector('input');

      // `background-position` is a share of the room the shape leaves in its
      // gutter plus a length: `100% 50%`, `1px 50%`, `calc(100% - 1px) 50%`.
      let bullet: Edges | null = null;
      if (block.hasAttribute('data-bullet-level')) {
        const drawn = getComputedStyle(block, '::before');
        const gutter = parseFloat(drawn.width);
        const size = parseFloat(drawn.backgroundSize);
        const place = drawn.backgroundPositionX.replace(/ - /, ' -');
        const share = Number(/(-?[\d.]+)%/.exec(place)?.[1] ?? 0) / 100;
        const length = Number(/(-?[\d.]+)px/.exec(place)?.[1] ?? 0);
        // The gutter is on whichever side of the words' box it takes room from.
        const start = box.left - outer.left > outer.right - box.right ? box.left - gutter : box.right;
        const left = start + share * (gutter - size) + length;
        bullet = { left, right: left + size };
      }

      let rule: Edges | null = null;
      if (block.hasAttribute('data-quoted-run')) {
        const drawn = getComputedStyle(block, '::after');
        const left = outer.left + block.clientLeft + parseFloat(drawn.left);
        rule = { left, right: left + parseFloat(drawn.width) };
      }

      const words = inline.textContent ?? '';
      lines[words === '' ? block.dataset.contentType ?? '' : words] = {
        block: outer,
        box,
        words: edges(range.getBoundingClientRect()),
        tick: input === null ? null : edges(input.getBoundingClientRect()),
        bullet,
        rule,
      };
    }
    return lines;
  }, EDITOR);
}

/**
 * The room between two boxes' edges on one side, positive when `inner` is inside.
 * @param outer - The outer box.
 * @param inner - The inner box.
 * @param side - Which side.
 * @returns The distance.
 */
function inset(outer: Edges, inner: Edges, side: Side): number {
  return side === 'left' ? inner.left - outer.left : outer.right - inner.right;
}

const opposite = (side: Side): Side => (side === 'left' ? 'right' : 'left');

/**
 * Expect a line's marker gutter on one side of its words, and none on the other.
 * @param line - The line.
 * @param side - Which side.
 * @param name - The line, as a failure names it.
 */
function expectGutter(line: Line, side: Side, name: string): void {
  expect.soft(inset(line.block, line.box, side), `${name}: marker gutter on the ${side}`).toBeGreaterThan(8);
  expect.soft(inset(line.block, line.box, side), `${name}: marker gutter on the ${side} is a marker wide`).toBeLessThanOrEqual(GUTTER_MAX);
  expect.soft(inset(line.block, line.box, opposite(side)), `${name}: no gutter on the ${opposite(side)}`).toBeLessThanOrEqual(SLACK);
}

for (const { language, direction, pageStarts } of [
  { language: 'en', direction: 'ltr', pageStarts: 'left' },
  { language: 'ar', direction: 'rtl', pageStarts: 'right' },
] as const) {
  test(`markers, indents and quote rules follow each line's own words on the ${language} page (inner#2466)`, async ({ page }) => {
    await inLanguage(page, language);
    await openSmokeProject(page);
    createdSpaceId = await createSpace(page, 'document', `line-direction-${language}-${Date.now()}`);
    await expect(page.locator(EDITOR)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(EDITOR)).toHaveCSS('direction', direction);
    await writeBody(page);
    // A block slides to a new depth, so its edges are read once nothing in the body moves.
    await expect.poll(() => page.evaluate((selector) => document.getAnimations().filter((moving) =>
      moving.playState === 'running' && (moving.effect as KeyframeEffect).target?.closest(selector) != null).length, EDITOR)).toBe(0);

    const lines = await measure(page);
    const at = (name: string): Line => {
      const line = lines[name];
      if (line === undefined) throw new Error(`no line "${name}" in ${JSON.stringify(Object.keys(lines))}`);
      return line;
    };

    await test.step('an item\'s marker is beside its words, on the side they start', () => {
      for (const { words, starts } of SCRIPTS) {
        for (const name of [words.bullet, words.number, words.todo]) {
          expectGutter(at(name), starts, name);
          expect.soft(inset(at(name).block, at(name).words, starts), `${name}: words next to the marker`).toBeLessThanOrEqual(GUTTER_MAX);
        }
        const { tick, words: task } = at(words.todo);
        if (tick === null) throw new Error(`no box on "${words.todo}"`);
        const gap = starts === 'left' ? task.left - tick.right : tick.left - task.right;
        expect.soft(gap, `${words.todo}: box to tick on the ${starts} of the words`).toBeGreaterThanOrEqual(0);
        expect.soft(gap, `${words.todo}: box to tick next to the words`).toBeLessThanOrEqual(GUTTER_MAX);
      }
    });

    await test.step('an empty item follows the page', () => {
      for (const kind of EMPTY) expectGutter(at(kind), pageStarts, `empty ${kind}`);
    });

    await test.step('a bullet is drawn at the outer edge of its gutter, the third level a pixel in', () => {
      for (const { words, starts } of SCRIPTS) {
        for (const [name, from] of [[words.bullet, 0], [words.child, 0], [words.grandchild, 1]] as const) {
          const { block, bullet } = at(name);
          if (bullet === null) throw new Error(`no bullet on "${name}"`);
          expect.soft(inset(block, bullet, starts), `${name}: bullet from the ${starts} edge`).toBeCloseTo(from, 0);
        }
      }
    });

    await test.step('a nested item is indented on the side its parent\'s words start', () => {
      for (const { words, starts } of SCRIPTS) {
        // The child written the other way is nested under the other script's parent.
        const otherWay = words === EN ? AR.mixedChild : EN.mixedChild;
        for (const [parent, child] of [[words.parent, words.child], [words.child, words.grandchild], [words.parent, otherWay]] as const) {
          expect.soft(inset(at(parent).block, at(child).block, starts), `"${child}" under "${parent}": indent on the ${starts}`).toBeCloseTo(INDENT, 0);
          expect.soft(inset(at(parent).block, at(child).block, opposite(starts)), `"${child}" under "${parent}": none on the ${opposite(starts)}`).toBeCloseTo(0, 0);
        }
      }
    });

    await test.step('a quote\'s rule is on the side its own words start, inside the body\'s column', () => {
      const column = at(EN.bullet).block;
      for (const { words, starts } of SCRIPTS) {
        for (const name of [words.quote, words.quotedParent, words.quotedMixedChild]) {
          const { rule, words: said } = at(name);
          if (rule === null) throw new Error(`"${name}" is not quoted`);
          expect.soft(rule.right - rule.left, `${name}: rule width`).toBeCloseTo(2, 1);
          const gap = starts === 'left' ? said.left - rule.right : rule.left - said.right;
          expect.soft(gap, `${name}: rule on the ${starts} of the words`).toBeGreaterThan(0);
          expect.soft(inset(column, rule, 'left'), `${name}: rule inside the column's left`).toBeGreaterThanOrEqual(-SLACK);
          expect.soft(inset(column, rule, 'right'), `${name}: rule inside the column's right`).toBeGreaterThanOrEqual(-SLACK);
        }
      }
    });
  });
}

test('a line aligned left or right stands at that side of the screen whatever its words, on both pages (inner#2466)', async ({ page, browser }) => {
  const lines: readonly string[] = [EN.bullet, EN.number, AR.bullet, AR.number];
  const toRight: readonly string[] = [EN.number, AR.number];
  /**
   * Which side of its line each line's words stand at.
   * @param on - The page.
   * @returns The sides, by the words.
   */
  const sides = async (on: Page): Promise<Record<string, Side>> =>
    Object.fromEntries(Object.entries(await measure(on)).filter(([words]) => lines.includes(words))
      .map(([words, { block, words: said }]) => [words, inset(block, said, 'left') <= SLACK ? 'left' : 'right']));
  const aligned = Object.fromEntries(lines.map((words) => [words, toRight.includes(words) ? 'right' : 'left']));

  await inLanguage(page, 'ar');
  await openSmokeProject(page);
  createdSpaceId = await createSpace(page, 'document', `line-aligned-${Date.now()}`);
  await page.locator(EDITOR).click();
  await typeLines(page, lines.map((words) => [[], words]));
  await expect.poll(() => sides(page)).toEqual({ [EN.bullet]: 'left', [EN.number]: 'left', [AR.bullet]: 'right', [AR.number]: 'right' });

  for (const words of lines) {
    await page.locator(EDITOR).getByText(words, { exact: true }).hover();
    await page.getByTestId('doc-block-handle').click();
    await page.getByTestId('doc-block-row-align').click();
    await page.getByTestId(toRight.includes(words) ? 'doc-block-align-right' : 'doc-block-align-left').click();
    await expect.poll(async () => (await sides(page))[words]).toBe(aligned[words]);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('doc-block-row-align')).toHaveCount(0);
  }
  await expect.poll(() => sides(page)).toEqual(aligned);

  // The same document for someone whose interface reads left to right.
  const other = await browser.newPage();
  await inLanguage(other, 'en');
  await other.goto(page.url());
  await expect(other.locator(EDITOR)).toHaveCSS('direction', 'ltr', { timeout: 30_000 });
  await expect.poll(() => sides(other)).toEqual(aligned);
  await other.close();
});
