// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node holding many results, drawn in a real browser (inner#2467): where the strip opens, where a cell's preview opens,
 * and the name and size over each node once the canvas is zoomed out. The nodes are written into the document and their
 * pictures drawn here, so no model runs.
 */
import { expect, type Locator } from 'playwright/test';

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { test } from '../helpers/slot';
import { deleteSpace, visibleSpace } from '../helpers/space';
import { openCanvas, type Canvas } from '../helpers/video-canvas';

/** A made-up host whose pictures this case answers itself. */
const MEDIA_HOST = 'https://result-strip.example.test';

/** What the drawn pictures measure. */
const WIDE = { width: 900, height: 220 };

test.use({ viewport: { width: 1680, height: 1050 } });

/**
 * Write one picture node holding a run of results into the canvas.
 * @param c - The canvas.
 * @param id - The node's id and name.
 * @param x - Its flow x.
 * @param count - How many results it holds.
 * @param selectedResult - The one it shows.
 */
async function addResults(c: Canvas, id: string, x: number, count: number, selectedResult: number): Promise<void> {
  const content = `${MEDIA_HOST}/${id}.svg`;
  const node = {
    id, type: 'image', position: { x, y: 0 },
    data: {
      name: id, content, ...WIDE, selectedResult,
      results: Array.from({ length: count }, () => ({ status: 'done', result: { content, coverUrl: null, ...WIDE, duration: null, mimeType: 'image/png', size: 10 } })),
    },
  };
  const at = await liveModuleUrl(c.page, CANVAS_SPACE);
  await c.page.evaluate(async ([pid, sid, url, json]) => {
    const canvas = await import(/* @vite-ignore */ url) as { addNode: (p: string, s: string, n: unknown) => void };
    canvas.addNode(pid, sid, JSON.parse(json));
  }, [c.projectId, c.spaceId, at, JSON.stringify(node)] as [string, string, string, string]);
}

/**
 * Where an element is drawn.
 * @param of - The element.
 * @returns Its box.
 * @throws {Error} When it is not drawn.
 */
async function box(of: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const at = await of.boundingBox();
  if (at === null) throw new Error('the element is not on screen');
  return at;
}

test('a long strip opens on the result in use, and a preview leaves every row free to point at', async ({ page }, info) => {
  await page.route(`${MEDIA_HOST}/**`, (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="220"><rect width="450" height="220" fill="#38c"/></svg>',
  }));
  const c = await openCanvas(page, 'result-strip', info.outputPath());
  try {
    if (await page.getByTestId('agent-toggle').getAttribute('aria-pressed') === 'true') await page.getByTestId('agent-toggle').click();
    await addResults(c, 'many', 0, 35, 32);
    await addResults(c, 'rows', 640, 20, 0);
    await page.getByRole('button', { name: 'Fit to viewport' }).click();
    const many = visibleSpace(page).locator('.react-flow__node[data-id="many"]');
    const rows = visibleSpace(page).locator('.react-flow__node[data-id="rows"]');

    // The fifth row holds the result in use: it shows whole inside the scroller.
    await expect(many.getByTestId('node-result-32')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => {
      const [view, held] = [await box(many.getByTestId('result-scroll')), await box(many.getByTestId('node-result-32'))];
      return held.y >= view.y - 0.5 && held.y + held.height <= view.y + view.height + 0.5;
    }).toBe(true);

    // Pointed at in the third row, the preview still opens over the node's own picture, 4px above the first row.
    await rows.getByTestId('node-result-17').hover();
    const preview = page.getByTestId('hover-preview-content');
    await expect(preview).toBeVisible();
    const first = await box(rows.getByTestId('node-result-1'));
    await expect.poll(async () => {
      const card = await box(preview);
      return Math.abs(first.y - 4 - (card.y + card.height));
    }).toBeLessThan(1);
    const over = { x: first.x + first.width / 2, y: first.y + first.height / 2 };
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('data-testid'), over)).toBe('node-result-1');

    // A picture four times as wide as it is tall shows whole in its square.
    const square = await box(rows.getByTestId('node-result-1'));
    const picture = await box(rows.getByTestId('node-result-1').locator('img'));
    expect(picture.width).toBeLessThanOrEqual(square.width);
    expect(picture.width / picture.height).toBeCloseTo(WIDE.width / WIDE.height, 0);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('zoomed out, a node keeps its name and drops the size that no longer fits beside it', async ({ page }, info) => {
  await page.route(`${MEDIA_HOST}/**`, (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="220"><rect width="900" height="220" fill="#38c"/></svg>',
  }));
  const c = await openCanvas(page, 'label-line', info.outputPath());
  try {
    await addResults(c, 'SPLIT-24-harbour-at-dusk', 0, 1, 0);
    await page.getByRole('button', { name: 'Fit to viewport' }).click();
    const node = visibleSpace(page).locator('.react-flow__node[data-id="SPLIT-24-harbour-at-dusk"]');
    const line = node.getByTestId('node-label-line');
    const name = node.getByTestId('node-header-name');
    const size = node.getByTestId('node-resolution-badge');

    /**
     * Whether the size is drawn: on the name's line, which clips a second one away.
     * @returns True when it is.
     */
    const sizeShows = async (): Promise<boolean> => {
      const [at, on] = [await box(size), await box(line)];
      return at.y < on.y + on.height / 2;
    };
    expect(await sizeShows()).toBe(true);
    const card = await box(node.getByTestId('image-node'));
    const drawn = await box(size);
    expect(Math.abs(drawn.x + drawn.width - (card.x + card.width))).toBeLessThan(1);

    const middle = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
    await page.mouse.move(middle.x, middle.y);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 40 && (await box(node.getByTestId('image-node'))).width > 140; turn++) {
      await page.mouse.wheel(0, 40);
      const [label, digits] = [await box(name), await box(size)];
      // At no zoom are the two drawn over each other.
      if (await sizeShows()) expect(label.x + label.width).toBeLessThanOrEqual(digits.x + 1);
    }
    await page.keyboard.up('Control');
    expect((await box(node.getByTestId('image-node'))).width).toBeLessThanOrEqual(140);
    expect(await sizeShows()).toBe(false);
    // The name is whole: nothing of it is cut.
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Wider than the card by now, it still starts at the card's corner and runs past the other.
    const [label, now] = [await box(node.getByTestId('node-header')), await box(node.getByTestId('image-node'))];
    expect(label.width).toBeGreaterThan(now.width);
    expect(Math.abs(label.x - now.x)).toBeLessThan(1);
  } finally {
    await deleteSpace(page, c.spaceId);
  }
});

test('a draft with a long name keeps its days-left mark down to a card 230px wide, the size going first', async ({ page }, info) => {
  await page.route(`${MEDIA_HOST}/**`, (route) => route.abort());
  const c = await openCanvas(page, 'draft-mark', info.outputPath());
  try {
    const name = 'The harbour at dusk with every fishing boat coming home';
    const node = {
      id: 'draft', type: 'video', position: { x: 0, y: 0 },
      data: {
        name, content: `${MEDIA_HOST}/draft.mp4`, mediaWidth: 854, mediaHeight: 480,
        draft: { taskId: '11111111-2222-4333-8444-555555555555', resultIndex: 0, createdAt: Date.now(), duration: 8, aspectRatio: '16:9', videoSeconds: 0 },
      },
    };
    const at = await liveModuleUrl(c.page, CANVAS_SPACE);
    await page.evaluate(async ([pid, sid, url, json]) => {
      const canvas = await import(/* @vite-ignore */ url) as { addNode: (p: string, s: string, n: unknown) => void };
      canvas.addNode(pid, sid, JSON.parse(json));
    }, [c.projectId, c.spaceId, at, JSON.stringify(node)] as [string, string, string, string]);
    await page.getByRole('button', { name: 'Fit to viewport' }).click();
    const drawn = visibleSpace(page).locator('.react-flow__node[data-id="draft"]');
    const mark = drawn.getByTestId('draft-badge');
    await expect(mark).toContainText('days left');
    const card = await box(drawn);
    await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
    await page.keyboard.down('Control');
    let seen = 0;
    for (let turn = 0; turn < 60 && (await box(drawn)).width > 236; turn++) {
      await page.mouse.wheel(0, 20);
      const [now, label, days] = [await box(drawn), await box(drawn.getByTestId('node-header-name')), await box(mark)];
      if (now.width > 300) continue;
      seen++;
      const line = await box(drawn.getByTestId('node-label-line'));
      expect(days.y, `the mark is on the name's line on a card ${String(Math.round(now.width))}px wide`).toBeLessThan(line.y + line.height / 2);
      expect(label.x + label.width, 'the name stops short of the mark').toBeLessThanOrEqual(days.x + 1);
      expect(Math.abs(days.x + days.width - (now.x + now.width)), 'the mark keeps to the right corner').toBeLessThan(1);
    }
    expect(seen).toBeGreaterThan(1);
  } finally {
    // Held through a failed step, it would turn the clean-up's clicks into context clicks.
    await page.keyboard.up('Control');
    await deleteSpace(page, c.spaceId);
  }
});
