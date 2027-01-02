// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Tidy up on the canvas, and Arrange by connections (inner#1858), in a real
 * browser.
 *
 * The unit tests pin where every node goes; this file walks what a person
 * does: press the button, look at the canvas, take it back, press it again,
 * and arrange a selection.
 *
 *   pnpm --filter @breatic/web test:smoke tests/smoke/canvas-tidy-up.spec.ts
 */
import { randomUUID } from 'node:crypto';

import { devices, expect, type Page } from 'playwright/test';

import { CANVAS_SPACE, TEXT_BODY, liveModuleUrl } from '../helpers/live-module';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

/** Undo is Control on Windows and Cmd on a Mac, as `canvas-selection-toolbar.spec.ts` explains. */
const USER_AGENT = process.platform === 'darwin'
  ? devices['Desktop Chrome'].userAgent.replace(/\(Windows[^)]*\)/, '(Macintosh; Intel Mac OS X 10_15_7)')
  : devices['Desktop Chrome'].userAgent;

interface Seed {
  id: string;
  type?: string;
  x: number;
  y: number;
  parentId?: string;
  data?: Record<string, unknown>;
}

let page: Page;
let spaceId = '';

/**
 * Writes nodes and links into the canvas on screen.
 * @param nodes - The nodes.
 * @param links - Pairs of node ids, upstream first.
 */
async function build(nodes: readonly Seed[], links: ReadonlyArray<readonly [string, string]>): Promise<void> {
  const url = await liveModuleUrl(page, CANVAS_SPACE);
  await page.evaluate(
    async ({ at, project, space, given, pairs }) => {
      const canvas = (await import(/* @vite-ignore */ at)) as {
        addNode: (p: string, s: string, n: unknown) => void;
        addEdge: (p: string, s: string, e: unknown) => boolean;
      };
      for (const node of given) {
        canvas.addNode(project, space, {
          id: node.id,
          type: node.type ?? 'image',
          position: { x: node.x, y: node.y },
          ...(node.parentId !== undefined && { parentId: node.parentId }),
          data: { name: node.id.slice(0, 6), createdAt: Date.now(), createdBy: crypto.randomUUID(), locked: false, attachments: [], ...node.data },
        });
      }
      pairs.forEach(([source, target], index) => {
        canvas.addEdge(project, space, { id: `${source}-${target}`, source, target, createdAt: Date.now() + index });
      });
    },
    { at: url, project: smokeProjectId(), space: spaceId, given: [...nodes], pairs: links.map(([a, b]) => [a, b] as [string, string]) },
  );
}

/**
 * Where the document has every node.
 * @returns Positions by id.
 */
async function places(): Promise<Record<string, { x: number; y: number }>> {
  const url = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([at, project, space]) => {
      const canvas = (await import(/* @vite-ignore */ at!)) as {
        readCanvasGraph: (p: string, s: string) => { nodes: Array<{ id: string; position: { x: number; y: number } }> };
      };
      return Object.fromEntries(canvas.readCanvasGraph(project!, space!).nodes.map((node) => [node.id, { ...node.position }]));
    },
    [url, smokeProjectId(), spaceId],
  );
}

/**
 * Whether every one of these nodes is drawn wholly inside the canvas, clear
 * of the menu at its left and the toolbar at its bottom.
 * @param ids - The nodes.
 * @returns True when they are.
 */
async function allInView(ids: readonly string[]): Promise<boolean> {
  const pane = (await visibleSpace(page).locator('.react-flow').boundingBox())!;
  const menu = (await page.getByTestId('left-floating-menu').boundingBox())!;
  const toolbar = (await page.getByTestId('viewport-toolbar').boundingBox())!;
  for (const id of ids) {
    const node = visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
    const box = await node.count() === 1 ? await node.boundingBox() : null;
    if (box === null || box.x < menu.x + menu.width || box.y < pane.y || box.x + box.width > pane.x + pane.width || box.y + box.height > toolbar.y) return false;
  }
  return true;
}

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1680, height: 950 }, userAgent: USER_AGENT });
  await openSmokeProject(page);
  spaceId = await createSpace(page, 'canvas', `tidy-e2e-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  await deleteSpace(page, spaceId);
  await page.close();
});

test('Tidy up lays the canvas out along its connections, shows all of it, and one undo takes it back', async () => {
  const button = page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Tidy up', exact: true });
  await expect(button).toBeDisabled();

  const [script, shotA, shotB, film, alone, locked, note, group, member] = Array.from({ length: 9 }, () => randomUUID()) as [string, string, string, string, string, string, string, string, string];
  await build(
    [
      { id: film, x: 0, y: 0 },
      { id: shotB, x: 200, y: 900 },
      { id: shotA, x: 150, y: 120 },
      { id: script, x: 1600, y: 500 },
      { id: alone, x: 900, y: 40 },
      { id: locked, x: 2600, y: 300, data: { locked: true } },
      { id: note, type: 'annotation', x: 1650, y: 560, data: { content: 'Keep the opening line', authorId: 'tidy-e2e' } },
      { id: group, type: 'group', x: 700, y: 1500, data: { width: 340, height: 260 } },
      { id: member, x: 24, y: 24, parentId: group },
    ],
    [[script, shotA], [script, shotB], [shotA, film], [shotB, film], [film, member]],
  );
  await expect(button).toBeEnabled();
  const before = await places();

  await button.click();

  await expect.poll(async () => (await places())[script]).not.toEqual(before[script]);
  const now = await places();
  // Left to right: the script, its two shots in one column, the film, then the Group that holds what the film feeds.
  expect(now[shotA]!.x).toBe(now[shotB]!.x);
  expect(now[shotA]!.x).toBeGreaterThan(now[script]!.x + 288);
  expect(now[film]!.x).toBeGreaterThan(now[shotA]!.x + 288);
  expect(now[group]!.x).toBeGreaterThan(now[film]!.x + 288);
  expect(now[member]).toEqual({ x: 24, y: 24 });
  // The unconnected node goes under the flow; the locked one stays; the note stays on the script.
  expect(now[alone]!.y).toBeGreaterThan(Math.max(now[shotA]!.y, now[shotB]!.y));
  expect(now[locked]).toEqual(before[locked]);
  expect({ x: now[note]!.x - now[script]!.x, y: now[note]!.y - now[script]!.y }).toEqual({ x: 50, y: 60 });
  await expect.poll(() => allInView(Object.keys(now))).toBe(true);

  await button.click();
  await page.waitForTimeout(500);
  expect(await places()).toEqual(now);

  // The second press wrote nothing, so one undo takes back the first.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(places).toEqual(before);

  // Fit frames the canvas in the same room.
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await expect.poll(() => allInView(Object.keys(before))).toBe(true);
});

test('Tidy up leaves each node the room it draws, its row of results included, and a second press moves nothing', async () => {
  const result = { content: `${new URL(page.url()).origin}/icon-512.png`, coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 };
  const [source, sound, model, web, strip, wide, text, tiny, several, last] = Array.from({ length: 10 }, () => randomUUID()) as [string, string, string, string, string, string, string, string, string, string];
  const column = [sound, model, web, strip, wide, text, tiny, several, last];
  const words = 'A quiet harbour at dawn, seen from the window of the last tram. '.repeat(5);
  await build(
    [
      { id: source, x: 0, y: 0 },
      { id: sound, type: 'audio', x: 500, y: 0, data: { content: result.content } },
      { id: model, type: '3d', x: 500, y: 300, data: { content: result.content } },
      { id: web, type: 'web', x: 500, y: 600, data: { content: 'about:blank' } },
      { id: strip, x: 500, y: 900, data: { mediaWidth: 3000, mediaHeight: 300 } },
      { id: wide, type: 'video', x: 500, y: 1200, data: { mediaWidth: 2560, mediaHeight: 1080 } },
      { id: text, type: 'text', x: 500, y: 1420, data: { content: words } },
      { id: tiny, type: 'group', x: 500, y: 1470, data: { width: 40, height: 40 } },
      { id: several, x: 500, y: 1500, data: { content: result.content, mediaWidth: 512, mediaHeight: 512, selectedResult: 0, results: Array.from({ length: 4 }, () => ({ status: 'done', result })) } },
      { id: last, x: 500, y: 2000 },
    ],
    column.map((id) => [source, id] as const),
  );
  const canvas = visibleSpace(page);
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Tidy up', exact: true }).click();
  await expect.poll(() => allInView([source, ...column])).toBe(true);
  const now = await places();
  const zoom = await canvas.locator('.react-flow__viewport').evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);

  // Each node is as tall as the layout took it for: 48 is left under it.
  for (const [index, id] of column.slice(0, -1).entries()) {
    if (id === several) continue;
    const box = (await canvas.locator(`.react-flow__node[data-id="${id}"]`).boundingBox())!;
    const gap = now[column[index + 1]!]!.y - now[id]!.y - box.height / zoom;
    expect(gap, `under node ${String(index)}`).toBeGreaterThan(47);
    expect(gap, `under node ${String(index)}`).toBeLessThan(49);
  }

  // The row of results stays clear of the next node at 100% and at the zoom it reaches farthest at.
  for (const percent of [100, 50]) {
    await page.getByTestId('zoom-readout-trigger').click();
    await page.getByTestId(`zoom-preset-${String(percent)}`).click();
    await page.waitForTimeout(400);
    const pane = (await canvas.locator('.react-flow').boundingBox())!;
    const node = canvas.locator(`.react-flow__node[data-id="${several}"]`);
    for (let turn = 0; turn < 40; turn += 1) {
      const box = await node.count() === 1 ? await node.boundingBox() : null;
      if (box !== null && box.y > pane.y + 40 && box.y + box.height < pane.y + pane.height - 250) break;
      await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
      await page.mouse.wheel(0, box !== null && box.y < pane.y + 40 ? -200 : 200);
      await page.waitForTimeout(60);
    }
    const row = (await node.getByTestId('node-result-strip').boundingBox())!;
    const next = (await canvas.locator(`.react-flow__node[data-id="${last}"]`).boundingBox())!;
    expect(row.y + row.height, `at ${String(percent)}%`).toBeLessThan(next.y);
  }

  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Tidy up', exact: true }).click();
  await page.waitForTimeout(500);
  expect(await places()).toEqual(now);
});

test('Tidy up leaves text changed out of sight the room its words draw, in any script', async () => {
  // Each line count is decided by the browser's own wrapping, so many lengths in several scripts.
  const passages = [
    'A quiet harbour at dawn, seen from the window of the last tram. ',
    'QUIET HARBOUR AT DAWN SEEN FROM THE WINDOW ',
    'Тихая гавань на рассвете, увиденная из окна последнего трамвая. ',
    'Donaudampfschifffahrtsgesellschaft und ein stiller Hafen im Morgengrauen. ',
    '清晨安静的港口，从最后一班电车的窗口望出去。',
    'ميناء هادئ عند الفجر كما يُرى من نافذة آخر ترام. ',
    'ท่าเรืออันเงียบสงบยามรุ่งสางมองจากหน้าต่างรถรางคันสุดท้าย ',
  ];
  const texts = passages.flatMap((passage) => [5, 8, 11].map((times) => ({ id: randomUUID(), words: passage.repeat(times) })));
  const source = randomUUID();
  const last = randomUUID();
  await build(
    [
      { id: source, x: 0, y: 0 },
      // Far apart, so all are off screen; each is drawn once as it arrives, in the script of these words.
      ...texts.map(({ id }, index) => ({ id, type: 'text', x: 500, y: 6000 * (index + 1), data: { content: 'Quiet harbour' } })),
      // Far to the right: the canvas opens on the middle of its first nodes, which then holds none of the texts.
      { id: last, x: 60_000, y: 6000 * (texts.length + 1) },
    ],
    [...texts.map(({ id }) => id), last].map((id) => [source, id] as const),
  );
  const button = page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Tidy up', exact: true });
  const canvas = visibleSpace(page);
  await expect(canvas.locator('.react-flow__node').filter({ hasText: 'Quiet harbour' })).toHaveCount(0);
  await page.evaluate(
    async ({ canvasAt, bodyAt, project, space, given }) => {
      const { getTextBody } = (await import(/* @vite-ignore */ canvasAt)) as { getTextBody: (p: string, s: string, id: string) => unknown };
      const { writePlainTextIntoBody } = (await import(/* @vite-ignore */ bodyAt)) as { writePlainTextIntoBody: (body: unknown, words: string) => void };
      for (const { id, words } of given) writePlainTextIntoBody(getTextBody(project, space, id), words);
    },
    { canvasAt: await liveModuleUrl(page, CANVAS_SPACE), bodyAt: await liveModuleUrl(page, TEXT_BODY), project: smokeProjectId(), space: spaceId, given: texts },
  );
  // Nothing draws the new words, so only the canvas can have asked for their fonts.
  await expect.poll(() => page.evaluate(() => [...document.fonts].some((face) => face.family.includes('Noto Sans Thai') && face.status === 'loaded'))).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  await button.click();
  await expect.poll(() => allInView([source, ...texts.map(({ id }) => id), last])).toBe(true);
  const now = await places();

  const heights: number[] = [];
  for (const [index, { id }] of texts.entries()) {
    const drawn = await canvas.locator(`.react-flow__node[data-id="${id}"]`).evaluate((element) => (element as HTMLElement).offsetHeight);
    heights.push(drawn);
    expect(now[texts[index + 1]?.id ?? last]!.y - now[id]!.y - drawn, `under ${passages[Math.floor(index / 3)]} (${String(drawn)})`).toBe(48);
  }
  // The passages do draw at many heights, or this proves nothing.
  expect(new Set(heights).size).toBeGreaterThan(5);

  await button.click();
  await page.waitForTimeout(500);
  expect(await places()).toEqual(now);
});

test('By connections arranges only what is selected', async () => {
  const [first, second, other] = Array.from({ length: 3 }, () => randomUUID()) as [string, string, string];
  await build([{ id: second, x: 0, y: 0 }, { id: first, x: 80, y: 420 }, { id: other, x: 1400, y: 0 }], [[first, second], [second, other]]);
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await expect.poll(() => allInView([first, second, other])).toBe(true);
  const box = async (id: string): Promise<{ x: number; y: number; width: number; height: number }> =>
    (await visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`).boundingBox())!;
  await page.waitForTimeout(400);
  const top = await box(second);
  const bottom = await box(first);
  await page.mouse.move(top.x - 20, top.y - 20);
  await page.mouse.down();
  await page.mouse.move(bottom.x + bottom.width + 20, bottom.y + bottom.height + 20, { steps: 10 });
  await page.mouse.up();

  await page.getByTestId('group-toolbar-arrange').click();
  await page.getByTestId('group-toolbar-arrange-flow').click();

  await expect.poll(async () => (await places())[first]).toEqual({ x: 0, y: 0 });
  const now = await places();
  expect(now[second]!.x).toBeGreaterThan(288);
  expect(now[second]!.y).toBe(0);
  expect(now[other]).toEqual({ x: 1400, y: 0 });
});
