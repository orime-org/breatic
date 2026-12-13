// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Two windows of one browser share the session cookie (inner#2399). When the
 * second window signs out, or signs in as another account, the first one
 * stops running as the account it shows and covers itself with a dialog whose
 * one button reloads into the browser's current state.
 *
 * Each case signs in through the form in a fresh context, so the sessions it
 * ends are its own and the slot's stored sessions stay untouched.
 */
import { expect, type Browser, type BrowserContext, type Page } from 'playwright/test';

import { test } from '../helpers/slot';
import { credentialsFor } from '../helpers/credentials';
import { smokeProjectUrl } from '../helpers/project';
import { signIn, signOut } from '../helpers/session';

/**
 * A context with no session, so the case owns every session it makes.
 * @param browser - The browser.
 * @returns The context.
 */
async function freshContext(browser: Browser): Promise<BrowserContext> {
  return await browser.newContext({ storageState: { cookies: [], origins: [] } });
}

/**
 * Sign the first window in as A and open A's Project there.
 * @param context - The case's context.
 * @returns The first window, on the Project page.
 */
async function firstWindowOnProject(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  const a = credentialsFor('A');
  await signIn(page, a.email, a.password);
  await page.goto(smokeProjectUrl('A'));
  await expect(page.getByTestId('space-drawer-trigger')).toBeVisible({ timeout: 30_000 });
  return page;
}

test('a window signed in as another account in the same browser covers the first one, which reloads into it', async ({ browser }) => {
  const context = await freshContext(browser);
  try {
    const first = await firstWindowOnProject(context);
    const second = await context.newPage();
    await signOut(second);
    const b = credentialsFor('B');
    await signIn(second, b.email, b.password);

    const dialog = first.getByRole('alertdialog');
    await expect(dialog).toContainText('Switched to another account', { timeout: 15_000 });
    await expect(dialog).toContainText(b.email);

    await dialog.getByRole('button', { name: 'Refresh' }).click();
    await expect(first.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
    const me = await first.evaluate(async () => {
      const res = await fetch('/api/v1/auth/me', { credentials: 'include' });
      return ((await res.json()) as { data: { email: string } }).data.email;
    });
    expect(me).toBe(b.email);
  } finally {
    await context.close();
  }
});

test('a window that signs out covers the first one, which goes to sign in again', async ({ browser }) => {
  const context = await freshContext(browser);
  try {
    const first = await firstWindowOnProject(context);
    const second = await context.newPage();
    await signOut(second);

    const dialog = first.getByRole('alertdialog');
    await expect(dialog).toContainText('Signed out', { timeout: 15_000 });

    await dialog.getByRole('button', { name: 'Sign in again' }).click();
    await first.waitForURL(/\/login/, { timeout: 30_000 });
  } finally {
    await context.close();
  }
});
