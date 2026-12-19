// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Registering an account the way the product does it on this stack (#287).
 *
 * With no email backend, `POST /auth/register` creates the account and signs
 * it in. With one enabled, it only mails a six-digit code; the account exists
 * once `POST /auth/register/verify` is sent that code. The code is read from
 * the local Mailpit inbox, which `pnpm dev:mailpit` starts and points the
 * server's SMTP at.
 */

import path from 'node:path';
import { expect, type APIRequestContext } from 'playwright/test';

import { loadRootEnv } from '../../dev-ports.mjs';

const CODE_PATTERN = /\b(\d{6})\b/;
const POLL_EVERY_MS = 250;
const POLL_FOR_MS = 20_000;

interface MailpitSearch {
  messages?: { ID: string; Created: string }[];
}

interface MailpitMessage {
  Text?: string;
}

/**
 * The Mailpit inbox on this machine, at the web port docker-compose.yml
 * publishes it on.
 * @returns The inbox URL.
 */
function mailpitUrl(): string {
  // loadRootEnv reads two levels above the directory it is given, so it is given the web package.
  const port = (loadRootEnv('development', path.resolve(__dirname, '../..')).MAILPIT_HTTP_PORT ?? '').trim() || '8025';
  return `http://127.0.0.1:${port}`;
}

/**
 * Wait for a matching value in the newest local email to an address.
 * @param api - A request context that can read Mailpit.
 * @param to - The recipient address.
 * @param since - The earliest message that belongs to this operation.
 * @param extract - Extracts the value the caller is waiting for.
 * @param purpose - The requested value, included in a failure message.
 * @returns The extracted value.
 * @throws {Error} When the local inbox is unavailable or no matching email arrives.
 */
async function readMailValue(
  api: APIRequestContext,
  to: string,
  since: Date,
  extract: (text: string) => string | undefined,
  purpose: string,
): Promise<string> {
  const inbox = mailpitUrl();
  const reachable = await api.get(`${inbox}/api/v1/info`).then((r) => r.ok()).catch(() => false);
  if (!reachable) {
    throw new Error(
      `Email is enabled on this stack, so ${purpose} must reach Mailpit, and no inbox answers at ${inbox}. ` +
        'Start the stack with `pnpm dev:mailpit` to catch mail locally.',
    );
  }
  const deadline = Date.now() + POLL_FOR_MS;
  while (Date.now() < deadline) {
    const found = await api.get(`${inbox}/api/v1/search`, {
      params: { query: `to:"${to}"` },
    });
    const newest = ((await found.json()) as MailpitSearch).messages
      ?.filter((m) => new Date(m.Created) >= since)
      .sort((a, b) => b.Created.localeCompare(a.Created))[0];
    if (newest) {
      const message = (await (await api.get(`${inbox}/api/v1/message/${newest.ID}`)).json()) as MailpitMessage;
      const value = extract(message.Text ?? '');
      if (value) return value;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
  }
  throw new Error(
    `No ${purpose} reached ${to} in Mailpit within ${POLL_FOR_MS / 1000}s. ` +
      'Mail reaches Mailpit only when the stack runs under `pnpm dev:mailpit`.',
  );
}

/**
 * Wait for the newest sign-up code mailed to an address after the operation began.
 * @param api - Any request context.
 * @param to - The address the code was mailed to.
 * @param since - The start of the sign-up operation.
 * @returns The six digits.
 * @throws {Error} When no matching code reaches Mailpit.
 */
export function readSignupCode(api: APIRequestContext, to: string, since: Date): Promise<string> {
  return readMailValue(api, to, since, (text) => CODE_PATTERN.exec(text)?.[1], 'sign-up code');
}

/**
 * Read the registration link from a real invitation email in the local inbox.
 * @param api - Any request context.
 * @param to - The address invited to register.
 * @param since - The start of the invitation operation.
 * @returns The registration link carrying the invitation token.
 * @throws {Error} When no matching invitation email reaches Mailpit.
 */
export function readSignupInvitationLink(api: APIRequestContext, to: string, since: Date): Promise<string> {
  return readMailValue(api, to, since,
    (text) => /https?:\/\/[^\s<>"']+\/register\?invite=[a-zA-Z0-9_-]+/.exec(text)?.[0],
    'invitation registration link');
}

/**
 * Whether this stack signs people up with a mailed code.
 * @param api - A request context aimed at the app.
 * @returns `true` when an email backend is enabled.
 */
export async function emailVerification(api: APIRequestContext): Promise<boolean> {
  const res = await api.get('/api/v1/auth/options');
  expect(res.ok(), `auth/options answered ${res.status()}`).toBe(true);
  const value = ((await res.json()) as { data: { emailVerification?: unknown } }).data.emailVerification;
  expect(typeof value, 'auth/options must answer emailVerification as a boolean').toBe('boolean');
  return value === true;
}

/**
 * Create an account and leave `api` signed in as it, whichever way this
 * stack signs people up.
 * @param api - A request context aimed at the app; it keeps the cookies.
 * @param credentials - The address and password to register.
 * @returns Nothing; `api` carries the new session.
 * @throws {Error} When any step is refused.
 */
export async function registerAccount(
  api: APIRequestContext,
  credentials: { email: string; password: string },
): Promise<void> {
  const withCode = await emailVerification(api);

  const since = new Date(Date.now() - 1000);
  const registered = await api.post('/api/v1/auth/register', { data: credentials });
  const expected = withCode ? 202 : 201;
  expect(
    registered.status(),
    `register answered ${registered.status()}: ${(await registered.text()).slice(0, 200)}`,
  ).toBe(expected);
  if (!withCode) return;

  const code = await readSignupCode(api, credentials.email, since);
  const verified = await api.post('/api/v1/auth/register/verify', { data: { code } });
  expect(
    verified.status(),
    `register/verify answered ${verified.status()}: ${(await verified.text()).slice(0, 200)}`,
  ).toBe(201);
}
