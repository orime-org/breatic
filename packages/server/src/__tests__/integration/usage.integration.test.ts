// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Studio and a Project used (inner#1045): storage and credits, over
 * HTTP and against the real database. The ledger is written directly, so the
 * totals are compared with sums this file works out on its own.
 */

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import type { Hono } from "hono";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { initCore, loadLocales } from "@breatic/core";
import { archive, joinStudio, read, seedFile, seedLedger, seedPerson, seedProject, seedTeam, type LedgerSeed, type Team } from "./usage-fixtures.js";

vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  initCore({ ...process.env, CHARGING_ENABLED: "true" });
  loadLocales();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

interface Bar { start: string; end: string; consumed: string }
interface MemberUse { userId: string | null; name: string | null; avatarUrl: string | null; former: boolean; consumed: string }
interface StudioStorage { studioBytes: number; accountBytes: number; limitBytes: number | null; projects: { id: string; bytes: number }[]; unassignedBytes: number }
interface ProjectCredits { consumed: string; bars: Bar[]; members: MemberUse[] }
interface StudioCreditUse extends ProjectCredits { projects: { id: string; name: string; slug: string; archived: boolean; consumed: string }[]; unassigned: string }

const DAY = 86_400_000;
const daysAgo = (n: number): Date => new Date(Date.now() - n * DAY);
/** An amount in micro-credits, so nothing here adds in floating point. */
const micro = (amount: string): bigint => {
  const [whole, part = ""] = amount.replace("-", "").split(".");
  return (BigInt(whole!) * 1_000_000n + BigInt(part.padEnd(6, "0"))) * (amount.startsWith("-") ? -1n : 1n);
};
const total = (amounts: string[]): bigint => amounts.reduce((sum, amount) => sum + micro(amount), 0n);
const localDay = (at: Date, timeZone: string): string => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(at);
/** The local day of each moment as PostgreSQL has it: a zone's rules in Node's own table can be older or newer. */
const localDays = async (moments: Date[], timeZone: string): Promise<(at: Date) => string> => {
  const days = new Map(await Promise.all(moments.map(async (at) => {
    const [row] = await sql<{ day: string }[]>`SELECT (${at}::timestamptz AT TIME ZONE ${timeZone})::date::text AS day`;
    return [at.getTime(), row!.day] as const;
  })));
  return (at) => days.get(at.getTime())!;
};
const studioStorage = async (team: Team): Promise<StudioStorage> => {
  const { status, data } = await read<StudioStorage>(app, team.admin, `/studio/${team.slug}/usage/storage`);
  expect(status).toBe(200);
  return data;
};
const studioCredits = (team: Team, query: Record<string, string> = {}): Promise<{ status: number; data: StudioCreditUse }> =>
  read<StudioCreditUse>(app, team.admin, `/studio/${team.slug}/usage/credits`, query);

describe("storage (U1, U3, U4)", () => {
  it("counts a file once for the Studio and once in every Project that uses it, covers with their video", async () => {
    const team = await seedTeam(sql);
    const a = await seedProject(sql, team, "A");
    const b = await seedProject(sql, team, "B");
    const idle = await seedProject(sql, team, "Idle");
    await seedFile(sql, team, 100, [a, b]);
    const cover = await seedFile(sql, team, 7, [], { source: "cover" });
    await seedFile(sql, team, 1_000, [a], { cover });
    await seedFile(sql, team, 30, [b], { source: "project_cover" });
    await seedFile(sql, team, 5, [], { source: "studio_avatar" });
    const gone = await seedFile(sql, team, 9_000, [a]);
    await sql`UPDATE studio_assets SET deleted_at = now() WHERE id = ${gone}`;
    const removed = await seedFile(sql, team, 40, [a]);
    await sql`UPDATE project_asset_refs SET deleted_at = now() WHERE asset_id = ${removed}`;
    await archive(sql, team, b);

    const storage = await studioStorage(team);
    expect(storage.studioBytes).toBe(100 + 7 + 1_000 + 30 + 5 + 40);
    expect(Object.fromEntries(storage.projects.map((p) => [p.id, p.bytes]))).toEqual({ [a]: 1_107, [b]: 130 });
    expect(storage.unassignedBytes).toBe(45);
    const { data } = await studioCredits(team);
    const project = (id: string): unknown => { const p = data.projects.find((row) => row.id === id)!; return [p.name, p.archived, p.consumed]; };
    expect(project(a)).toEqual(["A", false, "0.000000"]);
    expect(project(b)).toEqual(["B", true, "0.000000"]);
    expect(project(idle)).toEqual(["Idle", false, "0.000000"]);
    expect(data.unassigned).toBe("0.000000");
  });

  it("counts one file standing as two videos' cover once in a Project", async () => {
    const team = await seedTeam(sql);
    const a = await seedProject(sql, team, "A");
    const cover = await seedFile(sql, team, 9, [a], { source: "cover" });
    await seedFile(sql, team, 100, [a], { cover });
    await seedFile(sql, team, 200, [a], { cover });
    const storage = await studioStorage(team);
    expect(storage.projects).toEqual([{ id: a, bytes: 309 }]);
    expect(storage.unassignedBytes).toBe(0);
  });

  it("adds the account's other Studios and says when there is no limit", async () => {
    const team = await seedTeam(sql);
    await seedFile(sql, team, 100);
    const [personal] = await sql<{ id: string }[]>`SELECT id FROM studios WHERE created_by_user_id = ${team.admin.id} AND type = 'personal'`;
    await seedFile(sql, { ...team, id: personal!.id }, 25);
    expect(await studioStorage(team)).toEqual({ studioBytes: 100, accountBytes: 125, limitBytes: expect.any(Number), projects: [], unassignedBytes: 100 });
    await sql`UPDATE users SET membership_tier = 'enterprise' WHERE id = ${team.admin.id}`;
    expect((await studioStorage(team)).limitBytes).toBeNull();
  });
});

describe("credits (U2 to U6)", () => {
  it("takes what a run used whichever way it was paid, and nothing that only paid a debt", async () => {
    const team = await seedTeam(sql);
    const a = await seedProject(sql, team, "A");
    const left = await seedPerson(sql, "Left", "https://cdn.example/left.png");
    const at = daysAgo(1);
    await seedLedger(sql, team, [
      { type: "spend", amount: "-3.250000", at, project: a, reference: "turn:one" },
      { type: "debt_incurred", amount: "-1.750000", at, project: a, reference: "turn:one" },
      { type: "spend", amount: "-0.500000", at, actor: left.id },
      { type: "debt_repayment", amount: "-1.750000", at, reference: null },
      { type: "rounding_adjustment", amount: "-0.010000", at, reference: null, actor: null },
    ]);
    const { data } = await studioCredits(team);
    expect(data.consumed).toBe("5.500000");
    expect(data.projects.map((p) => p.consumed)).toEqual(["5.000000"]);
    expect(data.unassigned).toBe("0.500000");
    expect(data.members).toEqual([
      { userId: team.admin.id, name: "Admin", avatarUrl: null, former: false, consumed: "5.000000" },
      { userId: left.id, name: "Left", avatarUrl: "https://cdn.example/left.png", former: true, consumed: "0.500000" },
    ]);
  });

  it("draws 30 days, thirteen spans of up to 7 days, or months, ending today", async () => {
    const team = await seedTeam(sql);
    await seedLedger(sql, team, [{ type: "spend", amount: "-1.000000", at: daysAgo(200) }, { type: "spend", amount: "-2.000000", at: daysAgo(0) }]);
    const today = localDay(new Date(), "UTC");
    const month = (await studioCredits(team, { range: "30d", time_zone: "UTC" })).data;
    expect(month.bars).toHaveLength(30);
    expect(month.bars.at(-1)).toEqual({ start: today, end: today, consumed: "2.000000" });
    expect(month.bars[0]).toEqual({ start: localDay(daysAgo(29), "UTC"), end: localDay(daysAgo(29), "UTC"), consumed: "0.000000" });
    const quarter = (await studioCredits(team, { range: "90d", time_zone: "UTC" })).data;
    expect(quarter.bars).toHaveLength(13);
    expect(quarter.bars[0]).toEqual({ start: localDay(daysAgo(89), "UTC"), end: localDay(daysAgo(84), "UTC"), consumed: "0.000000" });
    expect(quarter.bars.at(-1)).toEqual({ start: localDay(daysAgo(6), "UTC"), end: today, consumed: "2.000000" });
    const all = (await studioCredits(team, { range: "all", time_zone: "UTC" })).data;
    expect(all.consumed).toBe("3.000000");
    expect(all.bars[0]).toMatchObject({ start: `${localDay(daysAgo(200), "UTC").slice(0, 7)}-01`, consumed: "1.000000" });
    expect(all.bars.at(-1)).toMatchObject({ start: `${today.slice(0, 7)}-01`, end: today, consumed: "2.000000" });
  });

  it("answers with nothing used for a Studio that ran nothing", async () => {
    const team = await seedTeam(sql);
    const { data } = await studioCredits(team, { range: "all" });
    expect(data).toEqual({ consumed: "0.000000", bars: [], projects: [], unassigned: "0.000000", members: [] });
  });

  it("reads a zone it does not know, or an offset, as UTC, and takes every zone the runtime knows", async () => {
    const team = await seedTeam(sql);
    await seedLedger(sql, team, [{ type: "spend", amount: "-1.000000", at: daysAgo(3) }]);
    const utc = (await studioCredits(team, { time_zone: "UTC" })).data;
    for (const zone of ["Nowhere/Land", "+08:00", "-05:00", "'; --", ""]) {
      expect((await studioCredits(team, { time_zone: zone })).data, zone).toEqual(utc);
    }
    const known = await sql<{ name: string }[]>`SELECT name FROM pg_timezone_names`;
    const names = new Set(known.map((row) => row.name));
    expect(Intl.supportedValuesOf("timeZone").filter((zone) => !names.has(zone))).toEqual([]);
  });

  it("refuses a range it does not offer", async () => {
    const team = await seedTeam(sql);
    expect((await studioCredits(team, { range: "7d" })).status).toBe(422);
  });

  it("adds up the same in the total, the bars, the Projects, the people and the ledger, whatever was charged", async () => {
    const people = [await seedPerson(sql, "P0"), await seedPerson(sql, "P1")];
    const run = fc.record({
      minutesAgo: fc.integer({ min: 0, max: 130 * 24 * 60 }),
      project: fc.constantFrom(0, 1, null),
      actor: fc.constantFrom(0, 1),
      parts: fc.array(fc.record({ type: fc.constantFrom("spend" as const, "debt_incurred" as const), micro: fc.integer({ min: 1, max: 90_000_000 }) }), { minLength: 1, maxLength: 3 }),
      kind: fc.constantFrom("run", "repayment"),
    });
    const zones = ["UTC", "Asia/Singapore", "America/New_York", "Asia/Kathmandu", "Pacific/Kiritimati", "America/Santiago", "America/Havana"];
    await fc.assert(fc.asyncProperty(fc.array(run, { maxLength: 25 }), fc.constantFrom(...zones), fc.constantFrom("30d", "90d", "all"), async (runs, zone, range) => {
      const team = await seedTeam(sql);
      const projects = [await seedProject(sql, team, "P"), await seedProject(sql, team, "Q")];
      const now = Date.now();
      const amount = (value: number): string => `-${Math.floor(value / 1_000_000)}.${String(value % 1_000_000).padStart(6, "0")}`;
      const rows = runs.flatMap((r): (LedgerSeed & { at: Date })[] => {
        const at = new Date(now - r.minutesAgo * 60_000);
        if (r.kind === "repayment") return [{ type: "debt_repayment" as const, amount: amount(r.parts[0]!.micro), at, reference: null }];
        const reference = `turn:${randomUUID()}`;
        return r.parts.map((part) => ({ type: part.type, amount: amount(part.micro), at, reference, actor: people[r.actor]!.id, project: r.project === null ? null : projects[r.project]! }));
      });
      await seedLedger(sql, team, rows);

      const { data } = await studioCredits(team, { range, time_zone: zone });
      const first = data.bars[0]?.start;
      const dayOf = await localDays(rows.map((row) => row.at), zone);
      const used = rows.filter((row) => row.type !== "debt_repayment" && first !== undefined && dayOf(row.at) >= first);
      const expected = -total(used.map((row) => row.amount));
      if (range !== "all") expect(data.bars).toHaveLength(range === "30d" ? 30 : 13);
      expect(micro(data.consumed)).toBe(expected);
      expect(total(data.bars.map((bar) => bar.consumed))).toBe(expected);
      expect(total([...data.projects.map((p) => p.consumed), data.unassigned])).toBe(expected);
      expect(total(data.members.map((m) => m.consumed))).toBe(expected);
      for (const bar of data.bars) {
        expect(micro(bar.consumed), bar.start).toBe(-total(used.filter((row) => dayOf(row.at) >= bar.start && dayOf(row.at) <= bar.end).map((row) => row.amount)));
      }

      let ledger = 0n;
      for (let cursor: string | null = ""; cursor !== null;) {
        const page: { data: { ledger: { items: { consumed: string; createdAt: string }[]; nextCursor: string | null } } } = await read(app, team.admin, `/studio/${team.slug}/credits`, { limit: "7", ...(cursor && { cursor }) });
        ledger -= total(page.data.ledger.items.filter((row) => first !== undefined && dayOf(new Date(row.createdAt)) >= first).map((row) => row.consumed));
        cursor = page.data.ledger.nextCursor;
      }
      expect(ledger).toBe(expected);

      const own = (await read<ProjectCredits>(app, team.admin, `/projects/${projects[0]!}/usage/credits`, { range, time_zone: zone })).data;
      expect(own.consumed).toBe(data.projects.find((p) => p.id === projects[0])!.consumed);
      expect(total(own.members.map((m) => m.consumed))).toBe(micro(own.consumed));
    }), { numRuns: 25 });
  }, 120_000);
});

it("counts the credits page's last 30 days on the user's own days, as the usage page does (C1)", async () => {
  const team = await seedTeam(sql);
  // One credit an hour across the window's first day. The two zones are 25 hours apart, so that day never starts at the same moment in both.
  await seedLedger(sql, team, Array.from({ length: 96 }, (_, hour) => ({ type: "spend" as const, amount: "-1.000000", at: new Date(Date.now() - (27 * 24 + hour) * 3_600_000) })));
  const figures = await Promise.all(["Pacific/Kiritimati", "Pacific/Pago_Pago"].map(async (time_zone) => {
    const page = await read<{ consumedLast30Days: string }>(app, team.admin, `/studio/${team.slug}/credits`, { time_zone });
    expect(page.data.consumedLast30Days).toBe((await studioCredits(team, { range: "30d", time_zone })).data.consumed);
    return page.data.consumedLast30Days;
  }));
  expect(figures[0]).not.toBe(figures[1]);
});

describe("who may read it (U7, U8)", () => {
  it("answers the Studio's admin, and refuses everyone else", async () => {
    const team = await seedTeam(sql);
    const member = await seedPerson(sql, "Member");
    await joinStudio(sql, team.id, member.id);
    const outsider = await seedPerson(sql, "Out");
    for (const part of ["storage", "credits"]) {
      const statuses = await Promise.all([team.admin, member, outsider].map(async (who) => (await read(app, who, `/studio/${team.slug}/usage/${part}`)).status));
      expect(statuses, part).toEqual([200, 403, 403]);
      expect((await app.request(`/api/v1/studio/${team.slug}/usage/${part}`)).status, part).toBe(401);
      expect((await app.request(`/api/v1/projects/${randomUUID()}/usage/${part}`)).status, part).toBe(401);
    }
  });

  it("answers a Project's owner and the Studio's admin, live or archived, and nobody else", async () => {
    const team = await seedTeam(sql);
    const [owner, editor, studioOnly, outsider] = [await seedPerson(sql, "Owner"), await seedPerson(sql, "Editor"), await seedPerson(sql, "Studio"), await seedPerson(sql, "Out")];
    await joinStudio(sql, team.id, owner.id);
    await joinStudio(sql, team.id, studioOnly.id);
    const projectId = await seedProject(sql, team, "P", { [owner.id]: "owner", [editor.id]: "editor" });
    await seedFile(sql, team, 64, [projectId]);
    await seedLedger(sql, team, [{ type: "spend", amount: "-2.500000", at: daysAgo(2), project: projectId, actor: editor.id }]);
    const expectStatuses = async (): Promise<void> => {
      for (const part of ["storage", "credits"]) {
        const out: number[] = [];
        for (const who of [team.admin, owner, editor, studioOnly, outsider]) out.push((await read(app, who, `/projects/${projectId}/usage/${part}`)).status);
        expect(out, part).toEqual([200, 200, 403, 403, 404]);
      }
    };
    await expectStatuses();
    const flag = async (who: typeof owner): Promise<boolean> => (await read<{ canViewUsage: boolean }>(app, who, `/projects/${projectId}`)).data.canViewUsage;
    expect([await flag(owner), await flag(editor)]).toEqual([true, false]);
    await archive(sql, team, projectId);
    await expectStatuses();
    expect([await flag(owner), await flag(editor)]).toEqual([true, false]);
    const archived = await read<{ items: { canViewUsage: boolean }[] }>(app, team.admin, `/studio/${team.slug}/projects`, { archived: "true" });
    expect(archived.data.items.map((p) => p.canViewUsage)).toEqual([true]);
    expect((await read(app, owner, `/projects/${projectId}/usage/storage`)).data).toEqual({ bytes: 64 });
    const { data } = await read<ProjectCredits>(app, owner, `/projects/${projectId}/usage/credits`);
    expect(data.consumed).toBe("2.500000");
    expect(data.members).toEqual([{ userId: editor.id, name: "Editor", avatarUrl: null, former: false, consumed: "2.500000" }]);
    for (const part of ["storage", "credits"]) expect((await read(app, owner, `/projects/not-a-uuid/usage/${part}`)).status, part).toBe(404);
  });
});

describe("a deployment that charges nothing (U9, C8)", () => {
  it("still reports what was used, and says credits are not charged", async () => {
    initCore({ ...process.env, CHARGING_ENABLED: "false" });
    try {
      const team = await seedTeam(sql);
      await seedLedger(sql, team, [{ type: "spend", amount: "-4.000000", at: daysAgo(1) }]);
      expect((await studioCredits(team)).data.consumed).toBe("4.000000");
      const credits = await read<{ charging: boolean; consumedLast30Days: string }>(app, team.admin, `/studio/${team.slug}/credits`);
      expect(credits.data).toMatchObject({ charging: false, consumedLast30Days: "4.000000" });
    } finally {
      initCore({ ...process.env, CHARGING_ENABLED: "true" });
    }
  });
});
