// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import type Redis from "ioredis";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn<(userId: string) => Promise<{ status: "active" | "frozen" | "gone"; accessVersion: number | null }>>(),
  revoked: vi.fn<(userId: string, ids: string[]) => Promise<void>>(),
  environment: { ENV: "dev", REDIS_KEY_PREFIX: "account-access-tests" },
}));

vi.mock("@core/config/env.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  env: mocks.environment,
}));
vi.mock("@core/infra/control-events.js", () => ({ publishSessionsRevoked: mocks.revoked }));
vi.mock("@core/auth/account-access.repo.js", () => ({ readAccountAccess: mocks.access }));
vi.mock("@core/auth/account-access.js", () => ({
  withActorAdmission: vi.fn(async (userId: string, callback: (tx: unknown, identity: { userId: string; accessVersion: number }) => Promise<unknown>): Promise<unknown> => {
    const found = await mocks.access(userId);
    if (found.status !== "active" || found.accessVersion === null) throw Object.assign(new Error("Account admission refused"), { code: found.status === "frozen" ? "account_frozen" : "session_ended" });
    return callback({}, { userId, accessVersion: found.accessVersion });
  }),
}));

import { getSession, setSession, revokeSession, revokeAllSessions, revokeSessionsBefore, readSessionIdentity, sessionId } from "@core/infra/session-store.js";

const user = "02345678-1234-4234-8234-123456789abc";
const otherUser = "12345678-1234-4234-8234-123456789abc";
const ttl = 30 * 24 * 60 * 60;

/** Redis commands observed by the session store, backed by an isolated map. */
interface SessionStoreFixture {
  redis: Redis;
  data: Map<string, string>;
  get: ReturnType<typeof vi.fn<(key: string) => Promise<string | null>>>;
  set: ReturnType<typeof vi.fn<(key: string, value: string, mode: string, seconds: number) => Promise<string>>>;
  del: ReturnType<typeof vi.fn<(...keys: string[]) => Promise<number>>>;
}

/** Only the chainable read/delete operations the revocation path uses. */
interface SessionPipeline {
  get(key: string): SessionPipeline;
  del(key: string): SessionPipeline;
  exec(): Promise<Array<[null, string | number | null]>>;
}

/**
 * Provide observable Redis operations without opening any shared connection.
 * @returns A store whose keys, values and calls belong to one test.
 */
function sessionStore(): SessionStoreFixture {
  const data = new Map<string, string>();
  const get = vi.fn(async (key: string): Promise<string | null> => data.get(key) ?? null);
  const set = vi.fn(async (key: string, value: string, _mode: string, _seconds: number): Promise<string> => {
    data.set(key, value);
    return "OK";
  });
  const del = vi.fn(async (...keys: string[]): Promise<number> => {
    let deleted = 0;
    for (const key of keys) if (data.delete(key)) deleted += 1;
    return deleted;
  });
  /** Build the transaction/pipeline while leaving execution observable. */
  function pipeline(): SessionPipeline {
    const jobs: Array<() => Promise<string | number | null>> = [];
    const chain: SessionPipeline = {
      get(key) { jobs.push(() => get(key)); return chain; },
      del(key) { jobs.push(() => del(key)); return chain; },
      async exec() { return Promise.all(jobs.map(async (job): Promise<[null, string | number | null]> => [null, await job()])); },
    };
    return chain;
  }
  const redis = {
    get, set, del,
    multi: vi.fn(pipeline),
    pipeline: vi.fn(pipeline),
    scan: vi.fn(async (_cursor: string, _match: string, pattern: string): Promise<[string, string[]]> => ["0", [...data.keys()].filter((key) => key.startsWith(pattern.replace(/\*$/, "")))]),
  } as unknown as Redis;
  return { redis, data, get, set, del };
}

/** Encode the approved single-value versioned identity format. */
function encoded(userId: string, accessVersion: number): string {
  return JSON.stringify({ v: 1, userId, accessVersion });
}

/** A session key remains in the existing deployment namespace. */
function key(token: string): string {
  return `dev:session:${token}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ status: "active", accessVersion: 0 });
  mocks.revoked.mockResolvedValue(undefined);
});

describe("account version in a session identity", () => {
  it("reads a legacy UUID as epoch zero without changing its TTL", async () => {
    const store = sessionStore();
    store.data.set(key("legacy"), user);
    expect(await getSession(store.redis, "legacy")).toBe(user);
    expect(mocks.access.mock.calls).toEqual([[user]]);
    expect(store.set.mock.calls).toEqual([]);
    expect(store.del.mock.calls).toEqual([]);
  });

  it.each([0, 1, 7, 2147483647])("returns only the user ID for an accepted version %i", async (version) => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: version });
    store.data.set(key("current"), encoded(user, version));
    expect(await getSession(store.redis, "current")).toBe(user);
    expect(mocks.access.mock.calls).toEqual([[user]]);
    expect(store.set.mock.calls).toEqual([]);
  });

  it.each(["frozen", "gone"] as const)("refuses a legacy credential when the account is %s", async (status) => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status, accessVersion: status === "gone" ? null : 0 });
    store.data.set(key("legacy"), user);
    expect(await getSession(store.redis, "legacy")).toBeNull();
  });

  it.each(["frozen", "gone"] as const)("refuses a current encoded credential when the account is %s", async (status) => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status, accessVersion: status === "gone" ? null : 3 });
    store.data.set(key("encoded"), encoded(user, 3));
    expect(await getSession(store.redis, "encoded")).toBeNull();
  });

  it.each([[0, 1], [1, 0], [2, 3], [3, 2]])("refuses admitted version %i against current version %i", async (admitted, current) => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: current });
    store.data.set(key("outdated"), encoded(user, admitted));
    expect(await getSession(store.redis, "outdated")).toBeNull();
  });

  it("does not revive epoch-zero credentials after freeze and restore", async () => {
    const store = sessionStore();
    store.data.set(key("before-freeze"), user);
    expect(await getSession(store.redis, "before-freeze")).toBe(user);
    mocks.access.mockResolvedValue({ status: "frozen", accessVersion: 1 });
    expect(await getSession(store.redis, "before-freeze")).toBeNull();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: 1 });
    expect(await getSession(store.redis, "before-freeze")).toBeNull();
    store.data.set(key("after-restore"), encoded(user, 1));
    expect(await getSession(store.redis, "after-restore")).toBe(user);
  });

  it("does not read account state for an absent credential", async () => {
    const store = sessionStore();
    expect(await getSession(store.redis, "absent")).toBeNull();
    expect(mocks.access.mock.calls).toEqual([]);
  });

  it.each([
    "not-a-uuid", "", "null", "{}", "[]", "{malformed",
    JSON.stringify({ v: 2, userId: user, accessVersion: 0 }),
    JSON.stringify({ v: 1, userId: otherUser, accessVersion: -1 }),
    JSON.stringify({ v: 1, userId: user, accessVersion: 0.5 }),
    JSON.stringify({ v: 1, userId: user, accessVersion: 2147483648 }),
    JSON.stringify({ v: 1, userId: user, accessVersion: "0" }),
    JSON.stringify({ v: 1, userId: "not-a-uuid", accessVersion: 0 }),
    JSON.stringify({ v: 1, userId: user }),
  ])("fails closed for the invalid stored identity %s", async (value) => {
    const store = sessionStore();
    store.data.set(key("invalid"), value);
    expect(await getSession(store.redis, "invalid")).toBeNull();
    expect(mocks.access.mock.calls).toEqual([]);
  });

  it("stores the complete admitted identity in one TTL-bearing SET", async () => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: 6 });
    await setSession(store.redis, "new-session", user);
    expect(store.set.mock.calls).toEqual([[key("new-session"), encoded(user, 6), "EX", ttl]]);
    expect(store.data.get(key("new-session"))).toBe(encoded(user, 6));
  });

  it("keeps the original TTL on versioned lookups", async () => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: 1 });
    store.data.set(key("no-refresh"), encoded(user, 1));
    expect(await getSession(store.redis, "no-refresh")).toBe(user);
    expect(store.set.mock.calls).toEqual([]);
    expect(store.del.mock.calls).toEqual([]);
  });

  it("propagates account-store failure without accepting the credential", async () => {
    const store = sessionStore();
    const cause = new Error("Account store unavailable");
    mocks.access.mockRejectedValue(cause);
    store.data.set(key("blocked-on-read"), user);
    await expect(getSession(store.redis, "blocked-on-read")).rejects.toThrow("Account store unavailable");
    expect(store.set.mock.calls).toEqual([]);
  });

  it("compares exact access versions across generated UUIDs", async () => {
    await fc.assert(fc.asyncProperty(fc.uuid(), fc.integer({ min: 0, max: 2147483646 }), async (userId, version) => {
      const store = sessionStore();
      mocks.access.mockResolvedValue({ status: "active", accessVersion: version });
      store.data.set(key("current"), encoded(userId, version));
      store.data.set(key("old"), encoded(userId, version + 1));
      expect(await getSession(store.redis, "current")).toBe(userId);
      expect(await getSession(store.redis, "old")).toBeNull();
    }), { seed: 2264, numRuns: 100 });
  });
});

describe("revocation uses the decoded identity", () => {
  it.each([user, encoded(user, 4)])("announces the decoded owner for one revoked identity %s", async (value) => {
    const store = sessionStore();
    store.data.set(key("ended"), value);
    expect(await revokeSession(store.redis, "ended")).toEqual({});
    expect(store.data.has(key("ended"))).toBe(false);
    expect(mocks.revoked.mock.calls).toEqual([[user, [sessionId("ended")]]]);
  });

  it("ends legacy and encoded sessions without ending another account's identity", async () => {
    const store = sessionStore();
    store.data.set(key("legacy"), user);
    store.data.set(key("encoded"), encoded(user, 7));
    store.data.set(key("other"), encoded(otherUser, 7));
    expect(await revokeAllSessions(store.redis, user)).toEqual({});
    expect([...store.data.entries()]).toEqual([[key("other"), encoded(otherUser, 7)]]);
    expect(mocks.revoked.mock.calls).toEqual([[user, [sessionId("legacy"), sessionId("encoded")]]]);
  });

  it("keeps exactly the requested token while ending other encoded sessions", async () => {
    const store = sessionStore();
    store.data.set(key("keep"), encoded(user, 8));
    store.data.set(key("end"), encoded(user, 8));
    expect(await revokeAllSessions(store.redis, user, { keep: "keep" })).toEqual({});
    expect([...store.data.entries()]).toEqual([[key("keep"), encoded(user, 8)]]);
    expect(mocks.revoked.mock.calls).toEqual([[user, [sessionId("end")]]]);
  });

  it("does not publish an encoded identity as an account ID when signaling fails", async () => {
    const store = sessionStore();
    const failure = new Error("Control stream unavailable");
    mocks.revoked.mockRejectedValue(failure);
    store.data.set(key("ended"), encoded(user, 2));
    expect(await revokeSession(store.redis, "ended")).toEqual({ signalFailure: failure });
    expect(mocks.revoked.mock.calls).toEqual([[user, [sessionId("ended")]]]);
    expect(store.data.has(key("ended"))).toBe(false);
  });

  it("announces nothing for a session already absent", async () => {
    const store = sessionStore();
    expect(await revokeSession(store.redis, "missing")).toEqual({});
    expect(mocks.revoked.mock.calls).toEqual([]);
  });
});

describe("version-aware identity and immutable freeze cutoffs", () => {
  it("returns the same exact version that the account accepted", async () => {
    const store = sessionStore();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: 3 });
    store.data.set(key("versioned"), encoded(user, 3));
    expect(await readSessionIdentity(store.redis, "versioned")).toEqual({ userId: user, accessVersion: 3 });
    store.data.set(key("legacy"), user);
    expect(await readSessionIdentity(store.redis, "legacy")).toBeNull();
    mocks.access.mockResolvedValue({ status: "active", accessVersion: 0 });
    expect(await readSessionIdentity(store.redis, "legacy")).toEqual({ userId: user, accessVersion: 0 });
  });

  it.each([1, 2, 2147483647])("deletes only identities older than the exclusive cutoff %i", async (cutoff) => {
    const store = sessionStore();
    store.data.set(key("legacy"), user);
    store.data.set(key("zero"), encoded(user, 0));
    store.data.set(key("current"), encoded(user, cutoff));
    store.data.set(key("future"), encoded(user, 2147483647));
    store.data.set(key("other"), encoded(otherUser, 0));
    store.data.set(key("invalid"), "not-an-identity");
    expect(await revokeSessionsBefore(store.redis, user, cutoff)).toEqual({});
    expect([...store.data.entries()]).toEqual([
      [key("current"), encoded(user, cutoff)], [key("future"), encoded(user, 2147483647)],
      [key("other"), encoded(otherUser, 0)], [key("invalid"), "not-an-identity"],
    ]);
    expect(mocks.revoked.mock.calls).toEqual([[user, [sessionId("legacy"), sessionId("zero")]]]);
    expect(mocks.access.mock.calls).toEqual([]);
  });

  it("does not end restored identities when an old freeze is replayed", async () => {
    const store = sessionStore();
    store.data.set(key("restored"), encoded(user, 2));
    expect(await revokeSessionsBefore(store.redis, user, 1)).toEqual({});
    expect(store.data.get(key("restored"))).toBe(encoded(user, 2));
    expect(mocks.revoked.mock.calls).toEqual([]);
  });

  it("never deletes a generated identity at or above the immutable cutoff", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 2147483647 }), fc.integer({ min: 0, max: 2147483647 }), async (cutoff, version) => {
      const store = sessionStore();
      store.data.set(key("candidate"), encoded(user, version));
      await revokeSessionsBefore(store.redis, user, cutoff);
      expect(store.data.has(key("candidate"))).toBe(version >= cutoff);
    }), { seed: 22641, numRuns: 100 });
  });

  it.each([0, -1, 0.5, 2147483648, Number.NaN, Number.POSITIVE_INFINITY])("rejects invalid cutoff %s without touching credentials", async (cutoff) => {
    const store = sessionStore();
    await expect(revokeSessionsBefore(store.redis, user, cutoff)).rejects.toThrow("Invalid session cutoff version");
    expect(store.get.mock.calls).toEqual([]);
    expect(store.del.mock.calls).toEqual([]);
  });

  it("fails a revocation whose pipeline reports a read error", async () => {
    const store = sessionStore();
    store.data.set(key("candidate"), encoded(user, 0));
    const failure = new Error("Session scan read failed");
    vi.mocked(store.redis.pipeline).mockReturnValue({ get: vi.fn(), exec: vi.fn().mockResolvedValue([[failure, null]]) } as unknown as ReturnType<Redis["pipeline"]>);
    await expect(revokeSessionsBefore(store.redis, user, 1)).rejects.toThrow("Session scan read failed");
    expect(store.data.get(key("candidate"))).toBe(encoded(user, 0));
    expect(mocks.revoked.mock.calls).toEqual([]);
  });

  it("does not announce success when the single-session delete failed", async () => {
    const store = sessionStore();
    store.data.set(key("candidate"), encoded(user, 0));
    const failure = new Error("Session deletion failed");
    vi.mocked(store.redis.multi).mockReturnValue({ get: vi.fn().mockReturnThis(), del: vi.fn().mockReturnThis(), exec: vi.fn().mockResolvedValue([[null, encoded(user, 0)], [failure, null]]) } as unknown as ReturnType<Redis["multi"]>);
    await expect(revokeSession(store.redis, "candidate")).rejects.toThrow("Session deletion failed");
    expect(mocks.revoked.mock.calls).toEqual([]);
  });
});
