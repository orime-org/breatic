// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { AccountConsumerInput, AccountConsumerRuntime, AccountIdentity, DbTx } from "@breatic/core";
import type { UpgradeSessionGate } from "@collab/infra/upgrade-session-gate.js";
import { vi } from "vitest";

/** An explicit prior admission, scoped to post-upgrade document tests. */
interface AdmittedPeer {
  remoteAddress: string;
  _hocuspocus: { socketId: string };
  accountAdmission: { identity: AccountIdentity; active: boolean };
  close: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
}

/**
 * Give a synthetic document peer its original, already admitted identity.
 * @param socketId - The transport id already used by the document fixture.
 * @param userId - The original authenticated user of this transport.
 * @returns A peer whose close ends its explicit admission.
 */
export function admittedPeerFixture(socketId: string, userId = "u1"): AdmittedPeer {
  const accountAdmission = { identity: { userId, accessVersion: 0 }, active: true };
  return {
    remoteAddress: "10.0.0.1",
    _hocuspocus: { socketId },
    accountAdmission,
    close: vi.fn(() => { accountAdmission.active = false; }),
    send: vi.fn(),
  };
}

/**
 * Keep post-upgrade size/filter unit tests at their existing dependency boundary.
 * Native request admission and transport guards remain real in
 * infra/__tests__/upgrade-session-gate.test.ts, account-socket.test.ts and the
 * account-freeze collab integration suite. Missing or closed admissions refuse.
 * @returns The dependency stand-in for explicitly admitted peers only.
 */
export function createPostUpgradeSessionGateFixture(): UpgradeSessionGate {
  const owned = new Set<AdmittedPeer["accountAdmission"]>();
  /**
   * Read the fixed prior identity without inferring it from a document id.
   * @param peer - The synthetic post-upgrade peer.
   * @returns Its active admission, if explicitly supplied.
   */
  function admissionOf(peer: object): AdmittedPeer["accountAdmission"] | undefined {
    const admission = (peer as Partial<AdmittedPeer>).accountAdmission;
    if (!admission?.active || !admission.identity?.userId) return undefined;
    owned.add(admission);
    return admission;
  }
  return {
    onUpgrade: async () => { throw new Error("Native upgrade requires the real session gate fixture"); },
    stop: () => {},
    onDestroy: async () => { for (const admission of owned) admission.active = false; },
    userOf: (peer) => admissionOf(peer)?.identity.userId,
    guardPeer: (peer) => admissionOf(peer) !== undefined,
  };
}

/**
 * Supply the consumer dependency for document-mechanism unit tests only.
 * Account admission and distributed freeze are exercised by their own core and
 * real collab integration suites; this fixture opens no database or subscriber.
 * @returns A runtime with locally owned consumer lifetimes.
 */
export function createAccountConsumerFixture(): AccountConsumerRuntime {
  const consumers = new Set<{ active: boolean; stop: AccountConsumerInput["stop"] }>();
  return {
    start: async () => {},
    register: async (input) => {
      const consumer = { active: true, stop: input.stop };
      consumers.add(consumer);
      return {
        isActive: () => consumer.active,
        release: async () => { consumer.active = false; consumers.delete(consumer); },
      };
    },
    freeze: async () => { throw new Error("Freeze requires the account integration fixture"); },
    close: async () => {
      for (const consumer of consumers) consumer.active = false;
      await Promise.all([...consumers].map((consumer) => consumer.stop("interrupted")));
      consumers.clear();
    },
  };
}

/**
 * Supply an already admitted identity, following server's coreMock precedent.
 * The collab hooks under test pass an empty short-admission callback; database
 * work must use a real database fixture rather than this dependency stand-in.
 * @param userId - The identity supplied by the connection fixture.
 * @param callback - The hook's already admitted work.
 * @param expectedVersion - The original connection identity's version.
 * @returns The callback result.
 * @throws {Error} When a callback unexpectedly accesses the database.
 */
export async function withAdmittedAccountFixture<T>(userId: string, callback: (tx: DbTx, identity: AccountIdentity) => Promise<T>, expectedVersion = 0): Promise<T> {
  const tx = new Proxy({} as DbTx, {
    get: () => { throw new Error("Database work requires the account integration fixture"); },
  });
  return callback(tx, { userId, accessVersion: expectedVersion });
}
