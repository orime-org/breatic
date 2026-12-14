// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether collab said the session this page's connections opened with ended.
 * Collab writes it (`data/yjs/collab-socket.tsx`); the account watcher reads
 * it. It lives apart from the socket so the app shell can read it without
 * loading the collaboration runtime.
 */
let ended = false;
const listeners = new Set<() => void>();

/** Collab ended this page's session: remember it and tell whoever listens, once until cleared. */
export function markSessionEnded(): void {
  if (ended) return;
  ended = true;
  for (const listener of listeners) listener();
}

/** A handshake was accepted again, or the page dropped its connections: the session stands. */
export function clearSessionEnded(): void {
  ended = false;
}

/**
 * Whether collab said this page's session ended since the last accepted handshake.
 * @returns True once it did.
 */
export function readSessionEnded(): boolean {
  return ended;
}

/**
 * Be told when collab ends this page's session, which is how a page learns of
 * a sign-in on another site sharing the cookie (inner#2399).
 * @param listener - Called each time the session is found ended.
 * @returns The unsubscribe function.
 */
export function onSessionEnded(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
