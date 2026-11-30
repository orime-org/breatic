// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbTx } from "../../db/client.js";

const mocks = vi.hoisted(() => ({ read: vi.fn(), lock: vi.fn(), transaction: vi.fn(), tx: { identity: "transaction" }, order: [] as string[] }));
vi.mock("@core/db/client.js", () => ({ db: { transaction: mocks.transaction } }));
vi.mock("@core/auth/account-access.repo.js", () => ({ readAccountAccess: mocks.read, lockActorAccess: mocks.lock }));
import { AccountAccessError, withActorAdmission } from "../account-access.js";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;
  mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback(mocks.tx));
  mocks.lock.mockImplementation(async () => { mocks.order.push("lock"); });
  mocks.read.mockImplementation(async () => { mocks.order.push("read"); return { status: "active", accessVersion: 7 }; });
});

describe("actor admission", () => {
  it("locks before reading the account and hands the same transaction and version to work", async () => {
    const callback = vi.fn(async (tx: DbTx, identity: { userId: string; accessVersion: number }) => { mocks.order.push("work"); return { tx, identity, result: "accepted" }; });
    expect(await withActorAdmission("actor", callback)).toEqual({ tx: mocks.tx, identity: { userId: "actor", accessVersion: 7 }, result: "accepted" });
    expect(mocks.order).toEqual(["lock", "read", "work"]);
    expect(mocks.lock.mock.calls).toEqual([["actor", mocks.tx]]);
    expect(mocks.read.mock.calls).toEqual([["actor", mocks.tx]]);
  });
  it.each(["frozen", "gone"])("refuses %s before executing the callback", async (status) => {
    mocks.read.mockResolvedValue({ status, accessVersion: status === "gone" ? null : 7 });
    const callback = vi.fn(async () => "not accepted");
    await expect(withActorAdmission("actor", callback)).rejects.toMatchObject({ name: "AccountAccessError", code: status === "frozen" ? "account_frozen" : "session_ended" });
    expect(callback.mock.calls).toEqual([]);
  });
  it.each([0, 6, 8, -1, 0.5, 2147483648, Number.NaN])("refuses unmatched or invalid expected version %s", async (expected) => {
    const callback = vi.fn(async () => "not accepted");
    await expect(withActorAdmission("actor", callback, expected)).rejects.toMatchObject({ code: "session_ended" });
    expect(callback.mock.calls).toEqual([]);
  });
  it("accepts the exact expected version", async () => {
    expect(await withActorAdmission("actor", async (_tx, identity) => identity.accessVersion, 7)).toBe(7);
  });
  it("propagates a lock failure without reading or admitting", async () => {
    mocks.lock.mockRejectedValue(new Error("lock failed"));
    const callback = vi.fn(async () => "not accepted");
    await expect(withActorAdmission("actor", callback)).rejects.toThrow("lock failed");
    expect(mocks.read.mock.calls).toEqual([]);
    expect(callback.mock.calls).toEqual([]);
  });
  it("propagates account-store and callback failures", async () => {
    mocks.read.mockRejectedValueOnce(new Error("read failed"));
    await expect(withActorAdmission("actor", async () => "not accepted")).rejects.toThrow("read failed");
    await expect(withActorAdmission("actor", async () => { throw new Error("write failed"); })).rejects.toThrow("write failed");
  });
  it.each(["account_frozen", "session_ended"] as const)("uses the stable public %s error without private reasons", (code) => {
    expect(new AccountAccessError(code)).toMatchObject({ name: "AccountAccessError", code, message: code === "account_frozen" ? "Account is frozen" : "Session has ended" });
  });
});
