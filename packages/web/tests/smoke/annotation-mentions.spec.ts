// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: mentioning a Project member in an annotation, and the bell notices it sends. A mentions B in a document
 * comment, a canvas sticky and a picture's annotation; each reaches B's bell, and opening it takes B to that annotation
 * -- from the Studio page into the Project the first time, inside the Project after that. B's reply reaches A as a reply
 * notice without A being mentioned.
 */
import { randomUUID } from 'node:crypto';

import { expect, type BrowserContext, type Locator, type Page } from 'playwright/test';

import { dataOf } from '../helpers/api';
import { credentialsFor } from '../helpers/credentials';
import { seedNode } from '../helpers/mini-tool';
import { archiveProjects, MADE_BY_SMOKE } from '../helpers/project';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { stateFile, test } from '../helpers/slot';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, visibleSpace } from '../helpers/space';

const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWklEQVR4nO3PQQ0AIBDAsFPGA/8SEIMIHg3Jkgno5qz9dcMFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjx2AQW+mMTDiIKiAAAAAElFTkSuQmCC';

/** How long a notice may take to reach the other account's bell. */
const NOTICE_MS = 30_000;

interface Project {
  id: string;
  slug: string;
}

/**
 * Types @ in the focused write box and picks a member from the list.
 * @param p - The page.
 * @param memberId - Who to mention.
 */
async function mention(p: Page, memberId: string): Promise<void> {
  await p.keyboard.type('@');
  await p.getByTestId(`reference-mention-option-${memberId}`).click();
}

/**
 * Waits for a notice to arrive in the bell, opening the bell again until the notice shows.
 * @param p - The page.
 * @param words - Words from the annotation.
 * @returns The notice row, before it is opened.
 */
async function noticeFor(p: Page, words: string): Promise<Locator> {
  const row = p.locator('li[data-testid^="bell-notification-"]').filter({ hasText: words });
  await expect(async () => {
    if (!(await p.getByTestId('bell-popover').isVisible())) await p.getByTestId('bell-trigger').click();
    await expect(row).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: NOTICE_MS });
  return row;
}

/**
 * Opens the annotation a notice points at.
 * @param p - The page.
 * @param words - Words from the annotation.
 */
async function openNotice(p: Page, words: string): Promise<void> {
  const row = await noticeFor(p, words);
  await row.locator('[data-testid^="bell-open-annotation-"]').click();
}

test('a mention reaches the bell and opens its annotation, and a reply reaches everyone in the thread', async ({ page, browser, baseURL }) => {
  test.setTimeout(5 * 60_000);
  const b: BrowserContext = await browser.newContext({ baseURL, storageState: stateFile('B'), viewport: { width: 1600, height: 950 } });
  let project: Project | null = null;
  let memberId: string | undefined;
  const made: string[] = [];
  // Notices from earlier runs stay in the bell; each run's words are its own.
  const run = randomUUID().slice(0, 8);
  const asked = `please check ${run}`;
  const replied = `on it before lunch ${run}`;
  const sticky = `warmer light here ${run}`;
  const cropped = `crop tighter ${run}`;
  try {
    const studios = await dataOf<Array<{ id: string; type: string }>>(await page.request.get('/api/v1/studios'), 'list studios');
    const studioId = studios.find((s) => s.type === 'personal')!.id;
    const slug = `${MADE_BY_SMOKE}-mention-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    project = await dataOf<Project>(await page.request.post('/api/v1/projects', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { studioId, slug, name: 'Smoke run mentions', spaceType: 'canvas' },
    }), 'create Project');
    memberId = (await dataOf<{ id: string }>(await b.request.get('/api/v1/auth/me'), 'B identity')).id;
    const url = `/project/${project.slug}-${project.id}`;
    const bPage = await inviteMember(page, b, project.id, credentialsFor('B').email, 'editor');
    await bPage.goto('/');

    // A comments on a line of a document and mentions B in it.
    await page.goto(url);
    const docId = await createSpace(page, 'document', `Mention doc ${randomUUID().slice(0, 8)}`);
    made.push(docId);
    await page.locator(DOCUMENT_EDITOR).click();
    await page.keyboard.type('Shot list for Friday');
    await page.locator(`${DOCUMENT_EDITOR} p`).first().click({ clickCount: 3 });
    await page.getByTestId('doc-bubble-tool-comment').click();
    await expect(page.getByTestId('doc-comment-draft-input')).toBeFocused();
    await page.keyboard.type(`${asked} `);
    await mention(page, memberId);
    await page.keyboard.press('Enter');
    const card = page.getByTestId('doc-comment-card').filter({ hasText: asked });
    await expect(card.locator('[data-annotation-mention]')).toHaveText(/^@.+/);

    // B, on the Studio page, opens the notice: the Project opens on that document with the comment selected.
    await openNotice(bPage, asked);
    await expect(bPage).toHaveURL(new RegExp(project.id), { timeout: NOTICE_MS });
    const bCard = bPage.getByTestId('doc-comment-card').filter({ hasText: asked });
    await expect(bCard).toHaveAttribute('data-selected', 'true', { timeout: NOTICE_MS });

    // B replies without mentioning A; A, who wrote the comment, is told of the reply.
    await bCard.getByTestId('doc-comment-reply-input').click();
    await bPage.keyboard.type(replied);
    await bPage.keyboard.press('Enter');
    // The words stand in the send queue's sending copy too: wait for it to go, so they are the written reply's.
    await expect(bCard.getByTestId('annotation-send-entry')).toHaveCount(0);
    await expect(bCard).toContainText(replied);
    const reply = await noticeFor(page, replied);
    await expect(reply).toContainText('Mention doc');
    await page.keyboard.press('Escape');

    // A drops a sticky on a canvas mentioning B; B, already in the Project, opens it from the bell.
    const canvasId = await createSpace(page, 'canvas', `Mention canvas ${randomUUID().slice(0, 8)}`);
    made.push(canvasId);
    await page.getByTestId('tool-comment').click();
    const pane = (await visibleSpace(page).locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + pane.width * 0.45, pane.y + pane.height * 0.4);
    await expect(page.getByTestId('annotation-composer-input')).toBeFocused();
    await page.keyboard.type(`${sticky} `);
    await mention(page, memberId);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('annotation-composer-input')).toHaveCount(0);
    await openNotice(bPage, sticky);
    await expect(bPage.locator(`[data-space-tab="${canvasId}"]`)).toHaveAttribute('aria-selected', 'true', { timeout: NOTICE_MS });
    await expect(visibleSpace(bPage).getByTestId('annotation-sticky')).toContainText(sticky, { timeout: NOTICE_MS });

    // A annotates a picture mentioning B; B opens the annotation window on that note.
    const nodeId = randomUUID();
    await seedNode(page, { projectId: project.id, spaceId: canvasId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });
    await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
    await page.getByTestId('node-menu-annotate').click();
    await expect(page.getByTestId('media-annotation-dialog')).toBeVisible();
    await page.getByTestId('doc-comment-media-annotation-input').click();
    await page.keyboard.type(`${cropped} `);
    await mention(page, memberId);
    await page.getByTestId('doc-comment-media-annotation-save').click();
    await expect(page.getByTestId('media-annotation-list').getByTestId('annotation-send-entry')).toHaveCount(0);
    await expect(page.getByTestId('media-annotation-list')).toContainText(cropped);
    await page.keyboard.press('Escape');
    await openNotice(bPage, cropped);
    await expect(bPage.getByTestId('media-annotation-dialog')).toBeVisible({ timeout: NOTICE_MS });
    await expect(bPage.getByTestId('media-annotation-card')).toContainText(cropped);
  } finally {
    try {
      await b.close();
    } finally {
      try {
        if (project && memberId) await cleanMembership(page, project.id, memberId);
      } finally {
        if (project) {
          try {
            await page.goto(`/project/${project.slug}-${project.id}`);
            for (const id of made) await deleteSpace(page, id);
          } finally {
            expect(await archiveProjects(page.request, [project.id]), 'Project cleanup').toEqual([]);
          }
        }
      }
    }
  }
});
