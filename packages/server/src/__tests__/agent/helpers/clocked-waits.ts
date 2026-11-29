// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Fake process-inbox waits on a fake clock, for the Agent turn's final check
 * (inner#2072 design 4.4, 5.7 F6).
 *
 * A wait that gets no message moves the fake clock to the `until` it was
 * given and answers null, as the real inbox does when `until` passes. Every
 * `next` call and every remote read the test records lands in one ordered
 * event list, so a test can say what happened between two waits.
 */

import { vi, type Mock } from "vitest";

/** The process inbox id every fake wait carries. */
export const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

/** One call to a wait's `next`: what it waited for and when it was asked. */
export interface WaitCall {
  until: number;
  at: number;
}

/** A fake wait on the process inbox. */
export interface ClockedWait {
  waiter: { inbox: string; key: string };
  next: Mock;
  close: Mock;
  calls: WaitCall[];
}

/** The fake process waits a turn is handed. */
export interface ClockedWaits {
  register: Mock;
  made: ClockedWait[];
}

/** How a driven call ended. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; err: unknown };

/** A guard against a turn that never stops waiting. */
const MAX_WAIT_CALLS = 500;

/**
 * Fake process waits whose `next` answers what `script` gives, or null at `until`.
 * @param events - The ordered event list `next` calls are written to as "wait".
 * @param script - Gives the message for the n-th `next` call (0-based), or undefined for none.
 * @returns The waits and the ones made.
 * @throws {Error} From `next` when a turn waits more than the guard allows.
 */
export function clockedWaits(events: string[], script: (wait: ClockedWait, call: number) => unknown): ClockedWaits {
  const made: ClockedWait[] = [];
  const register = vi.fn((key: string) => {
    const wait: ClockedWait = { waiter: { inbox: INBOX, key }, next: vi.fn(), close: vi.fn(), calls: [] };
    wait.next.mockImplementation(async (until: number) => {
      const call = wait.calls.length;
      if (call >= MAX_WAIT_CALLS) throw new Error("the turn kept waiting past the guard");
      wait.calls.push({ until, at: Date.now() });
      events.push("wait");
      const message = script(wait, call);
      if (message !== undefined && message !== null) return message;
      vi.setSystemTime(Math.max(Date.now(), until));
      return null;
    });
    made.push(wait);
    return wait;
  });
  return { register, made };
}

/** How long, in real time, a driven call may take before the guard gives up on it. */
const DRIVE_REAL_MS = 10_000;

/**
 * Run a call to its end on the fake clock, advancing timers until it settles.
 *
 * The clock moves only while a fake timer is pending. While none is, the call
 * is waiting on real work (WebCrypto's digest runs off the event loop), so the
 * driver yields one real turn of the event loop instead: advancing then would
 * let fake time pass before the call reads the clock, by however long the real
 * work takes on a loaded machine.
 * @param promise - The call.
 * @returns How it ended.
 * @throws {Error} When it has not settled after the guard's worth of advancing or of real time.
 */
export async function drive<T>(promise: Promise<T>): Promise<Outcome<T>> {
  let outcome: Outcome<T> | undefined;
  promise.then(
    (value) => { outcome = { ok: true, value }; },
    (err: unknown) => { outcome = { ok: false, err }; },
  );
  const giveUpAt = performance.now() + DRIVE_REAL_MS;
  for (let advances = 0; advances < 20_000 && outcome === undefined && performance.now() < giveUpAt;) {
    if (vi.getTimerCount() === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }
    await vi.advanceTimersByTimeAsync(50);
    advances += 1;
  }
  if (outcome === undefined) throw new Error("the call never settled");
  return outcome;
}
