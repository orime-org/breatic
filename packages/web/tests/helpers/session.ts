// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Changing who is signed in, in a browser that is already signed in.
 *
 * No case needs this to get started: setup signs both accounts in once and the
 * config hands every project the cookies, so a page opens signed in. What is
 * left is the one question that can only be asked by swapping accounts inside
 * one browser — whether one account's stored strip reaches the next account's
 * — and that cannot be answered by building a second context, because the
 * storage under test belongs to the first one.
 *
 * The few cases that sign in through the form submit it through here.
 */
import { expect, type Page, type Response } from 'playwright/test';

/**
 * The storage state of a browser with no session. A context that signs in
 * starts from this: a sign-in ends the session the browser carries
 * (inner#2399), and the session a context inherits is the worker slot's,
 * which every other case shares.
 */
export const NO_SESSION = { cookies: [], origins: [] };

/**
 * Fill the login form and submit it, the way a person does, and hand back the
 * server's answer to the sign-in, for the caller to judge.
 * @param page - A page on the login route.
 * @param email - The address to type, as typed.
 * @param password - The password to type.
 * @returns The answer to the submission.
 */
export async function submitSignIn(page: Page, email: string, password: string): Promise<Response> {
  await expect(page.locator('#login-email')).toBeVisible({ timeout: 20_000 });
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  // Read the answer to the sign-in itself. A refusal arrives as a status code,
  // and waiting on the URL alone turns it into a navigation timeout that says
  // nothing about why the page stayed put.
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/auth/login'), {
      timeout: 20_000,
    }),
    // The email form's own button: the Google sign-in beside it is a form too.
    page.locator('form', { has: page.locator('#login-email') }).locator('button[type="submit"]').click(),
  ]);
  return answer;
}

/**
 * Sign in through the login form, the way a person does.
 * @param page - The page to sign in.
 * @param email - The account's address.
 * @param password - That account's password.
 * @throws {Error} When the server refuses the sign-in, or the app never leaves
 *   the login route.
 */
export async function signIn(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await page.goto('/login');
  const answer = await submitSignIn(page, email, password);
  if (!answer.ok()) {
    const said = await answer.text().catch(() => '');
    throw new Error(`sign-in refused (${answer.status()}): ${said.slice(0, 200)}`);
  }
  await page.waitForURL(/\/(studio|project)/, { timeout: 20_000 });
}

/**
 * Sign out through the account menu, the way a person does.
 * @param page - The signed-in page.
 * @throws {Error} When the sign-out never reaches the login route.
 */
export async function signOut(page: Page): Promise<void> {
  await page.goto('/studio');
  await page.getByRole('button', { name: 'Account' }).click();
  const menu = page.locator('[data-testid="account-menu"]');
  await expect(menu).toBeVisible({ timeout: 10_000 });
  await menu.getByTestId('account-menu-sign-out').click();
  await page.waitForURL(/\/login/, { timeout: 20_000 });
}
