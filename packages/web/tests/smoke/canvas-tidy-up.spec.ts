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

import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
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
          data: { name: node.id.slice(0, 6), createdAt: Date.now(), createdBy: 'tidy-e2e', locked: false, attachments: [], ...node.data },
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
 * Whether every one of these nodes is drawn wholly inside the canvas.
 * @param ids - The nodes.
 * @returns True when they are.
 */
async function allInView(ids: readonly string[]): Promise<boolean> {
  const pane = (await visibleSpace(page).locator('.react-flow').boundingBox())!;
  for (const id of ids) {
    const node = visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
    const box = await node.count() === 1 ? await node.boundingBox() : null;
    if (box === null || box.x < pane.x || box.y < pane.y || box.x + box.width > pane.x + pane.width || box.y + box.height > pane.y + pane.height) return false;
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
