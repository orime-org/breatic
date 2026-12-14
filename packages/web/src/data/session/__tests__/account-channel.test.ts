// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The message pages of the same site send each other when one of them signs
 * in or out (inner#2399 design §5.2).
 *
 * Another page is stood in for by a second `BroadcastChannel` on the same
 * name, which is exactly what another page of the site is.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  announceSignedIn,
  announceSignedOut,
  onAccountMessage,
  type AccountMessage,
} from '@web/data/session/account-channel';

const CHANNEL = 'breatic-account';

let otherPage: BroadcastChannel;
let heardByOther: unknown[];

/**
 * Let queued channel messages be delivered.
 * @returns After the message loop turned.
 */
function deliver(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
  heardByOther = [];
  otherPage = new BroadcastChannel(CHANNEL);
  otherPage.onmessage = (event: MessageEvent) => heardByOther.push(event.data);
});

afterEach(() => {
  otherPage.close();
});

describe('announcing to the other pages', () => {
  it('says who signed in, by id and email', async () => {
    announceSignedIn({ userId: 'u-b', email: 'b@example.test' });
    await deliver();
    expect(heardByOther).toEqual([{ type: 'signed-in', userId: 'u-b', email: 'b@example.test' }]);
  });

  it('says that the browser signed out', async () => {
    announceSignedOut();
    await deliver();
    expect(heardByOther).toEqual([{ type: 'signed-out' }]);
  });
});

describe('hearing the other pages', () => {
  it('passes on what another page announced', async () => {
    const heard: AccountMessage[] = [];
    const stop = onAccountMessage((m) => heard.push(m));
    otherPage.postMessage({ type: 'signed-in', userId: 'u-b', email: 'b@example.test' });
    otherPage.postMessage({ type: 'signed-out' });
    await deliver();
    stop();
    expect(heard).toEqual([
      { type: 'signed-in', userId: 'u-b', email: 'b@example.test' },
      { type: 'signed-out' },
    ]);
  });

  it.each([
    ['an unknown type', { type: 'renamed' }],
    ['a sign-in without an email', { type: 'signed-in', userId: 'u-b' }],
    ['a sign-in without an id', { type: 'signed-in', email: 'b@example.test' }],
    ['a bare string', 'signed-out'],
    ['nothing', null],
  ])('ignores %s', async (_name, data) => {
    const listener = vi.fn();
    const stop = onAccountMessage(listener);
    otherPage.postMessage(data);
    await deliver();
    stop();
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not hear its own announcement', async () => {
    const listener = vi.fn();
    const stop = onAccountMessage(listener);
    announceSignedOut();
    await deliver();
    stop();
    expect(listener).not.toHaveBeenCalled();
  });

  it('stops passing messages on once unsubscribed', async () => {
    const listener = vi.fn();
    onAccountMessage(listener)();
    otherPage.postMessage({ type: 'signed-out' });
    await deliver();
    expect(listener).not.toHaveBeenCalled();
  });
});
