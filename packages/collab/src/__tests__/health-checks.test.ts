// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * collab `/healthz` check-wiring tests.
 *
 * Guards the dependency probe list against two regression classes:
 *
 *   1. A critical dependency silently dropped from the probe set — the
 *      bug this PR fixes: collab persists every Yjs document to
 *      Postgres yet the original healthz only probed Redis + the WS
 *      listen socket, so a dead Postgres reported "ok".
 *   2. A probe wired to the wrong source — the PR #155/#156 failure
 *      where `hocuspocus_listening` read the wrong field and always
 *      returned false, 503-ing healthz forever.
 *
 * Probes are passed in as thunks, so these run with zero real
 * Postgres / Redis / Hocuspocus.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { opensInTime, buildCollabHealthChecks, type CollabHealthProbes } from "@collab/infra/health-checks.js";

function makeProbes(overrides: Partial<CollabHealthProbes> = {}): CollabHealthProbes {
  return {
    pingRedisGeneral: vi.fn(async () => true),
    pingRedisStream: vi.fn(async () => true),
    pingRedisCollab: vi.fn(async () => true),
    pingPostgres: vi.fn(async () => true),
    pingYjsPostgres: vi.fn(async () => true),
    isHocuspocusListening: vi.fn(() => true),
    probeWsProcessing: vi.fn(async () => true),
    probeMemberListen: vi.fn(async () => true),
    ...overrides,
  };
}

describe("buildCollabHealthChecks", () => {
  it("probes Postgres — collab persists Yjs docs to PG, so healthz MUST cover it", () => {
    const checks = buildCollabHealthChecks(makeProbes());
    expect(checks.map((c) => c.name)).toContain("postgres");
  });

  it("probes redis_general — DB0 holds sessions + drives auth, so a drifted DB0 connection MUST flip healthz red", () => {
    const checks = buildCollabHealthChecks(makeProbes());
    expect(checks.map((c) => c.name)).toContain("redis_general");
  });

  it("probes exactly the eight critical dependencies (three Redis DBs + both PG + the member-change listen + ws socket + end-to-end processing)", () => {
    const checks = buildCollabHealthChecks(makeProbes());
    expect(checks.map((c) => c.name).sort()).toEqual([
      "hocuspocus_listening",
      "postgres",
      "postgres_member_listen",
      "postgres_yjs",
      "redis_collab",
      "redis_general",
      "redis_stream",
      "ws_processing",
    ]);
  });

  it("probes redis_collab — collab cross-instance coordination Redis (DB3) MUST be probed or drifted sync stays silently green", () => {
    const checks = buildCollabHealthChecks(makeProbes());
    expect(checks.map((c) => c.name)).toContain("redis_collab");
  });

  it("the redis_collab check is wired to the pingRedisCollab probe (DB3 pub/sub + Space count lock)", async () => {
    const probes = makeProbes({ pingRedisCollab: vi.fn(async () => false) });
    const r = buildCollabHealthChecks(probes).find((c) => c.name === "redis_collab")!;
    expect(await r.check()).toBe(false);
    expect(probes.pingRedisCollab).toHaveBeenCalledOnce();
  });

  it("the postgres_member_listen check reports whether membership changes are still heard (inner#911)", async () => {
    const probes = makeProbes({ probeMemberListen: vi.fn(async () => false) });
    const check = buildCollabHealthChecks(probes).find((c) => c.name === "postgres_member_listen");
    expect(await check?.check()).toBe(false);
    expect(probes.probeMemberListen).toHaveBeenCalledOnce();
  });

  it("probes ws_processing — alive-but-not-serving (throttle ban / doc wedge) MUST flip healthz red", async () => {
    const probes = makeProbes({ probeWsProcessing: vi.fn(async () => false) });
    const p = buildCollabHealthChecks(probes).find((c) => c.name === "ws_processing")!;
    expect(await p.check()).toBe(false);
    expect(probes.probeWsProcessing).toHaveBeenCalledOnce();
  });

  it("the redis_general check is wired to the pingRedisGeneral probe (DB0 session/auth store)", async () => {
    const probes = makeProbes({ pingRedisGeneral: vi.fn(async () => false) });
    const r = buildCollabHealthChecks(probes).find((c) => c.name === "redis_general")!;
    expect(await r.check()).toBe(false);
    expect(probes.pingRedisGeneral).toHaveBeenCalledOnce();
  });

  it("the postgres_yjs check is wired to the pingYjsPostgres probe (separate yjs DB)", async () => {
    const probes = makeProbes({ pingYjsPostgres: vi.fn(async () => false) });
    const yjs = buildCollabHealthChecks(probes).find((c) => c.name === "postgres_yjs")!;
    expect(await yjs.check()).toBe(false);
    expect(probes.pingYjsPostgres).toHaveBeenCalledOnce();
  });

  it("the postgres check is wired to the pingPostgres probe (reports its result)", async () => {
    const probes = makeProbes({ pingPostgres: vi.fn(async () => false) });
    const pg = buildCollabHealthChecks(probes).find((c) => c.name === "postgres")!;
    expect(await pg.check()).toBe(false);
    expect(probes.pingPostgres).toHaveBeenCalledOnce();
  });

  it("the hocuspocus check reflects the live listen socket (PR #155/#156 mis-wire guard)", async () => {
    const probes = makeProbes({ isHocuspocusListening: vi.fn(() => false) });
    const ws = buildCollabHealthChecks(probes).find((c) => c.name === "hocuspocus_listening")!;
    expect(await ws.check()).toBe(false);
  });
});

describe("opensInTime (inner#1858)", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("answers true and closes what it opened, a failed close included", async () => {
    const disconnect = vi.fn(async () => { throw new Error("store failed"); });

    await expect(opensInTime(async () => ({ disconnect }), 2000)).resolves.toBe(true);

    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("answers false when opening fails", async () => {
    await expect(opensInTime(async () => { throw new Error("refused"); }, 2000)).resolves.toBe(false);
  });

  it("answers false past the limit, and still closes a connection that opens later", async () => {
    vi.useFakeTimers();
    const disconnect = vi.fn(async () => undefined);
    let open: (connection: { disconnect: () => Promise<unknown> }) => void = () => undefined;
    const answer = opensInTime(() => new Promise((resolve) => { open = resolve; }), 2000);

    await vi.advanceTimersByTimeAsync(2000);
    await expect(answer).resolves.toBe(false);
    expect(disconnect).not.toHaveBeenCalled();

    open({ disconnect });
    await vi.advanceTimersByTimeAsync(0);
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
