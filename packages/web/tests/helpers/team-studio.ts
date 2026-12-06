// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A team studio run by account A with B in it, built through the API. Studios cannot be removed and creating one is
 * rate limited (config/rate-limits.yaml `studio-create`), so a spec builds one per file and reuses it.
 */
import { expect, type Browser, type BrowserContext } from 'playwright/test';
import { stateFile } from './slot';
import { credentialsFor } from './credentials';
import { dataOf } from './api';

/** A team studio run by A with B in it. */
export interface TeamScene {
  a: BrowserContext;
  b: BrowserContext;
  studioId: string;
  studioSlug: string;
}

/**
 * Build the team studio: A creates it, invites B as a Maintainer, B confirms from the bell.
 * @param browser - The test's browser.
 * @param label - Names the studio and starts its slug, so a run's studios can be told apart.
 * @returns The two signed-in contexts and the studio.
 * @throws {Error} When B receives no studio invitation.
 */
export async function buildTeamScene(browser: Browser, label: string): Promise<TeamScene> {
  const a = await browser.newContext();
  const b = await browser.newContext({ storageState: stateFile('B') });
  const emailB = credentialsFor('B').email;
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const studioSlug = `${label}-${stamp}`;
  await dataOf(
    await a.request.post('/api/v1/studios', { data: { name: `${label} ${stamp}`, slug: studioSlug } }),
    'create studio',
  );
  await dataOf(
    await a.request.post(`/api/v1/studio/${studioSlug}/members`, { data: { email: emailB, role: 'maintainer' } }),
    'invite B to the studio',
  );
  const studio = await dataOf<{ id: string }>(await a.request.get(`/api/v1/studio/${studioSlug}`), 'studio');
  const bell = await dataOf<{ items: { type: string; payload: { shareToken?: string; studioId?: string } }[] }>(
    await b.request.get('/api/v1/users/me/notifications'),
    'B bell',
  );
  const token = bell.items.find(
    (n) => n.type === 'studio.invite_request' && n.payload.studioId === studio.id,
  )?.payload.shareToken;
  expect(token, 'B got no studio invite').toBeDefined();
  await dataOf(await b.request.post('/api/v1/decisions/respond', { data: { token, action: 'confirm' } }), 'B joins studio');

  return { a, b, studioId: studio.id, studioSlug };
}
