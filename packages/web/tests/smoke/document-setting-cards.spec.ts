// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Extracting setting cards in a document (inner#2142 design 14): extract,
 * insert at the end, change a field, extract again after the script changed,
 * insert again: a fresh card goes at the end, the card already there keeps
 * the user's words, and one undo takes the fresh card away. The text tool is answered with fixed frames; the editor, the panel,
 * the cards and the collaboration underneath are the real ones.
 */
import { expect, type Page, type Route } from 'playwright/test';

import { openFreshDocument, test } from '../helpers/bubble-bar';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';

/**
 * A character item as the extract tool streams it.
 * @param fields - The fields it fills.
 * @returns The item.
 */
function lin(fields: Record<string, string>): Record<string, unknown> {
  return {
    name: 'Lin Xia',
    skipped: false,
    skipReason: '',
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
