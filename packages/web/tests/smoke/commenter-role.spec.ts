// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291: the Commenter role. A invites B as a Commenter; B reads everything, writes annotations in a document, on a
 * canvas and on a picture, and every one reaches A live through collab; B's body edits, node writes and Agent are not
 * available, and a write B pushes into the Yjs document directly never reaches A. B then asks to become an Editor and
 * A approves it; made a Commenter again, B loses the menus and dialogs that were open to edit with.
 */
import { randomUUID } from 'node:crypto';

import { expect, type BrowserContext } from 'playwright/test';

import { dataOf } from '../helpers/api';
import { credentialsFor } from '../helpers/credentials';
import { seedNode } from '../helpers/mini-tool';
import { archiveProjects, MADE_BY_SMOKE } from '../helpers/project';
import { cleanMembership, inviteMember } from '../helpers/project-members';
import { stateFile, test } from '../helpers/slot';
import { createSpace, deleteSpace, DOCUMENT_EDITOR, openSpaceById, visibleSpace } from '../helpers/space';

const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWklEQVR4nO3PQQ0AIBDAsFPGA/8SEIMIHg3Jkgno5qz9dcMFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjx2AQW+mMTDiIKiAAAAAElFTkSuQmCC';

/** How long a write may take to reach the other account. */
const LIVE_MS = 15_000;

interface Project {
  id: string;
  slug: string;
}

/**
 * The share token of the newest notice of this type about this Project.
 * @param ctx - The account reading its bell.
 * @param type - The notice type.
 * @param projectId - The Project.
 * @returns The token.
 */
async function tokenFrom(ctx: BrowserContext, type: string, projectId: string): Promise<string> {
  let token: string | undefined;
  await expect.poll(async () => {
    const bell = await dataOf<{ items: { type: string; payload: Record<string, string | undefined> }[] }>(
      await ctx.request.get('/api/v1/users/me/notifications'), 'bell',
    );
    token = bell.items.find((n) => n.type === type && n.payload.projectId === projectId)?.payload.shareToken;
    return token;
  }, { timeout: LIVE_MS }).toBeDefined();
  return token as string;
}

test('a Commenter reads everything, writes annotations that others see live, and changes nothing else', async ({ page, browser, baseURL }) => {
  test.setTimeout(5 * 60_000);
  const b: BrowserContext = await browser.newContext({ baseURL, storageState: stateFile('B'), viewport: { width: 1600, height: 950 } });
  let project: Project | null = null;
  let memberId: string | undefined;
  const made: string[] = [];
  const run = randomUUID().slice(0, 8);
  const body = `Shot list ${run}`;
  const comment = `tighten this ${run}`;
  const sticky = `warmer light ${run}`;
  const stickyReply = `and softer ${run}`;
  const cropped = `crop tighter ${run}`;
  try {
    const studios = await dataOf<Array<{ id: string; type: string }>>(await page.request.get('/api/v1/studios'), 'list studios');
    const studioId = studios.find((s) => s.type === 'personal')!.id;
    const slug = `${MADE_BY_SMOKE}-commenter-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    project = await dataOf<Project>(await page.request.post('/api/v1/projects', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { studioId, slug, name: 'Smoke run commenter', spaceType: 'canvas' },
    }), 'create Project');
    memberId = (await dataOf<{ id: string }>(await b.request.get('/api/v1/auth/me'), 'B identity')).id;
    const url = `/project/${project.slug}-${project.id}`;
    const bPage = await inviteMember(page, b, project.id, credentialsFor('B').email, 'commenter');

    // A writes a document and makes a canvas with a picture on it.
    await page.goto(url);
    const docId = await createSpace(page, 'document', `Commenter doc ${run}`);
    made.push(docId);
    await page.locator(DOCUMENT_EDITOR).click();
    await page.keyboard.type(body);
    const canvasId = await createSpace(page, 'canvas', `Commenter canvas ${run}`);
    made.push(canvasId);
    const nodeId = randomUUID();
    await seedNode(page, { projectId: project.id, spaceId: canvasId }, nodeId, 'image', 0, { content: RED, mimeType: 'image/png', mediaWidth: 64, mediaHeight: 40 });

    // B sees the role, the whole document, and no Agent.
    await bPage.goto(url);
    await expect(bPage.getByTestId('top-bar').getByTestId('role-tag')).toHaveText('Commenter');
    await expect(bPage.getByTestId('agent-rail')).toHaveCount(0);
    await openSpaceById(bPage, docId);
    await expect(bPage.locator(DOCUMENT_EDITOR)).toContainText(body, { timeout: LIVE_MS });

    // B's typing does not reach the body; the selection offers only Comment.
    await bPage.locator(`${DOCUMENT_EDITOR} p`).first().click();
    await bPage.keyboard.type('XYZ');
    await expect(bPage.locator(DOCUMENT_EDITOR)).not.toContainText('XYZ');
    await bPage.locator(`${DOCUMENT_EDITOR} p`).first().click({ clickCount: 3 });
    await expect(bPage.getByTestId('doc-bubble-tool-comment')).toBeVisible();
    await expect(bPage.locator('[data-testid^="doc-bubble-tool-"]')).toHaveCount(1);

    // B comments; A sees the card and the highlight live, then B resolves it and A sees that too.
    await bPage.getByTestId('doc-bubble-tool-comment').click();
    await expect(bPage.getByTestId('doc-comment-draft-input')).toBeFocused();
    await bPage.keyboard.type(comment);
    await bPage.keyboard.press('Enter');
    const bCard = bPage.getByTestId('doc-comment-card').filter({ hasText: comment });
    await expect(bCard).toBeVisible({ timeout: LIVE_MS });
    await openSpaceById(page, docId);
    await page.getByTestId('doc-rail-comments').click();
    const aCard = page.getByTestId('doc-comment-card').filter({ hasText: comment });
    await expect(aCard).toBeVisible({ timeout: LIVE_MS });
    await expect(aCard).toContainText(body);
    await bCard.click();
    await bCard.getByTestId('doc-comment-resolve').click();
    await expect(aCard).toHaveCount(0, { timeout: LIVE_MS });

    // B leaves a sticky on the canvas and replies to it; A sees both.
    await openSpaceById(bPage, canvasId);
    await bPage.getByTestId('tool-comment').click();
    const pane = (await visibleSpace(bPage).locator('.react-flow__pane').boundingBox())!;
    await bPage.mouse.click(pane.x + pane.width * 0.6, pane.y + pane.height * 0.3);
    await expect(bPage.getByTestId('annotation-composer-input')).toBeFocused();
    await bPage.keyboard.type(sticky);
    await bPage.keyboard.press('Enter');
    await expect(bPage.getByTestId('annotation-composer-input')).toHaveCount(0, { timeout: LIVE_MS });
    await visibleSpace(bPage).locator('.react-flow__node-annotation').getByTestId('annotation-pin').click();
    const bSticky = visibleSpace(bPage).getByTestId('annotation-sticky').filter({ hasText: sticky });
    await expect(bSticky).toBeVisible({ timeout: LIVE_MS });
    await bSticky.getByTestId('annotation-sticky-reply-input').click();
    await bPage.keyboard.type(stickyReply);
    await bPage.keyboard.press('Enter');
    // The words stand in the send queue's sending copy too: wait for it to go, so they are the written reply's.
    await expect(bSticky.getByTestId('annotation-send-entry')).toHaveCount(0, { timeout: LIVE_MS });
    await expect(bSticky).toContainText(stickyReply, { timeout: LIVE_MS });
    await openSpaceById(page, canvasId);
    await visibleSpace(page).locator('.react-flow__node-annotation').getByTestId('annotation-pin').click();
    const aSticky = visibleSpace(page).getByTestId('annotation-sticky').filter({ hasText: sticky });
    await expect(aSticky).toContainText(stickyReply, { timeout: LIVE_MS });

    // The other creation tools are unavailable to B.
    for (const tool of await bPage.locator('[data-testid^="tool-"]').all()) {
      const id = await tool.getAttribute('data-testid');
      if (id === 'tool-comment' || id === 'tool-shortcuts') continue;
      await expect(tool, `${id} is not available to a Commenter`).toBeDisabled();
    }

    // B annotates the picture; A opens the annotation window and finds it.
    await visibleSpace(bPage).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
    await bPage.getByTestId('node-menu-annotate').click();
    await expect(bPage.getByTestId('media-annotation-dialog')).toBeVisible();
    await bPage.getByTestId('doc-comment-media-annotation-input').click();
    await bPage.keyboard.type(cropped);
    await bPage.getByTestId('doc-comment-media-annotation-save').click();
    await expect(bPage.getByTestId('media-annotation-list').getByTestId('annotation-send-entry')).toHaveCount(0, { timeout: LIVE_MS });
    await expect(bPage.getByTestId('media-annotation-list')).toContainText(cropped, { timeout: LIVE_MS });
    await bPage.keyboard.press('Escape');
    await visibleSpace(page).locator(`.react-flow__node[data-id="${nodeId}"]`).click({ button: 'right' });
    await page.getByTestId('node-menu-annotate').click();
    await expect(page.getByTestId('media-annotation-list')).toContainText(cropped, { timeout: LIVE_MS });
    await page.keyboard.press('Escape');

    // A node B writes straight into its copy of the canvas document is refused by collab and never reaches A.
    const forged = randomUUID();
    await seedNode(bPage, { projectId: project.id, spaceId: canvasId }, forged, 'text', 400);
    await page.waitForTimeout(3_000);
    await expect(visibleSpace(page).locator(`.react-flow__node[data-id="${forged}"]`)).toHaveCount(0);

    // B asks to edit from the role tag; A approves and B becomes an Editor.
    await bPage.getByTestId('role-tag').click();
    await expect(bPage.getByTestId('role-tag-popover')).toBeVisible();
    await bPage.getByTestId('role-tag-submit').click();
    await expect(bPage.getByTestId('role-tag-pending-icon')).toBeVisible({ timeout: LIVE_MS });
    const token = await tokenFrom(page.context(), 'access.role_upgrade_request', project.id);
    await dataOf(await page.request.post('/api/v1/decisions/respond', { data: { token, action: 'confirm' } }), 'A approves');
    await expect(bPage.getByTestId('top-bar').getByTestId('role-tag')).toHaveText('Editor', { timeout: LIVE_MS });

    // Made a Commenter again, B loses what was open to edit with: a create menu, then the question before a delete.
    const membership = `/api/v1/projects/${project.id}/members/${memberId}`;
    const become = async (role: 'editor' | 'commenter'): Promise<void> => {
      await dataOf(await page.request.patch(membership, { data: { role } }), `make B ${role}`);
      await expect(bPage.getByTestId('top-bar').getByTestId('role-tag')).toHaveText(role === 'editor' ? 'Editor' : 'Commenter', { timeout: LIVE_MS });
    };
    const said = bPage.locator('[data-sonner-toast]').filter({ hasText: 'You can no longer edit this Project.' });
    await openSpaceById(bPage, canvasId);
    const bPane = (await visibleSpace(bPage).locator('.react-flow__pane').boundingBox())!;
    await bPage.mouse.click(bPane.x + bPane.width * 0.5, bPane.y + bPane.height * 0.8, { button: 'right' });
    await expect(bPage.getByTestId('create-node-image')).toBeVisible();
    await become('commenter');
    await expect(bPage.getByTestId('create-node-image')).toHaveCount(0);
    await expect(said).toBeVisible();

    await become('editor');
    await bPage.getByTestId('space-drawer-trigger').click();
    await bPage.getByTestId(`space-drawer-row-${docId}`).hover();
    await bPage.getByTestId(`space-drawer-actions-${docId}`).click();
    await bPage.getByTestId(`space-drawer-delete-${docId}`).click();
    await expect(bPage.getByTestId(`space-drawer-delete-confirm-${docId}`)).toBeVisible();
    await become('commenter');
    await expect(bPage.getByTestId(`space-drawer-delete-confirm-${docId}`)).toHaveCount(0);
    await expect(bPage.getByTestId('space-drawer')).toHaveCount(0);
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
