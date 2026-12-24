// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Extracting setting cards in a document (inner#2142 design 14): extract,
 * insert at the end, change a field, extract again after the script changed,
 * insert again: a fresh card goes at the end, the card already there keeps
 * the user's words, and one undo takes the fresh card away. Shot extraction
 * makes shot cards whose prompt follows their fields, and the comments button
 * at the top of the rail opens the comment panel (design 17). The text tool is
 * answered with fixed frames; the editor, the panel, the cards and the
 * collaboration underneath are the real ones.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { INTERFACE_LOCALE_CODES, SETTING_KINDS } from '@breatic/shared';
import { expect, type Locator, type Page, type Route } from 'playwright/test';

import { openFreshDocument, test } from '../helpers/bubble-bar';
import { inLanguage } from '../helpers/language';
import { liveModuleUrl, YJS_MANAGER } from '../helpers/live-module';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { fieldsShown, filledAndEmpty } from '../helpers/setting-fields';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';

/**
 * A character item as the extract tool streams it.
 * @param fields - The fields it fills.
 * @returns The item.
 */
function lin(fields: Record<string, string>): Record<string, unknown> {
  return {
    name: 'Lin Xia',
    scenes: '1, 2',
    fields: { age: '', gender: '', identity: '', look: '', outfit: '', personality: '', ...fields },
    suggestions: [],
  };
}

/**
 * Answers the next extract requests with these items, in order.
 * @param page - The page.
 * @param answers - One list of items per request.
 * @returns The request bodies seen.
 */
async function answerExtract(page: Page, answers: Record<string, unknown>[][]): Promise<Record<string, unknown>[]> {
  const seen: Record<string, unknown>[] = [];
  await page.route('**/mini-tools/text', (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    seen.push(route.request().postDataJSON() as Record<string, unknown>);
    const items = answers[Math.min(seen.length - 1, answers.length - 1)] ?? [];
    const body = items.map((item) => `event: item\ndata: ${JSON.stringify({ item })}\n\n`).join('') + 'event: done\ndata: {"type":"done"}\n\n';
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
  });
  return seen;
}

/**
 * The text of one field of a card.
 * @param page - The page.
 * @param field - The field.
 * @param card - Which card, in document order.
 * @returns Its text.
 */
async function fieldText(page: Page, field: string, card = 0): Promise<string> {
  return (await page.locator(`${DOCUMENT_EDITOR} [data-setting-card]`).nth(card).locator(`td[data-card-field="${field}"] .doc-card-field-content`).first().innerText()).trim();
}

test('extract, insert, change a field, extract again and put a fresh card at the end', async ({ page }) => {
  test.setTimeout(120_000);
  await openFreshDocument(page);
  await page.keyboard.type('Scene 1. Lin Xia waits at the gate.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Scene 2. Lin Xia runs home.');
  const seen = await answerExtract(page, [[lin({ age: '17', outfit: 'uniform' })], [lin({ age: '18', outfit: 'coat' })]]);

  await visibleSpace(page).getByTestId('doc-rail-extract-character').click();
  const panel = visibleSpace(page).getByTestId('doc-extract-panel');
  await expect(panel.getByTestId('doc-extract-item')).toHaveCount(1);
  expect(seen[0]).toMatchObject({ tool: 'extract', kind: 'character' });
  expect(seen[0]).not.toHaveProperty('existing');

  await panel.getByTestId('doc-extract-insert').click();
  await page.getByTestId('doc-extract-insert-here').click();
  await expect(panel).toHaveCount(0);
  const cards = page.locator(`${DOCUMENT_EDITOR} [data-setting-card]`);
  await expect(cards).toHaveCount(1);
  expect(await fieldText(page, 'age')).toBe('17');
  await expect(page.locator(`${DOCUMENT_EDITOR} [data-testid="doc-card-head"]`)).toHaveCount(1);

  // The user changes the outfit in the card.
  await page.locator(`${DOCUMENT_EDITOR} td[data-card-field="outfit"] .doc-card-field-content p`).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(', red scarf');
  await expect.poll(() => fieldText(page, 'outfit')).toBe('uniform, red scarf');

  // The script changed: the extract comes back checked, and goes in as a fresh card at the end.
  await visibleSpace(page).getByTestId('doc-rail-extract-character').click();
  await expect(panel.getByTestId('doc-extract-item')).toHaveCount(1);
  await expect(panel.getByTestId('doc-extract-item').first().getByRole('checkbox')).toBeChecked();
  await panel.getByTestId('doc-extract-insert').click();
  await page.getByTestId('doc-extract-insert-here').click();

  await expect(cards).toHaveCount(2);
  expect(await fieldText(page, 'age', 0)).toBe('17');
  expect(await fieldText(page, 'outfit', 0)).toBe('uniform, red scarf');
  expect(await fieldText(page, 'age', 1)).toBe('18');
  expect(await fieldText(page, 'outfit', 1)).toBe('coat');

  // One undo takes the fresh card away and leaves the first as the user left it.
  await page.locator(`${DOCUMENT_EDITOR} p`).first().click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(cards).toHaveCount(1);
  expect(await fieldText(page, 'outfit', 0)).toBe('uniform, red scarf');
});

test('inserts into another document as new cards at its end, switching to it', async ({ page }) => {
  test.setTimeout(120_000);
  await openFreshDocument(page);
  await page.keyboard.type('Scene 1. Lin Xia waits at the gate.');
  const other = `cards-${Date.now()}`;
  const otherId = await createSpace(page, 'document', other);
  try {
    // Back to the first document, whose tab comes before the new one.
    await page.locator('[data-testid^="space-tab-name-"]').filter({ hasText: /^bubble-/ }).first().click();
    await answerExtract(page, [[lin({ age: '17' })]]);
    await visibleSpace(page).getByTestId('doc-rail-extract-character').click();
    const panel = visibleSpace(page).getByTestId('doc-extract-panel');
    await expect(panel.getByTestId('doc-extract-item')).toHaveCount(1);
    await panel.getByTestId('doc-extract-insert').click();
    await page.getByTestId(`doc-extract-insert-${otherId}`).click();

    // The other document comes to the front holding the card.
    await expect(page.locator(`${DOCUMENT_EDITOR} [data-setting-card]`)).toHaveCount(1, { timeout: 15_000 });
    expect(await fieldText(page, 'name')).toBe('Lin Xia');
  } finally {
    await deleteSpace(page, otherId);
  }
});

test('extracts shots, inserts a shot card and its prompt follows a field the user fills (design 17.2)', async ({ page }) => {
  test.setTimeout(120_000);
  await openFreshDocument(page);
  await page.keyboard.type('Scene 1. Lin Xia waits at the gate as the bell rings.');
  const shot = {
    name: 'Shot 1 Lin Xia waits at the gate',
    scenes: '1',
    fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
    suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
  };
  const seen = await answerExtract(page, [[shot]]);

  await visibleSpace(page).getByTestId('doc-rail-extract-shot').click();
  const panel = visibleSpace(page).getByTestId('doc-extract-panel');
  await expect(panel.getByTestId('doc-extract-item')).toHaveCount(1);
  expect(seen[0]).toMatchObject({ tool: 'extract', kind: 'shot' });

  await panel.getByTestId('doc-extract-insert').click();
  await page.getByTestId('doc-extract-insert-here').click();
  await expect(page.locator(`${DOCUMENT_EDITOR} [data-setting-card]`)).toHaveCount(1);
  expect(await fieldText(page, 'name')).toBe('Shot 1 Lin Xia waits at the gate');
  expect(await fieldText(page, 'shotSize')).toBe('wide');
  const prompt = visibleSpace(page).getByTestId('doc-card-prompt');
  await expect(prompt).toContainText('wide');
  await expect(prompt).toContainText('Lin Xia at the gate');
  await expect(prompt).not.toContainText('low angle');

  await page.locator(`${DOCUMENT_EDITOR} td[data-card-field="angle"] .doc-card-field-content p`).first().click();
  await page.keyboard.type('low angle');
  await expect.poll(() => fieldText(page, 'angle')).toBe('low angle');
  await expect(prompt).toContainText('wide, low angle, static, Lin Xia at the gate');
});

test('the comments button opens the comment panel, the rail steps away and comes back when it closes (design 17.4)', async ({ page }) => {
  await openFreshDocument(page);
  const space = visibleSpace(page);
  await expect(space.getByTestId('doc-rail')).toBeVisible();

  await space.getByTestId('doc-rail-comments').click();
  await expect(space.getByTestId('doc-comment-rail')).toBeVisible();
  await expect(space.getByTestId('doc-rail')).toHaveCount(0);

  await space.getByTestId('doc-comment-rail-close').click();
  await expect(space.getByTestId('doc-comment-rail')).toHaveCount(0);
  await expect(space.getByTestId('doc-rail')).toBeVisible();
});

/**
 * How far the scroller inside a panel has moved.
 * @param panel - The panel.
 * @returns Its scroller's scrollTop.
 */
async function scrolledIn(panel: Locator): Promise<number> {
  return panel.locator('[data-radix-scroll-area-viewport]').first().evaluate((el) => el.scrollTop);
}

test('a long extract list scrolls inside the panel under the wheel, not the body behind it', async ({ page }) => {
  test.setTimeout(120_000);
  await openFreshDocument(page);
  await page.keyboard.type('Scene 1. Lin Xia waits at the gate as the bell rings.');
  const shots = Array.from({ length: 30 }, (_, i) => ({
    name: `Shot ${i + 1} Lin Xia waits at the gate`,
    scenes: '1',
    fields: { shotSize: 'wide', angle: 'eye level', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: '' },
    suggestions: [],
  }));
  await answerExtract(page, [shots]);

  await visibleSpace(page).getByTestId('doc-rail-extract-shot').click();
  const panel = visibleSpace(page).getByTestId('doc-extract-panel');
  await expect(panel.getByTestId('doc-extract-item')).toHaveCount(30);
  await panel.getByTestId('doc-extract-item').nth(1).hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => scrolledIn(panel)).toBeGreaterThan(0);
  await expect(panel.getByTestId('doc-extract-insert')).toBeInViewport();
  await panel.getByTestId('doc-extract-close').click();
});

test('the style dialog scrolls inside itself when the window is short', async ({ page }) => {
  await openFreshDocument(page);
  // Short enough that the dialog's own content runs past its cap. The rail
  // sits below the fold at this height, so the button is pressed from script;
  // the dialog's scrolling is what is under test.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 180 });
  await visibleSpace(page).getByTestId('doc-rail-styles').evaluate((el) => (el as HTMLElement).click());
  const dialog = page.getByTestId('doc-style-dialog');
  await expect(dialog).toBeVisible();
  const box = dialog.locator('[data-radix-scroll-area-viewport]').first();
  expect(await box.evaluate((el) => (el.firstElementChild as HTMLElement).getBoundingClientRect().height - el.getBoundingClientRect().height)).toBeGreaterThan(0);
  await box.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => scrolledIn(dialog)).toBeGreaterThan(0);
  await expect(dialog.getByTestId('doc-style-done')).toBeInViewport();
  // The Space is removed after the test through the rail, which needs the window back.
  await dialog.getByTestId('doc-style-done').click();
  if (size !== null) await page.setViewportSize(size);
});

/**
 * Open a document of its own in one language, with a line of script in it.
 * @param page - The page.
 * @param language - The interface language.
 * @param name - The document's name.
 * @param check - What to do there; the document is removed after it.
 */
async function inDocument(page: Page, language: string, name: string, check: () => Promise<void>): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 950 });
  await inLanguage(page, language);
  await openSmokeProject(page);
  const spaceId = await createSpace(page, 'document', name);
  try {
    const editor = page.locator(DOCUMENT_EDITOR);
    await expect(editor).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('new-space-button')).toBeFocused();
    await editor.click();
    await expect(editor).toBeFocused();
    await page.keyboard.type('Scene 1. Lin Xia waits at the gate.');
    await check();
  } finally {
    // A panel left open keeps the drawer from opening.
    await page.getByTestId('doc-extract-close').evaluateAll((all) => all.forEach((one) => (one as HTMLElement).click()));
    await deleteSpace(page, spaceId);
  }
}

/**
 * Extract the characters, one of them found.
 * @param page - The page.
 * @returns The extract panel, done.
 */
async function extractOne(page: Page): Promise<Locator> {
  await answerExtract(page, [[lin({ age: '17' })]]);
  await visibleSpace(page).getByTestId('doc-rail-extract-character').click();
  const panel = visibleSpace(page).getByTestId('doc-extract-panel');
  await expect(panel.getByTestId('doc-extract-item')).toHaveCount(1);
  await expect(panel.getByTestId('doc-extract-insert')).toBeVisible();
  return panel;
}

/**
 * How wide some words are drawn, and how wide they are whole.
 * @param words - The element that holds them and nothing else.
 * @returns The width of its box and of its words.
 */
async function shownOf(words: Locator): Promise<{ box: number; words: number }> {
  return words.evaluate((el) => {
    const whole = document.createRange();
    whole.selectNodeContents(el);
    return { box: el.getBoundingClientRect().width, words: whole.getBoundingClientRect().width };
  });
}

/**
 * What is wrong in some frames: a word cut short, broken in two, outside its frame or over a button, and a button
 * outside its frame.
 * @param frames - The frames.
 * @param cut - Names the page cuts short on purpose, which say nothing here.
 * @returns What is wrong, a line each, after which frame it is in.
 */
async function wordsAstray(frames: Locator, cut: readonly string[] = []): Promise<string[]> {
  return frames.evaluateAll((all, { skip, long }) => all.flatMap((el, at) => {
    const bounds = el.getBoundingClientRect();
    const outside = (box: DOMRect): number => Math.max(bounds.left - box.left, box.right - bounds.right, bounds.top - box.top, box.bottom - bounds.bottom);
    const buttons = [...el.querySelectorAll('button')].map((button) => ({ button, over: button.getBoundingClientRect(), called: button.dataset['testid'] ?? button.textContent ?? '' }));
    const wrong = buttons.flatMap(({ over, called }) => (outside(over) > 1 ? [`${called} leaves its frame by ${outside(over).toFixed(1)} px`] : []));
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
      if (skip.includes(text.textContent ?? '')) continue;
      const cutters: DOMRect[] = [];
      for (let holder = text.parentElement!; holder !== el; holder = holder.parentElement!) {
        if (getComputedStyle(holder).overflowX !== 'visible') cutters.push(holder.getBoundingClientRect());
      }
      for (const word of (text.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        const boxes = [...range.getClientRects()];
        // Chinese, Japanese, Korean and Thai break inside what has no space in it, and a word longer than its cell breaks anywhere.
        if (word[0] !== long && /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Arabic}]+$/u.test(word[0]) && new Set(boxes.map((box) => Math.round(box.top))).size > 1) wrong.push(`${word[0]} is broken in two`);
        for (const box of boxes) {
          if (cutters.some((cutter) => cutter.left - box.left > 1 || box.right - cutter.right > 1)) wrong.push(`${word[0]} is cut short`);
          if (outside(box) > 1) wrong.push(`${word[0]} leaves its frame by ${outside(box).toFixed(1)} px`);
          for (const { button, over, called } of buttons) {
            const across = Math.min(box.right, over.right) - Math.max(box.left, over.left);
            const down = Math.min(box.bottom, over.bottom) - Math.max(box.top, over.top);
            if (!button.contains(text) && across > 1 && down > 1) wrong.push(`${word[0]} covers ${across.toFixed(1)} px of ${called}`);
          }
        }
      }
    }
    return wrong.map((line) => `${String(at)}: ${line}`);
  }), { skip: cut, long: LONG_WORD });
}

/**
 * The cards whose Delete button is on another line than the kind tag. Delete shows only under the pointer, so a line of
 * its own reads as an empty one.
 * @param cards - The inserted cards.
 * @returns A line for each such card.
 */
async function deleteAstray(cards: Locator): Promise<string[]> {
  return cards.evaluateAll((all) => all.flatMap((card, at) => {
    const tag = card.querySelector('[data-testid="doc-card-head"]')!.firstElementChild!.getBoundingClientRect();
    const button = card.querySelector('[data-testid="doc-card-delete"]')!.getBoundingClientRect();
    const shared = Math.min(tag.bottom, button.bottom) - Math.max(tag.top, button.top);
    return shared > 0 ? [] : [`${String(at)}: Delete is ${(-shared).toFixed(1)} px off the kind tag's line`];
  }));
}

/** A word longer than a field's cell. */
const LONG_WORD = 'Kriminalhauptkommissarin';

/** A style's name with nowhere to break, as a file is called. */
const UNBROKEN_STYLE = 'warm_vintage_film_look_with_grain_and_light_leaks_v2';

/** A name of 80 characters, the most a user's own style takes. */
const LONGEST_OWN_STYLE = 'Hand-tinted silent film with scratches, flicker and a warm violet dusk over town';

/**
 * The film style with the longest name in a language.
 * @param language - The interface language.
 * @returns Its id and its name.
 */
function longestFilmStyle(language: string): { id: string; name: string } {
  const catalog = JSON.parse(readFileSync(resolve(__dirname, `../../../../locales/template-styles/${language}.json`), 'utf8')) as {
    canvas: { template: { styleSet: { 'film-styles': { style: Record<string, { name: string }> } } } };
  };
  const styles = Object.entries(catalog.canvas.template.styleSet['film-styles'].style).map(([id, { name }]) => ({ id, name }));
  return styles.reduce((longest, style) => (style.name.length > longest.name.length ? style : longest));
}

/**
 * Give this page's copy of the Project one style, as if collab had sent it,
 * so the Project itself keeps none.
 * @param page - The page.
 * @param style - A film style's id, or the name of a style a user wrote.
 */
async function withStyle(page: Page, style: { presetId: string } | { name: string }): Promise<void> {
  const [managerAt, socketAt] = await Promise.all([liveModuleUrl(page, YJS_MANAGER), liveModuleUrl(page, 'data/yjs/collab-socket.tsx')]);
  await page.evaluate(async ({ managerAt: manager, socketAt: socket, projectId, entry }) => {
    const { getDoc, docName } = await import(/* @vite-ignore */ manager);
    const { readDocProvider } = await import(/* @vite-ignore */ socket);
    const name = docName.projectMeta(projectId) as string;
    const provider = readDocProvider(name) as object | null;
    if (provider === null) throw new Error('The Project meta document has no connection');
    const doc = getDoc(name);
    // A change whose origin is the connection is one it received, which it does not send back.
    // It is another client's, or the server would wait for it before taking this page's next change.
    const own = doc.clientID as number;
    doc.clientID = own + 1;
    doc.transact(() => {
      const styles = doc.getArray('documentStyles');
      styles.delete(0, styles.length);
      styles.push([entry]);
    }, provider);
    doc.clientID = own;
  }, {
    managerAt,
    socketAt,
    projectId: smokeProjectId(),
    entry: { id: crypto.randomUUID(), presetId: null, name: null, text: 'presetId' in style ? null : 'Scratches and flicker', ...style },
  });
}

/**
 * What is wrong with the extract panel's style button.
 * @param panel - The panel.
 * @param tooLong - Whether the style's name is longer than any button's room for it.
 * @returns What stands outside the panel or the button, and a long name that is not cut with an ellipsis, a line each.
 */
async function styleButtonWrong(panel: Locator, tooLong: boolean): Promise<string[]> {
  return panel.evaluate((el, long) => {
    const button = el.querySelector('[data-testid="doc-extract-style"]')!;
    const chevron = button.querySelector('svg')!.getBoundingClientRect();
    const out = (box: DOMRect, frame: DOMRect): number => Math.max(frame.left - box.left, box.right - frame.right);
    const wrong: string[] = [];
    const leaves = out(button.getBoundingClientRect(), el.getBoundingClientRect());
    if (leaves > 0) wrong.push(`the button leaves the panel by ${leaves.toFixed(1)} px`);
    if (chevron.width < 12 || out(chevron, button.getBoundingClientRect()) > 0) wrong.push(`the chevron, ${chevron.width.toFixed(1)} px wide, is not whole in the button`);
    if (long) {
      const name = button.querySelector('bdi')!;
      const words = document.createRange();
      words.selectNodeContents(name);
      const [box, whole] = [name.getBoundingClientRect().width, words.getBoundingClientRect().width];
      const { textOverflow } = getComputedStyle(name);
      if (textOverflow !== 'ellipsis' || whole <= box) wrong.push(`the name, ${whole.toFixed(1)} px in ${box.toFixed(1)} px with text-overflow ${textOverflow}, does not end in an ellipsis`);
    }
    return wrong;
  }, tooLong);
}

/** The languages whose cards keep the 64 px label column, 6 px from the value, in a panel of full width. */
const KEEP_THEIR_COLUMN: readonly string[] = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko'];

/** Windows, each with the least and the most the panel is wide in it, from its full width to its narrowest. */
const WINDOWS = [[1280, 560, 560], [1200, 500, 520], [1110, 410, 430], [1050, 350, 370], [993, 304, 314]] as const;

/** Tall enough that no list of fields scrolls. */
const TALL = 4000;

for (const language of INTERFACE_LOCALE_CODES) {
  test(`the extract panel and the cards it inserts keep every word and button in place at each width, in ${language} (inner#2466)`, async ({ page }) => {
    // Longer than the panel's room for it and than a 500 px card's beside the tags and Delete, its first word longer than the narrowest card.
    const name = 'how_the_women_whom_we_met_among_the_mountains remember that warm May morning';
    await inDocument(page, language, name, async () => {
      const panel = visibleSpace(page).getByTestId('doc-extract-panel');
      const items = panel.getByTestId('doc-extract-item');
      const cards = page.locator(`${DOCUMENT_EDITOR} [data-setting-card]`);
      const film = longestFilmStyle(language);
      for (const [nth, kind] of SETTING_KINDS.entries()) {
        const called = nth % 2 === 0 ? film.name : UNBROKEN_STYLE;
        await withStyle(page, nth % 2 === 0 ? { presetId: film.id } : { name: called });
        // A filled and an empty one with short values, and the two with a word longer than its cell.
        await answerExtract(page, [[...filledAndEmpty(kind), ...filledAndEmpty(kind, LONG_WORD)]]);
        await visibleSpace(page).getByTestId(`doc-rail-extract-${kind}`).click();
        await expect(items).toHaveCount(4);
        await expect(panel.getByTestId('doc-extract-style')).toContainText(called);
        await expect(panel.getByTestId('doc-extract-insert')).toBeEnabled();
        for (const [window, least, most] of WINDOWS) {
          await page.setViewportSize({ width: window, height: TALL });
          await expect.poll(async () => { const { width } = (await panel.boundingBox())!; return width >= least && width <= most; }, { intervals: [50] }).toBe(true);
          expect.soft(await wordsAstray(panel, [name, called]), `the ${kind} panel at ${String(least)} px`).toEqual([]);
          for (const at of [0, 1, 2, 3]) {
            const fields = await fieldsShown(items.nth(at), language, kind);
            expect.soft(fields.wrong, `item ${String(at)}, a ${kind}, at ${String(least)} px`).toEqual([]);
            if (least === 560 && KEEP_THEIR_COLUMN.includes(language)) expect.soft([...new Set(fields.valueStarts)], `where the values of item ${String(at)}, a ${kind}, start`).toEqual([70]);
          }
        }
        await page.setViewportSize({ width: 1280, height: 950 });
        if (nth === 0) {
          const shown = await shownOf(panel.getByText(name, { exact: true }));
          expect.soft(shown.box, 'the document\'s name shows').toBeGreaterThan(0);
          expect.soft(shown.box, `the document's name is cut short of its ${String(shown.words)} px`).toBeLessThan(shown.words);
        }
        await panel.getByTestId('doc-extract-insert').click();
        await page.getByTestId('doc-extract-insert-here').click();
        await expect(panel).toHaveCount(0);
        await expect(cards).toHaveCount(4 * (nth + 1));
        await expect(cards.last().getByTestId('doc-card-foot').getByText(called, { exact: true })).toHaveCount(2);
      }

      // With no panel over it the body is wider than one at the full width, and as wide as the panel was at the others.
      for (const [window, least, most] of WINDOWS) {
        await page.setViewportSize({ width: window, height: 950 });
        await expect.poll(async () => { const { width } = (await cards.first().boundingBox())!; return width >= least && (least === 560 || width <= most); }, { intervals: [50] }).toBe(true);
        expect.soft(await wordsAstray(cards), `the cards at ${String(least)} px`).toEqual([]);
        // The source's words wrap before anything else in the head takes another line.
        if (least >= 500) expect.soft(await deleteAstray(cards), `Delete on the cards at ${String(least)} px`).toEqual([]);
      }
    });
  });

  test(`the extract panel keeps a short document name whole, its words clear of its buttons and a long style name in place in a narrow body, in ${language} (inner#2466)`, async ({ page }) => {
    const name = 'Act 200';
    await inDocument(page, language, name, async () => {
      // The body narrows as a user narrows it: the Agent column dragged wider, the comments open beside the text.
      const handle = (await page.locator('[data-separator]').first().boundingBox())!;
      const by = 501 - (await page.getByTestId('agent-column-panel').boundingBox())!.width;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(handle.x, y);
      await page.mouse.down();
      await page.mouse.move(handle.x + (language === 'ar' ? -by : by), y, { steps: 10 });
      await page.mouse.up();

      // An extraction opens with the Project's default style, and keeps to none where there was none.
      await withStyle(page, { name: 'Noir' });
      const panel = await extractOne(page);
      await visibleSpace(page).getByTestId('doc-rail-comments').click();
      await expect(visibleSpace(page).getByTestId('doc-comment-rail')).toBeVisible();
      const width = (await panel.boundingBox())!.width;
      expect(width).toBeGreaterThanOrEqual(304);
      expect(width).toBeLessThanOrEqual(340);
      expect.soft(await wordsAstray(panel)).toEqual([]);

      const row = panel.locator(':scope > :has([data-testid="doc-extract-close"])');
      const shown = await shownOf(row.getByText(name, { exact: true }));
      expect(shown.words).toBeGreaterThan(0);
      // Less than a pixel short already draws the dots, which the rounded clientWidth and scrollWidth do not show.
      expect.soft(shown.box, `the name shows ${String(shown.box)} of its ${String(shown.words)} px`).toBeGreaterThanOrEqual(shown.words - 0.1);

      const film = longestFilmStyle(language);
      const styleButton = panel.getByTestId('doc-extract-style');
      for (const called of ['Noir', LONGEST_OWN_STYLE, film.name, UNBROKEN_STYLE]) {
        await withStyle(page, called === film.name ? { presetId: film.id } : { name: called });
        await expect(styleButton).toContainText(called);
        expect.soft(await styleButtonWrong(panel, called === LONGEST_OWN_STYLE || called === UNBROKEN_STYLE), `the button with "${called}"`).toEqual([]);
        if (called === 'Noir') {
          const short = await shownOf(styleButton.getByText(called, { exact: true }));
          expect.soft(short.box, 'a short name shows whole').toBeGreaterThanOrEqual(short.words - 0.1);
        }
      }

      // The menu has room to wrap the name the button cuts.
      await styleButton.click();
      const choices = page.getByRole('menuitem');
      await expect(choices.filter({ hasText: UNBROKEN_STYLE })).toBeVisible();
      await page.getByRole('menu').evaluate(async (menu) => { await Promise.all(menu.getAnimations().map((one) => one.finished)); });
      expect.soft(await wordsAstray(choices), 'the choices of the style menu').toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
    });
  });
}
