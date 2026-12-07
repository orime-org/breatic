// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The share popover lists the members of the Studio that houses the Project, and the Owner invites several people
 * at once (inner#2290).
 *
 * A builds a team studio with B in it and a Project there, then in the browser ticks B from the list, types an
 * address outside the studio and ticks its row too, and sends both with one press. With mail enabled both
 * invitations go out and the popover closes; with mail disabled the outside address is refused, the popover stays
 * open with the reason under that row, and B is invited all the same.
 *
 *   pnpm --filter @breatic/web test:smoke share-studio-members
 */
import { expect } from 'playwright/test';
import { test } from '../helpers/slot';
import { credentialsFor } from '../helpers/credentials';
import { dataOf } from '../helpers/api';
import { emailVerification } from '../helpers/signup';
import { buildTeamScene } from '../helpers/team-studio';

test('the Owner ticks a Studio member and an outside address and invites both at once', async ({ browser }) => {
  const scene = await buildTeamScene(browser, 'share-smoke');
  const { a, b, studioId, studioSlug } = scene;
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const slug = `share-target-${stamp}`;
  const project = await dataOf<{ id: string }>(
    await a.request.post('/api/v1/projects', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: { studioId, name: `Share ${stamp}`, slug, spaceType: 'canvas' },
    }),
    'create project',
  );
  try {
    const view = await dataOf<{ members: { userId: string; email: string }[] }>(
      await a.request.get(`/api/v1/studio/${studioSlug}/members`),
      'studio members',
    );
    const emailA = credentialsFor('A').email.toLowerCase();
    const emailB = credentialsFor('B').email.toLowerCase();
    const idA = view.members.find((m) => m.email.toLowerCase() === emailA)?.userId;
    const idB = view.members.find((m) => m.email.toLowerCase() === emailB)?.userId;
    expect(idA && idB, 'A and B are both in the studio').toBeTruthy();
    const outside = `share-outside-${stamp}@example.test`;
    const mail = await emailVerification(a.request);

    const page = await a.newPage();
    await page.goto(`/project/${slug}-${project.id}`);
    await page.getByRole('button', { name: 'Invite', exact: true }).click();
    const popover = page.getByTestId('share-popover');
    const rowA = popover.getByTestId(`share-candidate-${idA}`);
    const rowB = popover.getByTestId(`share-candidate-${idB}`);
    await expect(rowA).toHaveAttribute('data-state', 'member', { timeout: 20_000 });
    await expect(rowB).toHaveAttribute('data-state', 'open');

    await rowB.click();
    await expect(rowB).toHaveAttribute('data-picked', 'true');
    await popover.getByTestId('share-invite-input').fill(outside);
    const outsideRow = popover.getByTestId(`share-candidate-email:${outside}`);
    await outsideRow.click();
    await expect(outsideRow).toHaveAttribute('data-picked', 'true');
    await expect(popover.getByTestId('share-send-invite')).toHaveText(/2/);

    const posts: number[] = [];
    page.on('response', (r) => {
      if (r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/v1/projects/${project.id}/invitations`) posts.push(r.status());
    });
    await popover.getByTestId('share-send-invite').click();
    await expect.poll(() => posts.length, { timeout: 20_000 }).toBe(2);

    const pending = async (): Promise<string[]> => (await dataOf<{ email: string }[]>(
      await a.request.get(`/api/v1/projects/${project.id}/invitations`),
      'pending invitations',
    )).map((row) => row.email.toLowerCase());
    if (mail) {
      expect(posts.sort()).toEqual([201, 201]);
      await expect(popover).toBeHidden();
      expect((await pending()).sort()).toEqual([emailB, outside].sort());
    } else {
      expect(posts.sort()).toEqual([201, 404]);
      await expect(popover).toBeVisible();
      await expect(outsideRow.getByRole('alert')).toBeVisible();
      await expect(rowB).toHaveAttribute('data-state', 'invited');
      expect(await pending()).toEqual([emailB]);
    }

    const bell = await dataOf<{ items: { type: string; payload: { projectId?: string } }[] }>(
      await b.request.get('/api/v1/users/me/notifications'),
      'B bell',
    );
    expect(bell.items.some((n) => n.type === 'project.invite_request' && n.payload.projectId === project.id)).toBe(true);
  } finally {
    await a.request.post(`/api/v1/projects/${project.id}/archive`);
    await a.close();
    await b.close();
  }
});
