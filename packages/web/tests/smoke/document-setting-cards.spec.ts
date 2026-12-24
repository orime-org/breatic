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
import { INTERFACE_LOCALE_CODES } from '@breatic/shared';
import { expect, type Locator, type Page, type Route } from 'playwright/test';

import { openFreshDocument, test } from '../helpers/bubble-bar';
import { inLanguage } from '../helpers/language';
import { openSmokeProject } from '../helpers/project';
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
 * The extract panel's buttons at its end that stand outside its own frame.
 * @param panel - The panel.
 * @returns Each with how far it stands out.
 */
async function buttonsOutside(panel: Locator): Promise<string[]> {
  return panel.evaluate((el) => {
    const frame = el.getBoundingClientRect();
    return ['doc-extract-close', 'doc-extract-insert'].flatMap((id) => {
      const box = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      const out = Math.max(frame.left - box.left, box.right - frame.right, frame.top - box.top, box.bottom - frame.bottom);
      return out > 0 ? [`${id} leaves the panel by ${out.toFixed(1)} px`] : [];
    });
  });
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

for (const language of INTERFACE_LOCALE_CODES) {
  test(`the extract panel holds its buttons in its own frame and cuts a long document name, in ${language} (inner#2466)`, async ({ page }) => {
    const name = 'How the women whom we met among the mountains remember that warm May morning';
    await inDocument(page, language, name, async () => {
      const panel = await extractOne(page);
      expect((await panel.boundingBox())!.width).toBe(560);
      const shown = await shownOf(panel.getByText(name, { exact: true }));
      expect.soft(shown.box, 'the name shows').toBeGreaterThan(0);
      expect.soft(shown.box, `the name is cut short of its ${String(shown.words)} px`).toBeLessThan(shown.words);
      expect(await buttonsOutside(panel)).toEqual([]);
    });
  });

  test(`the extract panel's top row keeps a short document name whole and its words clear of the close button in a narrow body, in ${language} (inner#2466)`, async ({ page }) => {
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

      const panel = await extractOne(page);
      await visibleSpace(page).getByTestId('doc-rail-comments').click();
      await expect(visibleSpace(page).getByTestId('doc-comment-rail')).toBeVisible();
      const width = (await panel.boundingBox())!.width;
      expect(width).toBeGreaterThanOrEqual(304);
      expect(width).toBeLessThanOrEqual(340);
      expect.soft(await buttonsOutside(panel)).toEqual([]);

      const row = panel.locator(':scope > :has([data-testid="doc-extract-close"])');
      const shown = await shownOf(row.getByText(name, { exact: true }));
      expect(shown.words).toBeGreaterThan(0);
      // Less than a pixel short already draws the dots, which the rounded clientWidth and scrollWidth do not show.
      expect.soft(shown.box, `the name shows ${String(shown.box)} of its ${String(shown.words)} px`).toBeGreaterThanOrEqual(shown.words - 0.1);
      expect(await row.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const close = el.querySelector('[data-testid="doc-extract-close"]')!.getBoundingClientRect();
        const wrong: string[] = [];
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
          for (const word of (text.textContent ?? '').matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            for (const box of range.getClientRects()) {
              const out = Math.max(bounds.left - box.left, box.right - bounds.right, bounds.top - box.top, box.bottom - bounds.bottom);
              const across = Math.min(box.right, close.right) - Math.max(box.left, close.left);
              const down = Math.min(box.bottom, close.bottom) - Math.max(box.top, close.top);
              if (out > 1) wrong.push(`${word[0]} leaves the row by ${out.toFixed(1)} px`);
              if (across > 1 && down > 1) wrong.push(`${word[0]} covers ${across.toFixed(1)} px of the close button`);
            }
          }
        }
        return wrong;
      })).toEqual([]);
    });
  });
}
