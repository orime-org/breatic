// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the interface looks like in its fourteen languages, measured in the
 * browser (inner#2466): long words that push a button out of its box, and
 * places that stood at the wrong side of a right-to-left page. Where one page
 * serves, a case opens it once and changes the language of the page as it
 * stands. The Agent, the text tool and the lists a case needs filled are
 * answered with fixed data; nothing here spends credits.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { INTERFACE_LOCALE_CODES, SETTING_KINDS, type SettingKind } from '@breatic/shared';
import { expect, type Locator, type Page } from 'playwright/test';

import { openTheNote, setZoom } from '../helpers/annotation-board';
import { setPanelsOnSelect } from '../helpers/canvas-chrome';
import { startNewConversation } from '../helpers/conversation';
import { answerRuns } from '../helpers/fake-run';
import { changeLanguage, inLanguage } from '../helpers/language';
import { CANVAS_SPACE, liveModuleUrl } from '../helpers/live-module';
import { openTool, seedNode, type SeedTarget } from '../helpers/mini-tool';
import { openSmokeProject, smokeProjectId } from '../helpers/project';
import { fieldsShown, filledAndEmpty } from '../helpers/setting-fields';
import { test } from '../helpers/slot';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';

test.use({ viewport: { width: 1440, height: 900 } });

/** How long a page may take to show its first controls while the machine is busy. */
const FIRST_LOAD_MS = 45_000;

/** A square picture that needs no network. */
const PICTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * What an interface language calls something.
 * @param language - The language.
 * @param key - The key, its parts joined by dots.
 * @returns The words.
 */
function words(language: string, key: string): string {
  const catalog = JSON.parse(readFileSync(resolve(__dirname, `../../../../locales/${language}.json`), 'utf8')) as Record<string, unknown>;
  return String(key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], catalog));
}

/**
 * The slug of a Studio the signed-in account has.
 * @param page - The page; it is left on the Studio page.
 * @returns The slug.
 */
async function studioSlug(page: Page): Promise<string> {
  await page.goto('/studio');
  const href = await page.locator('a[href^="/studio/"]').first().getAttribute('href');
  return href!.split('/')[2]!;
}

/** Where something is painted, in the page's pixels. */
interface Ink { left: number; right: number; top: number; bottom: number; tailHeight: number }

/**
 * Where on the page something is painted: what changes in the picture when it is hidden.
 * @param page - The page.
 * @param around - The part of the page to look at.
 * @param hidden - CSS that hides it and moves nothing.
 * @param tail - The side its last letters are on; the last 6 px there are measured too.
 * @returns Its painted edges and how tall its last 6 px are, or null when nothing is painted.
 */
async function inkOf(page: Page, around: Locator, hidden: string, tail: 'left' | 'right' = 'right'): Promise<Ink | null> {
  const box = (await around.boundingBox())!;
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width) + 1, height: Math.ceil(box.height) + 1 };
  const shown = await page.screenshot({ clip });
  const style = await page.addStyleTag({ content: hidden });
  const without = await page.screenshot({ clip });
  await style.evaluate((el) => (el as Element).remove());
  return page.evaluate(async ([a, b, x, y, side]) => {
    const pixels = async (png: string): Promise<ImageData> => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
      canvas.drawImage(picture, 0, 0);
      return canvas.getImageData(0, 0, picture.width, picture.height);
    };
    const [one, two] = [await pixels(a), await pixels(b)];
    const inked: [number, number][] = [];
    for (let at = 0; at < one.data.length; at += 4) {
      const by = [0, 1, 2].reduce((sum, c) => sum + Math.abs(one.data[at + c]! - two.data[at + c]!), 0);
      if (by > 40) inked.push([(at / 4) % one.width, Math.floor(at / 4 / one.width)]);
    }
    if (inked.length === 0) return null;
    const edges = (points: [number, number][]): { left: number; right: number; top: number; bottom: number } => ({
      left: x + Math.min(...points.map((p) => p[0])), right: x + Math.max(...points.map((p) => p[0])) + 1,
      top: y + Math.min(...points.map((p) => p[1])), bottom: y + Math.max(...points.map((p) => p[1])) + 1,
    });
    const all = edges(inked);
    const last = edges(inked.filter(([px]) => side === 'left' ? x + px < all.left + 6 : x + px >= all.right - 6));
    return { ...all, tailHeight: last.bottom - last.top };
  }, [shown.toString('base64'), without.toString('base64'), clip.x, clip.y, tail] as const);
}

/**
 * Work in a Space of its own, gone when the work ends.
 * @param page - The page.
 * @param language - The language the page opens in.
 * @param kind - The Space's type.
 * @param work - The work.
 */
async function inSpace(page: Page, language: string, kind: 'canvas' | 'document' | 'timeline', work: (where: SeedTarget) => Promise<void>): Promise<void> {
  await inLanguage(page, language);
  await openSmokeProject(page);
  await expect(page.getByTestId('new-space-button')).toBeVisible({ timeout: FIRST_LOAD_MS });
  const spaceId = await createSpace(page, kind, `layout ${randomUUID().slice(0, 8)}`);
  try {
    await work({ projectId: smokeProjectId(), spaceId });
  } finally {
    await page.keyboard.press('Escape');
    await deleteSpace(page, spaceId);
  }
}

test('the notifications list keeps its title, buttons and count inside it in every language (inner#2466)', async ({ page }) => {
  const now = Date.now();
  const project = randomUUID();
  /**
   * One notification as the server lists it.
   * @param type - Its type.
   * @param payload - What it carries.
   * @param more - Fields that differ from an unread one of now.
   * @returns The notification.
   */
  const notice = (type: string, payload: Record<string, unknown>, more: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: randomUUID(), userId: randomUUID(), type, payload, projectId: null, readAt: null, expiresAt: null,
    createdAt: new Date(now - 3 * 86_400_000).toISOString(), updatedAt: new Date(now).toISOString(), deletedAt: null, ...more,
  });
  await page.route('**/users/me/notifications?*', (route) => route.fulfill({ json: { data: {
    items: [
      notice('membership.ended', { fromTier: 'pro' }),
      notice('project.invite_request', { shareToken: 'none', projectId: project, role: 'editor' }, { projectId: project, expiresAt: new Date(now + 6.5 * 86_400_000).toISOString() }),
      notice('annotation.reply', { space: { id: randomUUID() }, target: { kind: 'sticky', nodeId: 'n' }, excerpt: 'slower' }, { projectId: project }),
    ],
    resolved: { users: {}, studios: {}, projects: { [project]: { slug: 'lantern', name: 'Lantern street', deleted: false } } },
  } } }));
  await inLanguage(page, 'en');
  await page.goto('/studio');
  await expect(page.getByTestId('bell-trigger')).toBeVisible({ timeout: FIRST_LOAD_MS });
  await page.getByTestId('bell-trigger').click();
  const list = page.getByTestId('bell-popover');
  await expect(list.locator('[data-testid^="bell-notification-headline-"]')).toHaveCount(3);
  // Its opening zoom changes every size until it ends.
  await expect.poll(() => list.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  for (const language of INTERFACE_LOCALE_CODES) {
    await changeLanguage(page, language);
    const title = list.getByText(words(language, 'notifications.title'), { exact: true });
    await expect(title).toBeVisible();
    const seen = await title.evaluate((name) => {
      const box = name.closest<HTMLElement>('[data-testid="bell-popover"]')!;
      const [frame, style] = [box.getBoundingClientRect(), getComputedStyle(box)];
      const edge = (side: 'Left' | 'Right'): number => parseFloat(style[`border${side}Width`]) + parseFloat(style[`padding${side}`]);
      const [left, right] = [frame.left + edge('Left'), frame.right - edge('Right')];
      const out = [...box.querySelectorAll('button, span')].flatMap((el) => {
        const at = el.getBoundingClientRect();
        const by = Math.max(left - at.left, at.right - right);
        return at.width > 1 && by > 0.5 ? [`"${el.textContent ?? ''}" by ${by.toFixed(1)} px`] : [];
      });
      const row = name.parentElement!;
      const words_ = document.createRange();
      words_.selectNodeContents(name);
      const [title_, group, line] = [words_.getBoundingClientRect(), box.querySelector('[data-testid="bell-mark-all-read"]')!.parentElement!.getBoundingClientRect(), row.getBoundingClientRect()];
      const rtl = getComputedStyle(row).direction === 'rtl';
      const pad = parseFloat(getComputedStyle(row).paddingInlineEnd);
      const footers = [...box.querySelectorAll('[data-testid^="bell-mark-read-"], [data-testid^="bell-open-"]')].map((button) => {
        const [press, time] = [button.getBoundingClientRect(), button.previousElementSibling!.getBoundingClientRect()];
        return time.top < press.bottom && press.top < time.bottom && (rtl ? press.right <= time.left : time.right <= press.left);
      });
      return {
        out,
        oneLine: group.top < title_.bottom && title_.top < group.bottom,
        gap: rtl ? title_.left - group.right : group.left - title_.right,
        fromEnd: Math.abs(rtl ? group.left - (line.left + pad) : line.right - pad - group.right),
        footers,
      };
    });
    expect.soft(seen.out, `what passes the list's edge in ${language}`).toEqual([]);
    if (seen.oneLine) expect.soft(seen.gap, `from the title to the buttons in ${language}`).toBeGreaterThanOrEqual(8);
    expect.soft(seen.fromEnd, `from the buttons to the end of their line in ${language}`).toBeLessThanOrEqual(1);
    expect.soft(seen.footers, `each notification's time and button share a line in ${language}`).toEqual([true, true, true]);
    if (language === 'en') expect.soft(seen.oneLine, 'title and buttons share a line in English').toBe(true);
  }
});

test('a feed that could not be read says so with its button inside its row, in every language (inner#1045)', async ({ page }) => {
  await page.route('**/api/v1/projects/*/activities*', (route) => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'gone' } } }));
  await inLanguage(page, 'en');
  await openSmokeProject(page);
  await page.getByTestId('project-activity-trigger').click();
  const failed = page.getByTestId('project-activity-list').getByRole('alert');
  await expect(failed).toBeVisible({ timeout: FIRST_LOAD_MS });
  for (const language of INTERFACE_LOCALE_CODES) {
    await changeLanguage(page, language);
    await expect(failed).toContainText(words(language, 'activity.loadFailed'));
    const room = await failed.evaluate((el) => {
      const [outer, button] = [el.closest('li')!.getBoundingClientRect(), el.querySelector('button')!.getBoundingClientRect()];
      return Math.min(button.left - outer.left, outer.right - button.right);
    });
    expect.soft(room, `from the button to the row's edge in ${language}`).toBeGreaterThanOrEqual(16);
  }
});

test('every column head of a Studio table starts where its column does, in English and Arabic (inner#2466)', async ({ page }) => {
  await inLanguage(page, 'en');
  const slug = await studioSlug(page);
  const me = randomUUID();
  await page.route(`**/studio/${slug}/spend-limits`, (route) => route.fulfill({ json: { data: {
    memberDefault: null, studioMonthly: '1000.000000', monthStart: '2026-12-01T00:00:00.000Z', nextResetAt: '2027-01-01T00:00:00.000Z', studioSpent: '12.000000',
    members: [{ userId: me, relation: 'studio_member', override: null, effective: null, spent: '12.000000' }],
  } } }));
  const run = {
    id: randomUUID(), kind: 'generation', actorUserId: me, actorName: 'Mara', actorAvatarUrl: null, activity: 'image_generation', projectId: randomUUID(), projectName: 'Lantern street',
    model: 'seedream', modelName: 'Seedream', provider: null, charged: '-3.000000', consumed: '-3.000000', owed: '0.000000', createdAt: new Date().toISOString(),
  };
  const lot = { id: randomUUID(), sourceKind: 'payment', purchasedCredits: '10.000000', remainingCredits: '7.000000', buyerName: 'Mara', buyerAvatarUrl: null, createdAt: new Date().toISOString() };
  await page.route(/\/api\/v1\/studio\/[^/]+\/credits\/ledger(\?|$)/, (route) => route.fulfill({ json: { data: { items: [run], nextCursor: null } } }));
  await page.route(/\/api\/v1\/studio\/[^/]+\/credits(\?|$)/, (route) => route.fulfill({ json: { data: {
    charging: true, consumedLast30Days: '3.000000', spendable: '7.000000', debt: '0.000000', held: '0.000000', available: '7.000000', lots: [lot], ledger: { items: [run], nextCursor: null },
  } } }));
  for (const [tab, tables] of [['members', 1], ['credits', 3], ['projects', 1]] as const) {
    await page.goto(`/studio/${slug}/${tab}`);
    if (tab === 'projects') await page.locator('button:has(svg.lucide-list)').first().click();
    await expect(page.locator('table')).toHaveCount(tables, { timeout: FIRST_LOAD_MS });
    // A row of its own under each column; a list still loading shows one cell across.
    await expect.poll(() => page.locator('table').evaluateAll((all) => all.every((table) =>
      [...table.querySelectorAll('tbody tr')].some((row) => row.children.length === table.querySelectorAll('thead th').length)))).toBe(true);
    for (const language of ['en', 'ar']) {
      await changeLanguage(page, language);
      const astray = await page.locator('table').evaluateAll((all) => all.flatMap((table) => {
        const rtl = getComputedStyle(table).direction === 'rtl';
        const cells = [...table.querySelectorAll('tbody tr')].find((row) => row.children.length === table.querySelectorAll('thead th').length)!.children;
        return [...table.querySelectorAll('thead th')].flatMap((head, nth) => {
          if ((head.textContent ?? '').trim() === '') return [];
          const range = document.createRange();
          range.selectNodeContents(head);
          const [ink, box, style] = [range.getBoundingClientRect(), head.getBoundingClientRect(), getComputedStyle(head)];
          const [left, right] = [box.left + parseFloat(style.paddingLeft), box.right - parseFloat(style.paddingRight)];
          const atEnd = ['end', rtl ? 'left' : 'right'].includes(getComputedStyle(cells[nth]!).textAlign);
          const by = rtl !== atEnd ? right - ink.right : ink.left - left;
          return Math.abs(by) > 1 ? [`"${head.textContent!}" stands ${by.toFixed(0)} px from its column's ${atEnd ? 'end' : 'start'}`] : [];
        });
      }));
      expect.soft(astray, `the ${tab} page in ${language}`).toEqual([]);
    }
  }
});

for (const language of ['en', 'ar']) {
  test(`a toast stands in the middle of the window, in ${language} (inner#2466)`, async ({ page }) => {
    await inLanguage(page, language);
    await page.goto('/studio');
    await expect(page.getByTestId('bell-trigger')).toBeVisible({ timeout: FIRST_LOAD_MS });
    const at = await liveModuleUrl(page, 'lib/toast.ts');
    await page.evaluate(async (url) => { (await import(/* @vite-ignore */ url)).toast.success('Saved', { duration: Infinity }); }, at);
    const toast = page.locator('[data-sonner-toast]');
    await expect(toast).toBeVisible();
    await expect.poll(async () => { const box = (await toast.boundingBox())!; return Math.round(box.x + box.width / 2); }, { timeout: 3000 }).toBe(720);
  });
}

test('the main track\'s name is whole and each pair of number boxes stands level, in every language (inner#2466)', async ({ page }) => {
  await inSpace(page, 'en', 'timeline', async () => {
    const space = visibleSpace(page);
    await space.getByTestId('timeline-add-text').click();
    const boxes = (['x', 'y', 'scale-x', 'scale-y'] as const).map((part) => space.getByTestId(`timeline-clip-${part}`));
    await expect(boxes[3]!).toBeVisible();
    // A refused entry shows its line under one box of a pair, whatever the language.
    const pairs = async (language: string, when: string): Promise<void> => {
      const [x, y, scaleX, scaleY] = await Promise.all(boxes.map(async (box) => (await box.boundingBox())!.y));
      expect.soft(Math.abs(x! - y!), `position boxes in ${language}, ${when}`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(scaleX! - scaleY!), `scale boxes in ${language}, ${when}`).toBeLessThanOrEqual(1);
    };
    for (const language of INTERFACE_LOCALE_CODES) {
      await changeLanguage(page, language);
      const name = space.getByTestId('timeline-track-visual-1').getByText(words(language, 'timeline.mainTrack'), { exact: true });
      await expect(name).toBeVisible();
      const seen = await name.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const badge = el.nextElementSibling!.getBoundingClientRect();
        const under = document.elementFromPoint(badge.left + badge.width / 2, badge.bottom - 1);
        return { words: range.getBoundingClientRect().width, room: el.getBoundingClientRect().width, lines: new Set([...range.getClientRects()].map((one) => Math.round(one.top))).size, badge: under === el.nextElementSibling };
      });
      expect.soft(seen.words, `the width of the main track's name in ${language}`).toBeLessThanOrEqual(seen.room + 0.5);
      expect.soft(seen.lines, `the lines of the main track's name in ${language}`).toBe(1);
      expect.soft(seen.badge, `the main track's badge shows whole in ${language}`).toBe(true);
      await pairs(language, 'as they stand');
    }
    for (const [at, partner] of [[0, 1], [2, 3]] as const) {
      await boxes[at]!.fill('abc');
      await boxes[partner]!.focus();
    }
    await expect(space.getByTestId('timeline-clip-field-error')).toHaveCount(2);
    for (const language of INTERFACE_LOCALE_CODES) {
      await changeLanguage(page, language);
      await pairs(language, 'with a refused entry');
    }
    await page.locator('body').press('Escape');
  });
});

test('the empty chat box shows its placeholder on one line in every language (inner#2466)', async ({ page }) => {
  await inSpace(page, 'en', 'canvas', async () => {
    await answerRuns(page, () => []);
    await startNewConversation(page);
    const box = page.getByTestId('chat-composer-box');
    const line = box.locator('p').first();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const hidden = '[data-testid="chat-composer-box"] p::before { color: transparent !important; }';
    for (const language of INTERFACE_LOCALE_CODES) {
      await changeLanguage(page, language);
      await expect(line).toHaveAttribute('data-placeholder', words(language, 'chat.composer.placeholder'));
      const ink = await inkOf(page, box.locator('xpath=ancestor::*[contains(@class,"border")][1]'), hidden, language === 'ar' ? 'left' : 'right');
      expect.soft(ink, `the placeholder is painted in ${language}`).not.toBeNull();
      if (ink === null) continue;
      const room = (await box.boundingBox())!;
      const one = (await line.boundingBox())!;
      expect.soft(ink.left, `the placeholder's left end in ${language}`).toBeGreaterThanOrEqual(Math.floor(room.x));
      expect.soft(ink.right, `the placeholder's right end in ${language}`).toBeLessThanOrEqual(Math.ceil(room.x + room.width));
      expect.soft(ink.top, `the placeholder's top in ${language}`).toBeGreaterThanOrEqual(Math.floor(one.y) - 1);
      expect.soft(ink.bottom, `the placeholder's bottom in ${language}`).toBeLessThanOrEqual(Math.ceil(one.y + one.height) + 1);
      // Every language's sentence ends in an ellipsis, and so does one cut short; whole letters there mean a hard cut.
      expect.soft(ink.tailHeight, `the placeholder ends in dots in ${language}`).toBeLessThanOrEqual(4);
      const with_ = one.height;
      const gone = await page.addStyleTag({ content: '[data-testid="chat-composer-box"] p::before { content: none !important; }' });
      expect.soft((await line.boundingBox())!.height, `the empty box's height without its placeholder in ${language}`).toBe(with_);
      await gone.evaluate((el) => (el as Element).remove());
    }
  });
});

/** Lists that run both ways, one inside the other, and a to-do list. */
const LISTS = [
  '1. شارع الفوانيس ليلًا', '2. Royal Theatre at dusk', '   - Lantern close-up', '   - ضوء خافت', '3. المشهد الافتتاحي', '',
  '- `seed=42`', '- لون دافئ', '  - Warm brass', '  - نحاس قديم',
].join('\n');
const TASKS = ['- [ ] Shoot the gate', '- [x] إضاءة الشارع'].join('\n');

/**
 * What is wrong with the lists of a text: an item must be set in from its own side of its list, and reach the other.
 * @param text - The text.
 * @param indent - How far an item is set in, in its own type size.
 * @param past - How many px of a number may be drawn past the text.
 * @returns What stands where it should not.
 */
async function itemsAstray(text: Locator, indent: number, past = 0): Promise<string[]> {
  return text.evaluate((root, [em, spare]) => {
    // What is drawn past the text is lost where something cuts it.
    let cut: Element = root;
    while (cut.parentElement !== null && getComputedStyle(cut).overflowX === 'visible') cut = cut.parentElement;
    const wrong = cut.scrollWidth > cut.clientWidth + spare ? [`${String(cut.scrollWidth)} px are drawn in ${String(cut.clientWidth)}`] : [];
    for (const item of root.querySelectorAll('li')) {
      const [list, box, style] = [item.parentElement!.getBoundingClientRect(), item.getBoundingClientRect(), getComputedStyle(item)];
      const [left, right] = [box.left + parseFloat(style.paddingLeft) - list.left, list.right - (box.right - parseFloat(style.paddingRight))];
      const [start, far] = style.direction === 'rtl' ? [right, left] : [left, right];
      const wanted = (item.classList.contains('task-list-item') ? 0.2 : em) * parseFloat(style.fontSize);
      if (Math.abs(start - wanted) > 0.6 || Math.abs(far) > 0.6) wrong.push(`"${(item.textContent ?? '').trim().slice(0, 18)}" stands ${start.toFixed(1)} px in for ${wanted.toFixed(1)}, ${far.toFixed(1)} px short of the far side`);
    }
    return wrong;
  }, [indent, past] as const);
}

test('a reply\'s lists keep each number and bullet beside its words, and a size reads the way it is written, on an English and an Arabic page (inner#2466)', async ({ page }) => {
  await inSpace(page, 'en', 'canvas', async () => {
    const reply = `الصورة بمقاس 1920×1080 فقط.\n\n${LISTS}\n\nThen:\n\n${TASKS}`;
    await answerRuns(page, () => [
      { type: 'start', messageId: 'm-reply' }, { type: 'start-step' }, { type: 'text-start', id: 't0' },
      { type: 'text-delta', id: 't0', delta: reply }, { type: 'text-end', id: 't0' }, { type: 'finish-step' }, { type: 'finish' },
    ]);
    await startNewConversation(page);
    const box = page.getByTestId('chat-composer-box');
    await box.fill('lists');
    await box.press('Enter');
    const text = page.locator('.chat-markdown').last();
    await expect(text.locator('li')).toHaveCount(11);
    for (const language of ['en', 'ar']) {
      await changeLanguage(page, language);
      expect.soft(await itemsAstray(text, 1.5), `the lists on a page in ${language}`).toEqual([]);
      expect.soft(await text.evaluate((el) => el.scrollWidth - el.clientWidth), `what is drawn past the reply on a page in ${language}`).toBe(0);
      const factors = await text.locator('p').first().evaluate((el) => {
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const leftOf = (factor: string): number => {
          texts.currentNode = el;
          for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
            const at = (node.textContent ?? '').indexOf(factor);
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + factor.length);
            return range.getBoundingClientRect().left;
          }
          throw new Error(`no ${factor}`);
        };
        return leftOf('1920') < leftOf('1080');
      });
      expect.soft(factors, `1920 stands left of 1080 on a page in ${language}`).toBe(true);
    }
  });
});

test('a sticky\'s lists keep each number and bullet beside its words, on an English and an Arabic page (inner#2466)', async ({ page }) => {
  await inSpace(page, 'en', 'canvas', async (where) => {
    await seedNode(page, where, randomUUID(), 'annotation', 0, { content: LISTS });
    await openTheNote(page);
    const text = page.locator('[data-testid="annotation-sticky"] .annotation-body').first();
    await expect(text.locator('li')).toHaveCount(9);
    for (const language of ['en', 'ar']) {
      await changeLanguage(page, language);
      // A number takes 2 px more than the 1.2em a sticky's items are set in, at the left of an English list too.
      expect.soft(await itemsAstray(text, 1.2, 3), `the lists on a page in ${language}`).toEqual([]);
    }
  });
});

for (const language of ['en', 'ar']) {
  test(`a node's and a group's name start at the card's ${language === 'ar' ? 'right' : 'left'} corner at every zoom, in ${language} (inner#2466)`, async ({ page }) => {
    // The canvas draws only what is on screen, and at 200% these three take 1300 by 1240 px.
    await page.setViewportSize({ width: 2200, height: 1600 });
    await inSpace(page, 'en', 'canvas', async (where) => {
      const [picture, text, group] = [randomUUID(), randomUUID(), randomUUID()];
      const name = language === 'ar' ? 'شارع الفوانيس' : 'Lantern street';
      await setPanelsOnSelect(page, false);
      await changeLanguage(page, language);
      await seedNode(page, where, text, 'text', 0, { name, content: 'Mara' });
      await seedNode(page, where, picture, 'image', 340, { name, content: PICTURE, mimeType: 'image/png', size: 68, width: 400, height: 400 });
      const at = await liveModuleUrl(page, CANVAS_SPACE);
      await page.evaluate(async ([url, projectId, spaceId, id, called, member]) => {
        (await import(/* @vite-ignore */ url)).createGroup(projectId, spaceId, {
          id, type: 'group', position: { x: -20, y: 360 },
          data: { name: called, createdAt: Date.now(), createdBy: 'layout', locked: false, attachments: [], width: 340, height: 260 },
        }, [{ id: member, position: { x: 20, y: 40 } }]);
      }, [at, where.projectId, where.spaceId, group, name, text] as const);
      const node = (id: string): Locator => visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
      await expect(node(group).getByTestId('group-name')).toBeVisible();
      await expect(node(picture).getByTestId('node-resolution-badge')).toBeVisible();
      /**
       * How far something stands from each side of its node, and how high its foot is over the node's top.
       * @param id - The node.
       * @param testId - The thing.
       * @returns The distances from the side it starts at, and the other.
       */
      const from = async (id: string, testId: string): Promise<{ start: number; end: number; above: number }> => {
        const [card, thing] = [(await node(id).boundingBox())!, (await node(id).getByTestId(testId).boundingBox())!];
        const [left, right] = [thing.x - card.x, card.x + card.width - thing.x - thing.width];
        return { start: Math.abs(language === 'ar' ? right : left), end: Math.abs(language === 'ar' ? left : right), above: card.y - thing.y - thing.height };
      };
      await page.getByTestId('viewport-toolbar').locator('button:has(svg.lucide-scan)').click();
      for (const zoom of [50, 200, 100]) {
        await setZoom(page, zoom);
        // A group's name hangs from inside its border, which the zoom draws thicker.
        const near = Math.max(1, zoom / 100) + 0.5;
        for (const [id, what] of [[picture, 'node-header'], [text, 'node-header'], [group, 'group-name']] as const) {
          await expect.soft.poll(async () => (await from(id, what)).start, { message: `${what} from the side it starts at, at ${String(zoom)}%`, timeout: 1500 }).toBeLessThanOrEqual(near);
          const { above } = await from(id, what);
          expect.soft(above, `${what} over the card at ${String(zoom)}%`).toBeGreaterThanOrEqual(0);
          expect.soft(above, `${what} over the card at ${String(zoom)}%`).toBeLessThanOrEqual(8);
        }
        expect.soft((await from(picture, 'node-resolution-badge')).end, `the size from the other side at ${String(zoom)}%`).toBeLessThanOrEqual(near);
        expect.soft((await from(text, 'node-corner-anchor')).end, `the corner button from the other side at ${String(zoom)}%`).toBeLessThanOrEqual(near);
      }
      // The canvas itself runs left to right in every language: what a node takes in stays at its left.
      const card = (await node(picture).boundingBox())!;
      const [takes, gives] = await Promise.all(['left', 'right'].map(async (side) => (await node(picture).locator(`.react-flow__handle-${side}`).first().boundingBox())!));
      expect(Math.abs(takes!.x + takes!.width / 2 - card.x), 'the handle at the left').toBeLessThan(card.width / 4);
      expect(Math.abs(gives!.x + gives!.width / 2 - card.x - card.width), 'the handle at the right').toBeLessThan(card.width / 4);

      // A second tab of the account selects the picture, and this one shows who is on it.
      const peer = await page.context().newPage();
      try {
        await peer.setViewportSize({ width: 1440, height: 900 });
        await peer.goto(`/project/${where.projectId}`);
        await expect(peer.getByTestId(`space-tab-name-${where.spaceId}`)).toBeVisible({ timeout: FIRST_LOAD_MS });
        await peer.getByTestId(`space-tab-name-${where.spaceId}`).click();
        await visibleSpace(peer).locator(`.react-flow__node[data-id="${picture}"]`).click();
        await expect(node(picture).getByTestId('node-occupant-tags').locator('span').first()).toBeVisible({ timeout: 15_000 });
        const [card_, tag] = [(await node(picture).boundingBox())!, (await node(picture).getByTestId('node-occupant-tags').locator('span').first().boundingBox())!];
        // The tags are set in 4 px, as the name's own words are.
        expect.soft(Math.abs((language === 'ar' ? card_.x + card_.width - tag.x - tag.width : tag.x - card_.x) - 4), 'the tag from the side the name starts at').toBeLessThanOrEqual(1);
      } finally {
        await peer.close();
      }
    });
  });
}

for (const language of ['en', 'ar']) {
  test(`numbers and empty name boxes start at the ${language === 'ar' ? 'right' : 'left'} of their box, in ${language} (inner#2466)`, async ({ page }) => {
    const wanted = language === 'ar' ? 'rtl' : 'ltr';
    const directionOf = (box: Locator): Promise<string> => box.evaluate((el) => getComputedStyle(el).direction);
    await inSpace(page, 'en', 'canvas', async (where) => {
      const [picture, group] = [randomUUID(), randomUUID()];
      await setPanelsOnSelect(page, false);
      await changeLanguage(page, language);
      await seedNode(page, where, picture, 'image', 0, { content: PICTURE, mimeType: 'image/png', size: 68, width: 400, height: 400 });
      await seedNode(page, where, group, 'group', 340, { width: 200, height: 200 });

      const node = (id: string): Locator => visibleSpace(page).locator(`.react-flow__node[data-id="${id}"]`);
      for (const [name, input] of [
        [node(picture).getByTestId('node-header').locator('[dir="auto"]').first(), node(picture).getByTestId('node-header-input')],
        [node(group).getByTestId('group-name'), node(group).getByTestId('group-name-input')],
        [page.getByTestId(`space-tab-name-${where.spaceId}`), page.getByTestId(`space-tab-name-input-${where.spaceId}`)],
      ] as const) {
        await name.dblclick();
        await input.fill('');
        expect.soft(await directionOf(input), `${(await input.getAttribute('data-testid'))!.replace(where.spaceId, 'id')} while empty`).toBe(wanted);
        await input.press('Escape');
      }
      await page.getByTestId('space-drawer-trigger').click();
      await page.getByTestId(`space-drawer-row-${where.spaceId}`).hover();
      await page.getByTestId(`space-drawer-actions-${where.spaceId}`).click();
      await page.getByTestId(`space-drawer-rename-${where.spaceId}`).click();
      const input = page.getByTestId(`space-drawer-rename-input-${where.spaceId}`);
      await input.fill('');
      expect.soft(await directionOf(input), 'the drawer\'s name box while empty').toBe(wanted);
      await input.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('space-drawer')).toHaveCount(0);

      await openTool(page, picture, 'image.crop');
      const width = page.getByTestId('mini-tool-rect-w');
      await width.fill('-5');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await width.evaluate((el) => { (el as HTMLInputElement).style.transition = 'none'; });
      const ink = await inkOf(page, width, '[data-testid="mini-tool-rect-w"] { color: transparent !important; }');
      const box = (await width.boundingBox())!;
      expect(ink, 'the number is painted').not.toBeNull();
      expect.soft(ink!.left + ink!.right > 2 * box.x + box.width, 'the number stands in the right half of its box').toBe(language === 'ar');
      expect.soft(await directionOf(width), 'the minus stays before the digits').toBe('ltr');
      // A box that says where its words stand keeps them there.
      const own = await width.evaluate((el) => {
        const other = document.createElement('input');
        other.inputMode = 'decimal';
        other.className = 'text-center';
        el.after(other);
        const align = getComputedStyle(other).textAlign;
        other.remove();
        return align;
      });
      expect.soft(own, 'a number box centred by its caller').toBe('center');
    });

    await page.goto(`/studio/${await studioSlug(page)}/settings`);
    const about = page.locator('textarea').first();
    await expect(about).toBeVisible({ timeout: FIRST_LOAD_MS });
    await changeLanguage(page, language);
    await about.fill('');
    expect.soft(await directionOf(about), 'an empty text area').toBe(wanted);
    const name = page.locator('main input[type="text"], main input:not([type])').first();
    await name.fill('');
    expect.soft(await directionOf(name), 'an empty text box').toBe(wanted);
  });
}

test('an extracted item\'s values line up in each column, in every language and kind (inner#2466)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await inSpace(page, 'en', 'document', async () => {
    await page.locator(DOCUMENT_EDITOR).click();
    await page.keyboard.type('Mara walks down the lantern street.');
    let kind: SettingKind = 'character';
    await page.route('**/mini-tools/text', (route) => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
      status: 200, headers: { 'content-type': 'text/event-stream' },
      body: `${filledAndEmpty(kind).map((item) => `event: item\ndata: ${JSON.stringify({ item })}\n\n`).join('')}event: done\ndata: {"type":"done"}\n\n`,
    }));
    const panel = visibleSpace(page).getByTestId('doc-extract-panel');
    const items = panel.getByTestId('doc-extract-item');
    for (kind of SETTING_KINDS) {
      await visibleSpace(page).getByTestId(`doc-rail-extract-${kind}`).click();
      await expect(items).toHaveCount(2);
      await expect(panel.getByTestId('doc-extract-insert')).toBeEnabled();
      for (const [window, least, most, columns] of [[1280, 560, 560, 2], [1000, 304, 330, 1]] as const) {
        await page.setViewportSize({ width: window, height: 900 });
        await expect.poll(async () => { const { width } = (await panel.boundingBox())!; return width >= least && width <= most; }, { intervals: [50] }).toBe(true);
        for (const language of INTERFACE_LOCALE_CODES) {
          await changeLanguage(page, language);
          for (const at of [0, 1]) {
            const shown = await fieldsShown(items.nth(at), language, kind);
            const where = `item ${String(at)}, a ${kind}, in ${language} at ${String(least)} px`;
            expect.soft(shown.columns, `the columns of ${where}`).toHaveLength(columns);
            expect.soft(shown.columns.filter((starts) => Math.max(...starts) - Math.min(...starts) > 1), `columns whose values start apart: ${where}`).toEqual([]);
            expect.soft(shown.wrong, where).toEqual([]);
          }
        }
      }
    }
    await panel.getByTestId('doc-extract-close').click();
  });
});

/** The files of the two scripts' faces. */
const SCRIPT_FACES = /noto-?sans-?(arabic|thai)[^/]*\.woff2/i;

for (const [language, script, face, sample] of [['ar', 'Arabic', 'Noto Sans Arabic', 'مشهد 1920 Lantern'], ['th', 'Thai', 'Noto Sans Thai', 'ฉาก 1920 Lantern']] as const) {
  test(`${script} words are painted in ${face}, digits and Latin letters beside them in Inter (inner#2466)`, async ({ page }) => {
    await inLanguage(page, language);
    await page.goto('/studio');
    await expect(page.getByTestId('bell-trigger')).toBeVisible({ timeout: FIRST_LOAD_MS });
    // Words the page shows, and a line of its own that also holds a number and a Latin word.
    await page.evaluate(([name, line]) => {
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
        if (new RegExp(`^[\\p{Script=${name}}\\s]+$`, 'u').test(text.textContent ?? '') && (text.textContent ?? '').trim() !== '') { text.parentElement!.setAttribute('data-shown-words', ''); break; }
      }
      const own = document.createElement('p');
      own.setAttribute('data-own-line', '');
      own.textContent = line;
      document.body.append(own);
    }, [script, sample] as const);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    /**
     * The faces an element's words are painted in.
     * @param selector - The element.
     * @returns Their families, by name.
     */
    const facesOf = async (selector: string): Promise<string[]> => {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      expect(nodeId, `nothing on the page for ${selector}`).toBeGreaterThan(0);
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      return fonts.map((font) => `${font.familyName.replace(/ (Variable|Regular)$/, '')}${font.isCustomFont ? '' : ' (of the system)'}`).sort();
    };
    await expect.soft.poll(() => facesOf('[data-shown-words]'), { timeout: 5000 }).toEqual([face]);
    await expect.soft.poll(() => facesOf('[data-own-line]'), { timeout: 5000 }).toEqual(['Inter', face]);
  });
}

test('an English page loads neither the Arabic nor the Thai face (inner#2466)', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => { if (SCRIPT_FACES.test(request.url())) asked.push(request.url()); });
  await inLanguage(page, 'en');
  await openSmokeProject(page);
  await expect(page.getByTestId('chat-composer-box')).toBeVisible({ timeout: FIRST_LOAD_MS });
  // Marks other languages write too: hyphens, joiners, a dotted circle, a combining tilde.
  await page.evaluate(async () => {
    const line = document.createElement('p');
    line.textContent = 'a\u2010b a\u2011b a\u200Cb a\u200Db a\u200Eb \u204F \u25CC \u02D7 a\u0303 a\u0331 1920\u00D71080';
    document.body.append(line);
    // A face is asked for once the words are laid out.
    await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
    await document.fonts.ready;
  });
  expect(asked).toEqual([]);
  await page.unrouteAll({ behavior: 'wait' });
});
