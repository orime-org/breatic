// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The camera-angle sphere of the multi-angle mini-tool (inner#830, inner#2381):
 * it loads only when the tool opens, puts the source picture on its card,
 * sets the pose by dragging, the wheel and the keyboard on the grid the
 * upstream rounds to, and the run carries it.
 *
 * The run is stubbed: which side the model turns to was measured on real
 * runs when the control was designed, and is not what this checks.
 *
 * Needs a running dev stack (`pnpm dev`) and a smoke account:
 *
 *   pnpm --filter @breatic/web test:smoke
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { INTERFACE_LOCALE_CODES } from '@breatic/shared';
import { expect, type Page } from 'playwright/test';
import { test } from '../helpers/slot';

import { openTool, seedNode } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { createSpace, deleteSpace, visibleSpace } from '../helpers/space';

test.use({ viewport: { width: 1900, height: 1300 } });
test.setTimeout(90_000);

const PORTRAIT = 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=768&q=80';

let page: Page;
let spaceId = '';
let source = '';

/** The distance slider shows each step by its name alone. */
/**
 * A model value name as the given interface language shows it (inner#2384).
 * @param lang - The interface language.
 * @param value - The value name the model yaml writes in English.
 * @returns Its name on screen in that language.
 */
function shownValue(lang: string, value: string): string {
  if (lang === 'en') return value;
  const catalog = JSON.parse(readFileSync(resolve(__dirname, `../../../../locales/model-catalog/${lang}.json`), 'utf8')) as { values: Record<string, string> };
  return catalog.values[value] ?? value;
}

const DISTANCE: Readonly<Record<string, number>> = { 'Close-up': 0, 'Medium shot': 1, 'Wide shot': 2 };

/**
 * The pose the panel holds, read off its three sliders' values: an angle reads "90° Right", a distance by its name.
 * @param p - A page with the tool open.
 * @returns Each axis's number.
 */
async function shownPose(p: Page): Promise<Record<string, number>> {
  const read = async (name: string): Promise<string> => ((await p.getByTestId(`generate-param-${name}-value`).textContent()) ?? '').trim();
  return {
    horizontal_angle: Number.parseFloat(await read('horizontal_angle')),
    vertical_angle: Number.parseFloat(await read('vertical_angle')),
    distance: DISTANCE[await read('distance')] ?? Number.NaN,
  };
}

/**
 * Open the multi-angle tool on the portrait.
 * @param p - A page with the Space open.
 * @returns Every request made once the tool opened.
 */
async function openAngles(p: Page): Promise<{ requested: string[] }> {
  const requested: string[] = [];
  p.on('request', (r) => requested.push(r.url()));
  await openTool(p, source, 'image.angle');
  await expect(p.getByTestId('generate-camera-angle-sphere')).toBeVisible({ timeout: 15_000 });
  return { requested };
}

test.beforeEach(async ({ browser }) => {
  page = await browser.newPage();
  await openSmokeProject(page);
  spaceId = await createSpace(page, 'canvas', `angle-e2e-${Date.now()}`);
  await expect(visibleSpace(page).locator('.react-flow')).toBeVisible({ timeout: 20_000 });
  source = randomUUID();
  await seedNode(page, { projectId: smokeProjectId(), spaceId }, source, 'image', 0, { content: PORTRAIT, mimeType: 'image/jpeg', size: 40_000 });
  await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${source}"]`).getByTestId('image-node-img')).toBeVisible({ timeout: 20_000 });
});

test.afterEach(async () => {
  await page.keyboard.press('Escape');
  if (spaceId) await deleteSpace(page, spaceId);
  await page.close();
});

test('image to image offers no multi-angle model; the sphere is the tool\'s', async () => {
  await visibleSpace(page).locator(`.react-flow__node[data-id="${source}"]`).click({ button: 'right' });
  await page.getByTestId('node-menu-generate').click();
  await expect(page.getByTestId('generate-execute')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('generate-mode-trigger').click();
  await page.getByTestId('generate-mode-i2i').click();
  await page.getByTestId('generate-model-trigger').click();
  await expect(page.locator('[data-testid^="generate-model-option-"]').first()).toBeVisible();
  await expect(page.getByTestId('generate-model-option-qwen-image-edit-multiple-angles')).toHaveCount(0);
});

test('loads the sphere when the tool opens, with the source picture on its card @needs-internet', async () => {
  const before: string[] = [];
  page.on('request', (r) => before.push(r.url()));
  const { requested } = await openAngles(page);
  // three.js comes in its own chunk, fetched once the popover asks for it.
  expect(before.filter((u) => /CameraAngleSphere/.test(u) && !requested.includes(u))).toEqual([]);
  expect(requested.some((u) => /CameraAngleSphere/.test(u))).toBe(true);
  // The card fetches the portrait fresh in CORS mode; a tainted fetch would fail the texture.
  await expect.poll(() => requested.some((u) => u.startsWith(PORTRAIT.split('?')[0]!) && u.includes('cors=1'))).toBe(true);
  await expect(page.getByTestId('generate-camera-angle-sphere')).toHaveAttribute('data-card', 'picture', { timeout: 30_000 });
  await expect(page.getByTestId('generate-camera-angle-pose')).toHaveText('Front · Eye level · Medium shot');
});

test('drags the camera, moves the sliders with it, and settles on a pose on the grid on release @needs-internet', async () => {
  await openAngles(page);
  const sphere = page.getByTestId('generate-camera-angle-sphere');
  const box = await sphere.boundingBox();
  if (!box) throw new Error('sphere not drawn');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.55, { steps: 12 });
  const midDrag = await page.getByTestId('generate-param-horizontal_angle-value').textContent();
  await page.mouse.up();
  const after = await shownPose(page);
  expect(after.horizontal_angle).not.toBe(0);
  expect([0, 45, 90, 135, 180, 225, 270, 315]).toContain(after.horizontal_angle);
  expect([-30, 0, 30, 60]).toContain(after.vertical_angle);
  expect(after.distance).toBe(1);
  expect(midDrag?.startsWith(`${String(after.horizontal_angle)}° `)).toBe(true);
});

test('moves one distance step per wheel gesture and steps the pose by key, then resets @needs-internet', async () => {
  await openAngles(page);
  const sphere = page.getByTestId('generate-camera-angle-sphere');
  // From the close-up there are two steps to go, so a gesture that took more than one would show.
  await page.getByTestId('generate-param-distance-stop-0').click();
  await expect.poll(() => shownPose(page)).toEqual({ horizontal_angle: 0, vertical_angle: 0, distance: 0 });
  // Twenty events in one burst: `page.mouse.wheel` waits for each to be handled, and a pause past
  // the 150ms settle between two of them is, by the rule under test, a second gesture.
  await sphere.evaluate((el) => {
    for (let i = 0; i < 20; i += 1) el.dispatchEvent(new WheelEvent('wheel', { deltaY: 8, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => shownPose(page)).toEqual({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
  await page.waitForTimeout(300);
  expect(await shownPose(page)).toEqual({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });

  await page.getByTestId('generate-camera-angle').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownPose(page)).toEqual({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => shownPose(page)).toEqual({ horizontal_angle: 45, vertical_angle: 30, distance: 1 });
  await expect(page.getByTestId('generate-camera-angle-pose')).toHaveText('Front right · Elevated · Medium shot');

  await page.getByTestId('generate-camera-angle-reset').click();
  await expect.poll(() => shownPose(page)).toEqual({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
});

test('lays every step name under the sliders out apart and inside the panel, and keeps the pose line whole, in every interface language @needs-internet', async () => {
  try {
    for (const lang of INTERFACE_LOCALE_CODES) {
      await page.getByTestId('lang-trigger').click();
      await page.getByTestId(`lang-option-${lang}`).click();
      await expect(page.getByTestId('lang-popover')).toHaveCount(0);
      await openTool(page, source, 'image.angle');
      await expect(page.getByTestId('generate-camera-angle')).toBeVisible({ timeout: 15_000 });
      // Value names read in the interface language.
      await expect(page.getByTestId('generate-camera-angle-pose')).toHaveText(['Front', 'Eye level', 'Medium shot'].map((value) => shownValue(lang, value)).join(' · '));
      const layout = await page.evaluate(() => {
        const box = (el: Element): DOMRect => el.getBoundingClientRect();
        const pose = document.querySelector('[data-testid="generate-camera-angle-pose"]');
        const card = document.querySelector('[data-testid="generate-camera-angle"]');
        const frame = card?.closest('[data-testid="mini-tool-panel"]');
        const rows = ['horizontal_angle', 'vertical_angle', 'distance'].map((name) =>
          [...document.querySelectorAll(`[data-testid^="generate-param-${name}-stop-"]`)].map((el) => ({
            name: el.textContent ?? '',
            ...box(el).toJSON(),
          })),
        );
        const outer = frame ? box(frame) : null;
        return {
          poseCut: pose ? pose.scrollWidth > pose.clientWidth : true,
          overlaps: rows.flatMap((stops) =>
            stops.slice(1).flatMap((s, i) => (s.left < stops[i]!.right && stops[i]!.left < s.right ? [`${stops[i]!.name} | ${s.name}`] : [])),
          ),
          outside: outer ? rows.flat().filter((s) => s.left < outer.left || s.right > outer.right).map((s) => s.name) : ['no panel'],
        };
      });
      expect({ lang, ...layout }).toEqual({ lang, poseCut: false, overlaps: [], outside: [] });
      await page.keyboard.press('Escape');
      // Relight names its light's height on the same kind of slider.
      await openTool(page, source, 'image.relight');
      await expect(page.locator('[data-testid*="light_elevation-stop-"]').first()).toBeVisible({ timeout: 15_000 });
      const lightOverlaps = await page.evaluate(() =>
        ['light_azimuth', 'light_elevation'].flatMap((name) => {
          const stops = [...document.querySelectorAll(`[data-testid*="${name}-stop-"]`)];
          return stops.slice(1).flatMap((stop, i) => {
            const [one, next] = [stops[i]!.getBoundingClientRect(), stop.getBoundingClientRect()];
            return next.left < one.right && one.left < next.right ? [`${stops[i]!.textContent} | ${stop.textContent}`] : [];
          });
        }),
      );
      expect({ lang, lightOverlaps }).toEqual({ lang, lightOverlaps: [] });
      await page.keyboard.press('Escape');
    }
  } finally {
    await page.getByTestId('lang-trigger').click();
    await page.getByTestId('lang-option-en').click();
  }
});

test('stands the camera on the subject\'s own right at 90° and on its left at 270° @needs-internet', async () => {
  await openAngles(page);
  const sphere = page.getByTestId('generate-camera-angle-sphere');
  await page.getByTestId('generate-param-horizontal_angle-stop-90').click();
  await expect.poll(() => shownPose(page)).toMatchObject({ horizontal_angle: 90 });
  // The card faces +z, so the subject's own right is -x.
  await expect.poll(async () => Number(await sphere.getAttribute('data-camera-x'))).toBeLessThan(0);
  await page.getByTestId('generate-param-horizontal_angle-stop-270').click();
  await expect.poll(() => shownPose(page)).toMatchObject({ horizontal_angle: 270 });
  await expect.poll(async () => Number(await sphere.getAttribute('data-camera-x'))).toBeGreaterThan(0);
});

test('sends the pose the panel holds @needs-internet', async () => {
  await openAngles(page);
  await page.getByTestId('generate-param-horizontal_angle-stop-270').click();
  await expect.poll(() => shownPose(page)).toMatchObject({ horizontal_angle: 270 });
  let body: Record<string, unknown> | undefined;
  await page.route('**/api/v1/mini-tools', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    body = route.request().postDataJSON() as Record<string, unknown>;
    // A final answer: an aborted request has no answer, and the press would keep sending it (inner#1490).
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { task_id: randomUUID(), status: 'pending' } }),
    });
  });
  await page.getByTestId('mini-tool-run').click();
  await expect.poll(() => body).toBeDefined();
  expect(body?.tool).toBe('image.angle');
  expect((body?.params ?? {}) as Record<string, unknown>).toMatchObject({
    horizontal_angle: 270,
    vertical_angle: 0,
    distance: 1,
  });
});
