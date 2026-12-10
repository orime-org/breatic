// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Real runs of a generation that asks for several results (inner#2037): the panel's count control prices the run,
 * the run lands its results on the node, the strip under the node shows one cell per result, picking a cell puts
 * that result on the node and splitting places one node per successful result in a group of its own. It spends
 * credits, so every case carries @needs-model; each run uses the panel's cheapest model at its lowest resolution,
 * quality and duration, since the assertions hold at any tier.
 */
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { openSmokeProject } from '../helpers/project';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';
import { seedNode } from '../helpers/mini-tool';
import { historyOf } from '../helpers/request-bodies';
import { pickVideoDuration } from '../helpers/video-params';

test.use({ viewport: { width: 1600, height: 1000 } });

/** A generate node's type. */
type Kind = 'image' | 'video' | 'audio';

/** The cheapest model of each panel's default mode (config/provider/media/*.yaml) and its lowest settings. */
const CHEAPEST: Record<Kind, { model: string; execute: string; credit: string }> = {
  image: { model: 'gpt-image-2.6-sunburst-text-to-image', execute: 'generate-execute', credit: 'generate-credit' },
  video: { model: 'gemini-omni-1.1-flash-text-to-video', execute: 'generate-video-execute', credit: 'generate-video-credit' },
  // The sound-effect mode's cheapest at its shortest length: one second, billed as three.
  audio: { model: 'sonilo-sfx-v1', execute: 'generate-audio-execute', credit: 'generate-audio-rate' },
};

/** How long a run may take to settle every result: the video model's generation_time is 600s per result. */
const GENERATION_WAIT_MS = 1_200_000;

let page: Page;
let projectId = '';
let spaceId = '';
/** The task ids the page's generation requests were answered with. */
const taskIds: string[] = [];

interface NodeView {
  id: string;
  type: string;
  parentId?: string;
  data: {
    name?: string;
    content?: string;
    results?: ({ status: 'done'; result: { content: string } } | { status: 'failed'; reason: string })[];
    selectedResult?: number;
    taskCounts?: { running: number; done: number; failed: number };
  };
}

/** The open Space's nodes and edges. */
async function graph(): Promise<{ nodes: NodeView[]; edges: { source: string; target: string }[] }> {
  const at = await liveModuleUrl(page, CANVAS_SPACE);
  return page.evaluate(
    async ([pid, sid, url]: [string, string, string]) => {
      const canvas = (await import(/* @vite-ignore */ url)) as { readCanvasGraph: (p: string, s: string) => unknown };
      return JSON.parse(JSON.stringify(canvas.readCanvasGraph(pid, sid)));
    },
    [projectId, spaceId, at] as [string, string, string],
  );
}

/** One node as the document holds it. */
async function nodeOf(nodeId: string): Promise<NodeView> {
  const node = (await graph()).nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`no node ${nodeId}`);
  return node;
}

/** Close any panel and fit every node into view. */
async function fit(): Promise<void> {
  await page.keyboard.press('Escape');
  await page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Fit to viewport', exact: true }).click();
  await page.waitForTimeout(600);
}

/** The node's element on the visible canvas. */
function nodeEl(nodeId: string): ReturnType<typeof visibleSpace> {
  return visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`);
}

/** Seed an empty node and open its generate panel on the cheapest model and tier, the prompt typed in. */
async function openCheapestPanel(nodeId: string, kind: Kind, name: string): Promise<void> {
  // The panel hangs below its node, so the node sits high on the canvas.
  await seedNode(page, { projectId, spaceId }, nodeId, kind, 0, { name, state: 'idle' });
  await fit();
  await nodeEl(nodeId).click({ button: 'right' });
  await page.getByTestId('node-menu-generate').click();
  await expect(page.getByTestId(CHEAPEST[kind].execute)).toBeVisible({ timeout: 15_000 });
  if (kind === 'audio') {
    await page.getByTestId('generate-audio-mode-trigger').click();
    await page.getByTestId('generate-audio-mode-sfx').click();
  }
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId(`generate-model-option-${CHEAPEST[kind].model}`).click();
  if (kind === 'image') {
    await page.getByTestId('generate-ratio-trigger').click();
    await page.getByTestId('generate-resolution-option-1k').click();
    await page.getByTestId('generate-param-quality-option-low').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('generate-ratio-trigger')).toHaveAttribute('data-state', 'closed');
  } else if (kind === 'audio') {
    await page.getByTestId('generate-audio-settings-trigger').click();
    await page.getByTestId('generate-audio-duration-option-1').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('generate-audio-settings-trigger')).toHaveAttribute('data-state', 'closed');
  } else {
    await page.getByTestId('generate-video-params-trigger').click();
    await page.getByTestId('generate-video-resolution-option-360p').click();
    await pickVideoDuration(page, 3);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('generate-video-params-trigger')).toHaveAttribute('data-state', 'closed');
  }
  await visibleSpace(page).getByTestId('generate-prompt-editor').locator('.ProseMirror').click();
  await page.keyboard.type(kind === 'audio' ? 'rain on a tin roof' : 'a red apple on a white table');
}

/** The numbers the credit line shows. */
async function creditNumbers(kind: Kind): Promise<number[]> {
  const text = await page.getByTestId(CHEAPEST[kind].credit).innerText();
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/**
 * Open the count pill on the open panel and pick a count from its list.
 * @param count - The count to pick.
 */
async function pickCount(count: 1 | 2 | 4): Promise<void> {
  const pill = page.getByTestId('generate-output-count');
  await pill.click();
  const row = page.getByTestId(`generate-output-count-${String(count)}`);
  await expect(row).toBeVisible();
  // Each row holds one digit, so the list is no wider than the pill it opens from (2px for its border).
  const list = row.locator('xpath=ancestor::*[@data-radix-popper-content-wrapper][1]/*[1]');
  const [pillBox, listBox] = await Promise.all([pill.boundingBox(), list.boundingBox()]);
  expect(listBox!.width).toBeLessThanOrEqual(pillBox!.width + 2);
  await row.click();
  await expect(page.getByTestId('generate-output-count')).toHaveText(String(count));
}

/**
 * Pick a count on the open panel, press Generate and wait until the run's results have all settled.
 * @returns The node as the document holds it then.
 */
async function runWithCount(nodeId: string, kind: Kind, count: 1 | 2 | 4): Promise<NodeView> {
  await pickCount(count);
  const button = page.getByTestId(CHEAPEST[kind].execute);
  await expect(button).toBeEnabled({ timeout: 20_000 });
  const before = taskIds.length;
  await button.click();
  await expect.poll(() => taskIds.length, { timeout: 30_000 }).toBe(before + 1);
  let node: NodeView | undefined;
  await expect
    .poll(
      async () => {
        node = await nodeOf(nodeId);
        const running = node.data.taskCounts?.running ?? 0;
        if (running > 0) return 'waiting';
        if (count === 1) return node.data.content ? 'settled' : (node.data.taskCounts?.failed ?? 0) > 0 ? 'failed' : 'waiting';
        return node.data.results?.length === count ? 'settled' : (node.data.taskCounts?.failed ?? 0) > 0 ? 'failed' : 'waiting';
      },
      { timeout: GENERATION_WAIT_MS, intervals: [5_000] },
    )
    .not.toBe('waiting');
  console.warn(`task ${taskIds[before]} on ${kind} node ${nodeId}: ${JSON.stringify({ taskCounts: node?.data.taskCounts, results: node?.data.results?.map((c) => c.status === 'done' ? 'done' : `failed: ${c.reason}`) })}`);
  if (!node) throw new Error('no node');
  return node;
}

/** The indexes of a node's done cells. */
function doneIndexes(node: NodeView): number[] {
  return (node.data.results ?? []).flatMap((cell, index) => (cell.status === 'done' ? [index] : []));
}

/**
 * Press the node's split button `times` times and check each press built a group of its own, with its members and
 * their edges, the button staying pressable.
 */
async function splitAndCheck(nodeId: string, name: string, done: number, times = 1): Promise<void> {
  const split = nodeEl(nodeId).getByTestId('node-result-split');
  for (let press = 1; press <= times; press++) {
    await expect(split).toBeEnabled();
    await split.click();
    await expect.poll(async () => (await graph()).nodes.filter((n) => n.type === 'group' && n.data.name === `SPLIT-${name}`).length)
      .toBe(press);
  }
  await expect(split).toBeEnabled();
  const { nodes, edges } = await graph();
  const groups = nodes.filter((n) => n.type === 'group' && n.data.name === `SPLIT-${name}`);
  expect(groups).toHaveLength(times);
  const original = nodes.find((n) => n.id === nodeId)!;
  const doneContents = (original.data.results ?? []).flatMap((cell) => (cell.status === 'done' ? [cell.result.content] : []));
  const members = groups.flatMap((group) => {
    const inGroup = nodes.filter((n) => n.parentId === group.id);
    expect(inGroup).toHaveLength(done);
    expect(inGroup.map((m) => m.data.content).sort()).toEqual([...doneContents].sort());
    return inGroup;
  });
  const fromOriginal = edges.filter((e) => e.source === nodeId && members.some((m) => m.id === e.target));
  expect(fromOriginal).toHaveLength(done * times);
  // Each split node's content is in its history, read through the app's own history route; the request that writes
  // it is not awaited by the split, so the read is polled.
  for (const member of members) {
    await expect.poll(async () => (await historyOf(page, projectId, member.id)).map((entry) => entry.content), { timeout: 15_000 })
      .toEqual([member.data.content]);
  }
}

test.beforeEach(async ({ page: given }) => {
  page = given;
  taskIds.length = 0;
  page.on('response', async (response) => {
    const request = response.request();
    if (request.method() !== 'POST' || !/\/canvas\/tasks(\?|$)/.test(request.url())) return;
    const body = (await response.json().catch(() => null)) as { data?: { task_id?: string } } | null;
    taskIds.push(body?.data?.task_id ?? `answered ${String(response.status())}`);
  });
  await openSmokeProject(page);
  projectId = (/([0-9a-f-]{36})$/.exec(page.url()) ?? [])[1] ?? '';
  if (!projectId) throw new Error(`no project id in ${page.url()}`);
  spaceId = await createSpace(page, 'canvas', `multiple-results-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  const hide = page.getByTestId('viewport-toolbar').getByRole('button', { name: 'Hide minimap', exact: true });
  if ((await hide.count()) > 0) await hide.click();
});

test.afterEach(async () => {
  await deleteSpace(page, spaceId);
});

test('two image results: the count doubles the price, a picked cell goes on the node, split groups both @needs-model', async () => {
  // One image run of two results at the lowest tier, plus setup.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  const nodeId = crypto.randomUUID();
  const name = 'MR-two';
  await openCheapestPanel(nodeId, 'image', name);

  await expect(page.getByTestId('generate-output-count')).toHaveText('1');
  await expect.poll(() => creditNumbers('image'), { timeout: 15_000 }).not.toEqual([]);
  const single = await creditNumbers('image');
  await pickCount(2);
  await expect.poll(() => creditNumbers('image'), { timeout: 15_000 }).toEqual(single.map((n) => n * 2));
  console.warn(`image credit line: count 1 ${JSON.stringify(single)}, count 2 ${JSON.stringify(await creditNumbers('image'))}`);

  const node = await runWithCount(nodeId, 'image', 2);
  expect(node.data.results).toHaveLength(2);
  const done = doneIndexes(node);
  expect(done, 'both results of a two-result run succeed').toEqual([0, 1]);

  await fit();
  const strip = nodeEl(nodeId).getByTestId('node-result-strip');
  await expect(strip).toBeVisible({ timeout: 15_000 });
  // While the panel is open on the node the strip stays hidden, and comes back when it closes.
  await nodeEl(nodeId).click({ button: 'right' });
  await page.getByTestId('node-menu-generate').click();
  await expect(page.getByTestId(CHEAPEST.image.execute)).toBeVisible({ timeout: 15_000 });
  await expect(strip).toHaveCount(0);
  await page.getByTestId('generate-exit').click();
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(strip.locator('[data-testid^="node-result-"]:not([data-testid="node-result-split"])')).toHaveCount(2);
  // The node shows the first successful result.
  expect(node.data.content).toBe((node.data.results![0] as { result: { content: string } }).result.content);
  await expect(nodeEl(nodeId).getByTestId('node-result-0')).toHaveAttribute('aria-pressed', 'true');

  // The thumbnail draws the stored preview; the node takes the result's own address.
  const cells = (await nodeOf(nodeId)).data.results as { status: string; result?: { content: string } }[];
  const cellPicture = cells[1]?.result?.content;
  const shownBefore = await nodeEl(nodeId).getByTestId('image-node-img').getAttribute('src');
  await nodeEl(nodeId).getByTestId('node-result-1').click();
  await expect(nodeEl(nodeId).getByTestId('node-result-1')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await nodeOf(nodeId)).data.content).toBe(cellPicture);
  await expect.poll(() => nodeEl(nodeId).getByTestId('image-node-img').getAttribute('src')).not.toBe(shownBefore);

  // Restoring cell 0's history row brings the run's strip back with cell 0 marked: the strip follows the history.
  // The run wrote one row per result, and cell 1 is the current one, so the one Restore button is cell 0's row.
  await fit();
  await nodeEl(nodeId).click({ button: 'right' });
  await page.getByTestId('node-menu-history').click();
  const rows = page.getByTestId('node-history-row');
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await expect(rows.getByTestId('node-history-restore')).toHaveCount(1);
  await rows.getByTestId('node-history-restore').click();
  await expect.poll(async () => (await nodeOf(nodeId)).data.content).toBe(cells[0]?.result?.content);
  const restored = await nodeOf(nodeId);
  expect(restored.data.results).toEqual(cells);
  expect(restored.data.selectedResult).toBe(0);
  await page.getByTestId('node-history-close').click();
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(strip.locator('[data-testid^="node-result-"]:not([data-testid="node-result-split"])')).toHaveCount(2);
  await expect(nodeEl(nodeId).getByTestId('node-result-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(nodeEl(nodeId).getByTestId('node-result-1')).toHaveAttribute('aria-pressed', 'false');

  await splitAndCheck(nodeId, name, 2, 2);
});

test('four image results: four cells, at least one done, split groups every done one @needs-model', async () => {
  // One image run of four results at the lowest tier, plus setup.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  const nodeId = crypto.randomUUID();
  const name = 'MR-four';
  await openCheapestPanel(nodeId, 'image', name);
  const node = await runWithCount(nodeId, 'image', 4);
  expect(node.data.results).toHaveLength(4);
  const done = doneIndexes(node);
  expect(done.length).toBeGreaterThanOrEqual(1);

  await fit();
  const strip = nodeEl(nodeId).getByTestId('node-result-strip');
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(strip.locator('[data-testid^="node-result-"]:not([data-testid="node-result-split"])')).toHaveCount(4);
  await expect(strip.locator('[data-failed="true"]')).toHaveCount(4 - done.length);
  if (done.length >= 2) await splitAndCheck(nodeId, name, done.length);
  else await expect(nodeEl(nodeId).getByTestId('node-result-split')).toHaveCount(0);
});

test('two video results: the strip shows two cells @needs-model', async () => {
  // One video run of two 3-second 360p results; each may take the model's 600s generation_time.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  const nodeId = crypto.randomUUID();
  await openCheapestPanel(nodeId, 'video', 'MR-video');
  await expect.poll(() => creditNumbers('video'), { timeout: 15_000 }).not.toEqual([]);
  const single = await creditNumbers('video');
  await pickCount(2);
  await expect.poll(() => creditNumbers('video'), { timeout: 15_000 }).toEqual(single.map((n) => n * 2));
  console.warn(`video credit line: count 1 ${JSON.stringify(single)}, count 2 ${JSON.stringify(await creditNumbers('video'))}`);

  const node = await runWithCount(nodeId, 'video', 2);
  expect(node.data.results).toHaveLength(2);
  await fit();
  const strip = nodeEl(nodeId).getByTestId('node-result-strip');
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(strip.locator('[data-testid^="node-result-"]:not([data-testid="node-result-split"])')).toHaveCount(2);
});

test('two sound-effect results: two sound cells land, the strip shows both, split makes two sound nodes @needs-model', async () => {
  // One sound-effect run of two one-second results on the cheapest model, plus setup.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  const nodeId = crypto.randomUUID();
  const name = 'MR-sfx';
  await openCheapestPanel(nodeId, 'audio', name);
  await expect.poll(() => creditNumbers('audio'), { timeout: 15_000 }).not.toEqual([]);
  const single = await creditNumbers('audio');
  await pickCount(2);
  await expect.poll(() => creditNumbers('audio'), { timeout: 15_000 }).toEqual(single.map((n) => n * 2));

  const node = await runWithCount(nodeId, 'audio', 2);
  expect(node.data.results).toHaveLength(2);
  expect(doneIndexes(node), 'both results of a two-result run succeed').toEqual([0, 1]);

  await fit();
  const strip = nodeEl(nodeId).getByTestId('node-result-strip');
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(strip.locator('[data-testid^="node-result-"]:not([data-testid="node-result-split"])')).toHaveCount(2);
  // A sound cell shows the music icon the history row shows, and no picture.
  await expect(nodeEl(nodeId).getByTestId('node-result-0').locator('.lucide-music')).toHaveCount(1);
  await expect(nodeEl(nodeId).getByTestId('node-result-0').locator('img')).toHaveCount(0);

  await splitAndCheck(nodeId, name, 2);
  const { nodes } = await graph();
  const group = nodes.find((n) => n.type === 'group' && n.data.name === `SPLIT-${name}`)!;
  const members = nodes.filter((n) => n.parentId === group.id);
  expect(members.map((m) => m.type)).toEqual(['audio', 'audio']);
  expect(members.map((m) => m.data.name).sort()).toEqual([`SPLIT-1-${name}`, `SPLIT-2-${name}`]);
});

test('one image result shows no strip @needs-model', async () => {
  // One image run of one result at the lowest tier, plus setup.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  const nodeId = crypto.randomUUID();
  await openCheapestPanel(nodeId, 'image', 'MR-one');
  const node = await runWithCount(nodeId, 'image', 1);
  expect(node.data.content).toBeTruthy();
  await fit();
  await expect(nodeEl(nodeId).getByTestId('image-node-img')).toBeVisible({ timeout: 15_000 });
  await expect(nodeEl(nodeId).getByTestId('node-result-strip')).toHaveCount(0);
});

test('two image results through a synchronous upstream: each result lands from its own send @needs-model', async () => {
  // OpenRouter answers a picture in the request that asks for it, so each result is sent by a job of its own while
  // the run waits (inner#2160). The run is pinned there through the task request's route, which the panel never sets.
  test.setTimeout(GENERATION_WAIT_MS + 120_000);
  await page.route(/\/canvas\/tasks(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const body = { ...(request.postDataJSON() as Record<string, unknown>), route: { mode: 'upstream', upstream: 'openrouter' } };
    await route.continue({ postData: JSON.stringify(body) });
  });
  const nodeId = crypto.randomUUID();
  await seedNode(page, { projectId, spaceId }, nodeId, 'image', 0, { name: 'MR-sync', state: 'idle' });
  await fit();
  await nodeEl(nodeId).click({ button: 'right' });
  await page.getByTestId('node-menu-generate').click();
  await expect(page.getByTestId('generate-execute')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('generate-model-trigger').click();
  await page.getByTestId('generate-model-option-seedream-v5.5-text-to-image').click();
  await page.getByTestId('generate-ratio-trigger').click();
  await page.getByTestId('generate-resolution-option-1k').click();
  await page.keyboard.press('Escape');
  await visibleSpace(page).getByTestId('generate-prompt-editor').locator('.ProseMirror').click();
  await page.keyboard.type('a red apple on a white table');

  const node = await runWithCount(nodeId, 'image', 2);

  expect(node.data.results).toHaveLength(2);
  expect(doneIndexes(node), 'both results of a two-result run succeed').toEqual([0, 1]);
  const contents = node.data.results!.map((cell) => (cell as { result: { content: string } }).result.content);
  expect(new Set(contents).size).toBe(2);
});
