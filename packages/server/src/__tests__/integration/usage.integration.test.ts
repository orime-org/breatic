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
interface StudioUsage {
  storage: { studioBytes: number; accountBytes: number; limitBytes: number | null };
  credits: { consumed: string; bars: Bar[] };
  projects: { id: string; name: string; slug: string; archived: boolean; storageBytes: number; consumed: string }[];
  unassigned: { storageBytes: number; consumed: string };
  members: MemberUse[];
}
interface ProjectUsage { storageBytes: number; credits: { consumed: string; bars: Bar[] }; members: MemberUse[] }

const DAY = 86_400_000;
const daysAgo = (n: number): Date => new Date(Date.now() - n * DAY);
/** An amount in micro-credits, so nothing here adds in floating point. */
const micro = (amount: string): bigint => {
  const [whole, part = ""] = amount.replace("-", "").split(".");
  return (BigInt(whole!) * 1_000_000n + BigInt(part.padEnd(6, "0"))) * (amount.startsWith("-") ? -1n : 1n);
};
const total = (amounts: string[]): bigint => amounts.reduce((sum, amount) => sum + micro(amount), 0n);
const localDay = (at: Date, timeZone: string): string => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(at);
const studioUsage = (team: Team, query: Record<string, string> = {}): Promise<{ status: number; data: StudioUsage }> =>
  read<StudioUsage>(app, team.admin, `/studio/${team.slug}/usage`, query);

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

    const { status, data } = await studioUsage(team);
    expect(status).toBe(200);
    expect(data.storage.studioBytes).toBe(100 + 7 + 1_000 + 30 + 5 + 40);
    const project = (id: string): unknown => { const p = data.projects.find((row) => row.id === id)!; return [p.name, p.archived, p.storageBytes, p.consumed]; };
    expect(project(a)).toEqual(["A", false, 1_107, "0.000000"]);
    expect(project(b)).toEqual(["B", true, 130, "0.000000"]);
    expect(project(idle)).toEqual(["Idle", false, 0, "0.000000"]);
    expect(data.unassigned).toEqual({ storageBytes: 45, consumed: "0.000000" });
  });

  it("counts one file standing as two videos' cover once in a Project", async () => {
    const team = await seedTeam(sql);
    const a = await seedProject(sql, team, "A");
    const cover = await seedFile(sql, team, 9, [a], { source: "cover" });
    await seedFile(sql, team, 100, [a], { cover });
    await seedFile(sql, team, 200, [a], { cover });
    const { data } = await studioUsage(team);
    expect(data.projects[0]!.storageBytes).toBe(309);
    expect(data.unassigned.storageBytes).toBe(0);
  });

  it("adds the account's other Studios and says when there is no limit", async () => {
    const team = await seedTeam(sql);
    await seedFile(sql, team, 100);
    const [personal] = await sql<{ id: string }[]>`SELECT id FROM studios WHERE created_by_user_id = ${team.admin.id} AND type = 'personal'`;
    await seedFile(sql, { ...team, id: personal!.id }, 25);
    const limited = await studioUsage(team);
    expect(limited.data.storage).toEqual({ studioBytes: 100, accountBytes: 125, limitBytes: expect.any(Number) });
    await sql`UPDATE users SET membership_tier = 'enterprise' WHERE id = ${team.admin.id}`;
    expect((await studioUsage(team)).data.storage.limitBytes).toBeNull();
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
    const { data } = await studioUsage(team);
    expect(data.credits.consumed).toBe("5.500000");
    expect(data.projects.map((p) => p.consumed)).toEqual(["5.000000"]);
    expect(data.unassigned.consumed).toBe("0.500000");
    expect(data.members).toEqual([
      { userId: team.admin.id, name: "Admin", avatarUrl: null, former: false, consumed: "5.000000" },
      { userId: left.id, name: "Left", avatarUrl: "https://cdn.example/left.png", former: true, consumed: "0.500000" },
    ]);
  });

  it("draws 30 days, thirteen spans of up to 7 days, or months, ending today", async () => {
    const team = await seedTeam(sql);
    await seedLedger(sql, team, [{ type: "spend", amount: "-1.000000", at: daysAgo(200) }, { type: "spend", amount: "-2.000000", at: daysAgo(0) }]);
    const today = localDay(new Date(), "UTC");
    const month = (await studioUsage(team, { range: "30d", time_zone: "UTC" })).data;
    expect(month.credits.bars).toHaveLength(30);
    expect(month.credits.bars.at(-1)).toEqual({ start: today, end: today, consumed: "2.000000" });
    expect(month.credits.bars[0]).toEqual({ start: localDay(daysAgo(29), "UTC"), end: localDay(daysAgo(29), "UTC"), consumed: "0.000000" });
    const quarter = (await studioUsage(team, { range: "90d", time_zone: "UTC" })).data;
    expect(quarter.credits.bars).toHaveLength(13);
    expect(quarter.credits.bars[0]).toEqual({ start: localDay(daysAgo(89), "UTC"), end: localDay(daysAgo(84), "UTC"), consumed: "0.000000" });
    expect(quarter.credits.bars.at(-1)).toEqual({ start: localDay(daysAgo(6), "UTC"), end: today, consumed: "2.000000" });
    const all = (await studioUsage(team, { range: "all", time_zone: "UTC" })).data;
    expect(all.credits.consumed).toBe("3.000000");
    expect(all.credits.bars[0]).toMatchObject({ start: `${localDay(daysAgo(200), "UTC").slice(0, 7)}-01`, consumed: "1.000000" });
    expect(all.credits.bars.at(-1)).toMatchObject({ start: `${today.slice(0, 7)}-01`, end: today, consumed: "2.000000" });
  });

  it("answers with nothing used for a Studio that ran nothing", async () => {
    const team = await seedTeam(sql);
    const { data } = await studioUsage(team, { range: "all" });
    expect(data.credits).toEqual({ consumed: "0.000000", bars: [] });
    expect(data.projects).toEqual([]);
    expect(data.members).toEqual([]);
  });

  it("reads a zone it does not know, or an offset, as UTC, and takes every zone the runtime knows", async () => {
    const team = await seedTeam(sql);
    await seedLedger(sql, team, [{ type: "spend", amount: "-1.000000", at: daysAgo(3) }]);
    const utc = (await studioUsage(team, { time_zone: "UTC" })).data.credits;
    for (const zone of ["Nowhere/Land", "+08:00", "-05:00", "'; --", ""]) {
      expect((await studioUsage(team, { time_zone: zone })).data.credits, zone).toEqual(utc);
    }
    const known = await sql<{ name: string }[]>`SELECT name FROM pg_timezone_names`;
    const names = new Set(known.map((row) => row.name));
    expect(Intl.supportedValuesOf("timeZone").filter((zone) => !names.has(zone))).toEqual([]);
  });

  it("refuses a range it does not offer", async () => {
    const team = await seedTeam(sql);
    expect((await studioUsage(team, { range: "7d" })).status).toBe(422);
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

      const { data } = await studioUsage(team, { range, time_zone: zone });
      const first = data.credits.bars[0]?.start;
      const used = rows.filter((row) => row.type !== "debt_repayment" && first !== undefined && localDay(row.at, zone) >= first);
      const expected = -total(used.map((row) => row.amount));
      if (range !== "all") expect(data.credits.bars).toHaveLength(range === "30d" ? 30 : 13);
      expect(micro(data.credits.consumed)).toBe(expected);
      expect(total(data.credits.bars.map((bar) => bar.consumed))).toBe(expected);
      expect(total([...data.projects.map((p) => p.consumed), data.unassigned.consumed])).toBe(expected);
      expect(total(data.members.map((m) => m.consumed))).toBe(expected);
      for (const bar of data.credits.bars) {
        expect(micro(bar.consumed), bar.start).toBe(-total(used.filter((row) => localDay(row.at, zone) >= bar.start && localDay(row.at, zone) <= bar.end).map((row) => row.amount)));
      }

      let ledger = 0n;
      for (let cursor: string | null = ""; cursor !== null;) {
        const page: { data: { ledger: { items: { consumed: string; createdAt: string }[]; nextCursor: string | null } } } = await read(app, team.admin, `/studio/${team.slug}/credits`, { limit: "7", ...(cursor && { cursor }) });
        ledger -= total(page.data.ledger.items.filter((row) => first !== undefined && localDay(new Date(row.createdAt), zone) >= first).map((row) => row.consumed));
        cursor = page.data.ledger.nextCursor;
      }
      expect(ledger).toBe(expected);

      const own = (await read<ProjectUsage>(app, team.admin, `/projects/${projects[0]!}/usage`, { range, time_zone: zone })).data;
      expect(own.credits.consumed).toBe(data.projects.find((p) => p.id === projects[0])!.consumed);
      expect(total(own.members.map((m) => m.consumed))).toBe(micro(own.credits.consumed));
    }), { numRuns: 25 });
  }, 120_000);
});

describe("who may read it (U7, U8)", () => {
  it("answers the Studio's admin, and refuses everyone else", async () => {
    const team = await seedTeam(sql);
    const member = await seedPerson(sql, "Member");
    await joinStudio(sql, team.id, member.id);
    expect((await studioUsage(team)).status).toBe(200);
    expect((await read(app, member, `/studio/${team.slug}/usage`)).status).toBe(403);
    expect((await read(app, await seedPerson(sql, "Out"), `/studio/${team.slug}/usage`)).status).toBe(403);
    expect((await app.request(`/api/v1/studio/${team.slug}/usage`)).status).toBe(401);
    expect((await app.request(`/api/v1/projects/${randomUUID()}/usage`)).status).toBe(401);
  });

  it("answers a Project's owner and the Studio's admin, live or archived, and nobody else", async () => {
    const team = await seedTeam(sql);
    const [owner, editor, studioOnly, outsider] = [await seedPerson(sql, "Owner"), await seedPerson(sql, "Editor"), await seedPerson(sql, "Studio"), await seedPerson(sql, "Out")];
    await joinStudio(sql, team.id, owner.id);
    await joinStudio(sql, team.id, studioOnly.id);
    const projectId = await seedProject(sql, team, "P", { [owner.id]: "owner", [editor.id]: "editor" });
    await seedFile(sql, team, 64, [projectId]);
    await seedLedger(sql, team, [{ type: "spend", amount: "-2.500000", at: daysAgo(2), project: projectId, actor: editor.id }]);
    const statuses = async (): Promise<number[]> => {
      const out: number[] = [];
      for (const who of [team.admin, owner, editor, studioOnly, outsider]) out.push((await read(app, who, `/projects/${projectId}/usage`)).status);
      return out;
    };
    expect(await statuses()).toEqual([200, 200, 403, 403, 404]);
    const flag = async (who: typeof owner): Promise<boolean> => (await read<{ canViewUsage: boolean }>(app, who, `/projects/${projectId}`)).data.canViewUsage;
    expect([await flag(owner), await flag(editor)]).toEqual([true, false]);
    await archive(sql, team, projectId);
    expect(await statuses()).toEqual([200, 200, 403, 403, 404]);
    expect([await flag(owner), await flag(editor)]).toEqual([true, false]);
    const archived = await read<{ items: { canViewUsage: boolean }[] }>(app, team.admin, `/studio/${team.slug}/projects`, { archived: "true" });
    expect(archived.data.items.map((p) => p.canViewUsage)).toEqual([true]);
    const { data } = await read<ProjectUsage>(app, owner, `/projects/${projectId}/usage`);
    expect(data.storageBytes).toBe(64);
    expect(data.credits.consumed).toBe("2.500000");
    expect(data.members).toEqual([{ userId: editor.id, name: "Editor", avatarUrl: null, former: false, consumed: "2.500000" }]);
    expect((await read(app, owner, "/projects/not-a-uuid/usage")).status).toBe(404);
  });
});

describe("a deployment that charges nothing (U9, C8)", () => {
  it("still reports what was used, and says credits are not charged", async () => {
    initCore({ ...process.env, CHARGING_ENABLED: "false" });
    try {
      const team = await seedTeam(sql);
      await seedLedger(sql, team, [{ type: "spend", amount: "-4.000000", at: daysAgo(1) }]);
      expect((await studioUsage(team)).data.credits.consumed).toBe("4.000000");
      const credits = await read<{ charging: boolean; consumedLast30Days: string }>(app, team.admin, `/studio/${team.slug}/credits`);
      expect(credits.data).toMatchObject({ charging: false, consumedLast30Days: "4.000000" });
    } finally {
      initCore({ ...process.env, CHARGING_ENABLED: "true" });
    }
  });
});
