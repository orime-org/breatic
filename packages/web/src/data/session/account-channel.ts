// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What one page of the site tells the others when it signs in or out
 * (inner#2399 design §5.2). `BroadcastChannel` reaches every page of the same
 * origin and never the sender itself; pages on other sites sharing the cookie
 * learn from collab instead.
 */
export type AccountMessage =
  | { type: 'signed-in'; userId: string; email: string }
  | { type: 'signed-out' };

const CHANNEL_NAME = 'breatic-account';

let channel: BroadcastChannel | null = null;
const listeners = new Set<(message: AccountMessage) => void>();

/**
 * The page's one channel, opened on first use.
 * @returns The channel.
 */
function open(): BroadcastChannel {
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const message = parse(event.data);
      if (!message) return;
      for (const listener of listeners) listener(message);
    };
  }
  return channel;
}

/**
 * Read a message another page posted.
 * @param data - What arrived.
 * @returns The message, or null when it is not one of ours.
 */
function parse(data: unknown): AccountMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === 'signed-out') return { type: 'signed-out' };
  if (m.type === 'signed-in' && typeof m.userId === 'string' && typeof m.email === 'string') {
    return { type: 'signed-in', userId: m.userId, email: m.email };
  }
  return null;
}

/**
 * Tell the other pages this page signed in.
 * @param user - Who signed in.
 * @param user.userId - The account id.
 * @param user.email - The account email, which their dialog names.
 */
export function announceSignedIn(user: { userId: string; email: string }): void {
  open().postMessage({ type: 'signed-in', userId: user.userId, email: user.email });
}

/** Tell the other pages this page signed out. */
export function announceSignedOut(): void {
  open().postMessage({ type: 'signed-out' });
}

/**
 * Hear what the other pages announce.
 * @param listener - Called with each message.
 * @returns The unsubscribe function.
 */
export function onAccountMessage(listener: (message: AccountMessage) => void): () => void {
  open();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
