// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { STORAGE_KEYS } from '@web/lib/storage-keys';

/** Reads what one part holds now. */
type Collect = () => unknown;

/** What each part asked to keep, read when the page goes. */
const collectors = new Map<string, Collect>();
/** What the page before this one kept; read once, on first ask. */
let carried: Record<string, unknown> | null | undefined;
/** Update was pressed and nothing has been pressed since. */
let armed = false;
/** Told each time `armed` changes. */
const listeners = new Set<() => void>();

/**
 * Set whether Update is pending, telling whoever shows it.
 * @param next - Pending or not.
 */
function setArmed(next: boolean): void {
  if (armed === next) return;
  armed = next;
  for (const listener of listeners) listener();
}

/**
 * Reload into a new release or the account now signed in, the pressed button busy until the page goes. What the user
 * has not sent is kept, as on every reload ({@link keepAcrossReload}).
 */
export function reloadForUpdate(): void {
  setArmed(true);
  window.location.reload();
}

/**
 * Whether Update was pressed and the page is still here waiting for the next
 * one (inner#1729): the old page stays until the new one arrives.
 * @returns True from Update until the next press.
 */
export function isUpdatePending(): boolean {
  return armed;
}

/**
 * Hear each change of {@link isUpdatePending}.
 * @param listener - Called on each change.
 * @returns Stops listening.
 */
export function subscribeUpdatePending(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether Update is pending, for the button that shows it.
 * @returns True from Update until the next press.
 */
export function useUpdatePending(): boolean {
  return React.useSyncExternalStore(subscribeUpdatePending, isUpdatePending);
}

/**
 * Ask for a part's state to be there on the next page of this tab, and get back what the page before kept for it.
 *
 * Kept whatever sends the page away (inner#1040): Update, a payment, a reload by hand. A page is told that it is
 * going and not why, so asking why loses the user's words whenever the guess is wrong.
 * @param part - The part's name; one per store.
 * @param collect - What the part holds now, read as the page goes.
 * @returns What the page before kept for this part, or undefined.
 */
export function keepAcrossReload(part: string, collect: Collect): unknown {
  collectors.set(part, collect);
  if (carried === undefined) carried = readCarried();
  return carried?.[part];
}

/**
 * Take what the page before wrote, leaving nothing for a later reload.
 * @returns The stored parts, or null when there are none.
 */
function readCarried(): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEYS.reloadDrafts);
    sessionStorage.removeItem(STORAGE_KEYS.reloadDrafts);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    // Storage blocked or not ours: start empty.
    return null;
  }
}

/**
 * Write every part as the page goes. `pagehide` fires only when it really does, so words sent after a cancelled leave
 * are never kept. A page no part asked on leaves alone what the page before wrote; a part this page never loaded is
 * passed on as it came.
 */
function writeCarried(): void {
  setArmed(false);
  if (collectors.size === 0) return;
  const parts: Record<string, unknown> = { ...carried };
  for (const [part, collect] of collectors) parts[part] = collect();
  try {
    sessionStorage.setItem(STORAGE_KEYS.reloadDrafts, JSON.stringify(parts));
  } catch {
    // Storage blocked: the page goes without them.
  }
}

/**
 * Drop what was written when the page itself comes back from the browser's cache: it holds everything still, and if it
 * then ends without `pagehide`, as in a crash, the next page would bring back words long since sent.
 * @param event - The `pageshow` event; `persisted` is true only on a restore.
 */
function dropCarried(event: PageTransitionEvent): void {
  if (!event.persisted || collectors.size === 0) return;
  try {
    sessionStorage.removeItem(STORAGE_KEYS.reloadDrafts);
  } catch {
    // Storage blocked: nothing was written either.
  }
}

/**
 * Any press after Update means the leave prompt may have been cancelled, so
 * its spinner stops. Pressing Update again starts it again, because its own
 * click fires after this.
 */
function disarm(): void {
  setArmed(false);
}

window.addEventListener('keydown', disarm, true);
window.addEventListener('pointerdown', disarm, true);
window.addEventListener('pagehide', writeCarried);
window.addEventListener('pageshow', dropCarried);
