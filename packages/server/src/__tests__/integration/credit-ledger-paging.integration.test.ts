// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The Studio ledger's pages, filters and names (inner#1047, inner#1680), over HTTP and against the real database. */

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import type { Hono } from "hono";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { db, initCore, loadLocales } from "@breatic/core";
import { creditLotRepo } from "@breatic/domain";
import type { LedgerFiltersView } from "@breatic/shared";
import { archive, joinStudio, read, seedLedger, seedPerson, seedProject, seedTeam, type LedgerSeed, type Person, type Team } from "./usage-fixtures.js";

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

interface Row {
  id: string; actorUserId: string | null; actorAvatarUrl: string | null; projectId: string | null;
  activity: string | null; modelName: string | null; charged: string; consumed: string; owed: string; createdAt: string;
}
interface Page { items: Row[]; nextCursor: string | null }

/**
 * Read a ledger to its end, page by page.
 * @param path - The ledger's path.
 * @param who - Who reads it.
 * @param query - Filters.
 * @param limit - The page size.
 * @returns Every row, in the order it was sent.
 */
async function readAll(path: string, who: Person, query: Record<string, string>, limit: number): Promise<Row[]> {
  const out: Row[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 500; pages++) {
    const { status, data }: { status: number; data: Page & { ledger?: Page } } = await read(app, who, path, { ...query, limit: String(limit), ...(cursor !== null && { cursor }) });
    expect(status).toBe(200);
    const page: Page = data.ledger ?? data;
    out.push(...page.items);
    cursor = page.nextCursor;
    if (cursor === null) return out;
  }
  throw new Error("the ledger never ended");
}

const studioLedger = (team: Team, query: Record<string, string> = {}, limit = 100): Promise<Row[]> => readAll(`/studio/${team.slug}/credits/ledger`, team.admin, query, limit);

describe("paging (C4, inner#1047)", () => {
  it("reads every line once and in order whatever the references, the instants and the page size", async () => {
    // Few instants, so lines that share one meet every page boundary; references as the services write them.
    const reference = fc.oneof(
      fc.constantFrom("turn:", "texttool:", "consolidation:", "").map((prefix) => (): string => `${prefix}${randomUUID()}`),
      fc.constant((): string => `turn:${randomUUID()}:lookup:${randomUUID()}`),
      fc.constant(() => null),
    );
    const line = fc.record({ reference, instant: fc.integer({ min: 0, max: 5 }), parts: fc.integer({ min: 1, max: 3 }) });
    await fc.assert(fc.asyncProperty(fc.array(line, { maxLength: 30 }), fc.integer({ min: 1, max: 9 }), async (lines, limit) => {
      const team = await seedTeam(sql);
      let expected = 0;
      const rows: LedgerSeed[] = lines.flatMap((l) => {
        const ref = l.reference();
        expected += ref === null ? l.parts : 1;
        return Array.from({ length: l.parts }, () => ({ type: "spend" as const, amount: "-1.000000", at: `2026-12-01 10:00:0${l.instant}.123456+00`, reference: ref }));
      });
      await seedLedger(sql, team, rows);
      for (const path of [`/studio/${team.slug}/credits/ledger`, `/studio/${team.slug}/credits`, "/credits/ledger"]) {
        const paged = await readAll(path, team.admin, {}, limit);
        expect(paged).toHaveLength(expected);
        expect(new Set(paged.map((row) => row.id)).size).toBe(expected);
        expect(paged).toEqual(await readAll(path, team.admin, {}, 100));
        const times = paged.map((row) => row.createdAt);
        expect(times).toEqual([...times].sort().reverse());
      }
      const consumed = (await studioLedger(team)).reduce((sum, row) => sum + Number(row.consumed), 0);
      expect(consumed + rows.length).toBe(0);
    }), { numRuns: 30 });
  }, 120_000);

  it("goes on from the cursor a page opened before this release holds", async () => {
    const team = await seedTeam(sql);
    await seedLedger(sql, team, [
      { type: "spend", amount: "-1.000000", at: "2026-12-03 10:00:00+00" },
      { type: "spend", amount: "-2.000000", at: "2026-12-02 10:00:00+00" },
    ]);
    const cursor = Buffer.from(JSON.stringify({ c: "2026-12-03 10:00:00+00", i: randomUUID() })).toString("base64url");
    const { data } = await read<{ ledger: Page }>(app, team.admin, `/studio/${team.slug}/credits`, { cursor });
    expect(data.ledger.items.map((row) => row.consumed)).toContain("-2.000000");
  });

  it("reads as few rows for a late page as for the first, in a ledger of 100,000", async () => {
    const team = await seedTeam(sql);
    const other = await seedPerson(sql, "Other");
    const project = await seedProject(sql, team, "Big");
    await sql`
      INSERT INTO credit_ledger (studio_id, payer_user_id, actor_user_id, project_id, entry_type, amount, reference_id, created_at)
      SELECT ${team.id}, ${team.admin.id}, CASE WHEN n % 10 = 0 THEN ${other.id}::uuid ELSE ${team.admin.id}::uuid END,
        CASE WHEN n % 10 = 0 THEN ${project}::uuid END, 'spend', -1, 'turn:' || gen_random_uuid(), now() - n * interval '1 minute'
      FROM generate_series(1, 100000) n`;
    await sql`ANALYZE credit_ledger`;
    const rowsRead = async (filter: { projectId?: string; actorUserId?: string }, minutes: number | null): Promise<number> =>
      db.transaction(async (tx) => {
        const cursor = minutes === null ? null : { createdAt: new Date(Date.now() - minutes * 60_000).toISOString().replace("T", " ").replace("Z", "+00"), id: "turn:x" };
        // The view also counts what earlier transactions on this connection read and have not reported yet, so only the
        // difference is this page's.
        const counted = async (): Promise<number> => {
          const [stat] = await tx.execute<{ read: string }>("SELECT (seq_tup_read + idx_tup_fetch)::text AS read FROM pg_stat_xact_user_tables WHERE relname = 'credit_ledger'");
          return Number(stat!.read);
        };
        const before = await counted();
        const page = await creditLotRepo.listLedgerByStudio(team.id, 51, cursor, { filter, tx });
        expect(page).toHaveLength(51);
        return (await counted()) - before;
      });
    for (const filter of [{}, { projectId: project }, { actorUserId: other.id }, { projectId: project, actorUserId: other.id }]) {
      const first = await rowsRead(filter, null);
      const late = await rowsRead(filter, 90_000);
      expect(first, JSON.stringify(filter)).toBeGreaterThan(0);
      expect(Math.max(first, late), JSON.stringify(filter)).toBeLessThan(1_000);
    }
  }, 120_000);
});

describe("filters (C5)", () => {
  it("narrows by Project, by person and by both, and pages within the narrowing", async () => {
    const team = await seedTeam(sql);
    const people = [team.admin, await seedPerson(sql, "Other")];
    const projects = [await seedProject(sql, team, "P"), await seedProject(sql, team, "Q")];
    const rows: LedgerSeed[] = Array.from({ length: 40 }, (_, n) => ({
      type: "spend", amount: "-1.000000", at: `2026-12-01 10:00:${String(n % 7).padStart(2, "0")}+00`, actor: people[n % 2]!.id, project: n % 5 === 0 ? null : projects[n % 3 === 0 ? 0 : 1]!,
    }));
    await seedLedger(sql, team, [...rows, { type: "debt_repayment", amount: "-1.000000", at: "2026-12-02 10:00:00+00", reference: null }]);
    const count = (project: string | null, actor: string | null): number => rows.filter((r) => (project === null || r.project === project) && (actor === null || r.actor === actor)).length;
    for (const project of [null, ...projects]) {
      for (const person of [null, ...people]) {
        const query = { ...(project !== null && { project_id: project }), ...(person !== null && { actor_id: person.id }) };
        const paged = await studioLedger(team, query, 3);
        const repayment = project === null && (person === null || person.id === team.admin.id) ? 1 : 0;
        expect(paged, JSON.stringify(query)).toHaveLength(count(project, person?.id ?? null) + repayment);
        expect(new Set(paged.map((row) => row.id)).size).toBe(paged.length);
        for (const row of paged) {
          if (project !== null) expect(row.projectId).toBe(project);
          if (person !== null) expect(row.actorUserId).toBe(person.id);
        }
      }
    }
    expect((await read(app, team.admin, `/studio/${team.slug}/credits/ledger`, { project_id: "nope" })).status).toBe(422);
  });

  it("answers the Studio's admin alone", async () => {
    const team = await seedTeam(sql);
    const member = await seedPerson(sql, "Member");
    await joinStudio(sql, team.id, member.id);
    expect((await read(app, team.admin, `/studio/${team.slug}/credits/ledger`)).status).toBe(200);
    expect((await read(app, member, `/studio/${team.slug}/credits/ledger`)).status).toBe(403);
    expect((await app.request(`/api/v1/studio/${team.slug}/credits/ledger`)).status).toBe(401);
  });

  it("offers every Project, archived ones too, and everyone in the ledger, those who left too", async () => {
    const team = await seedTeam(sql);
    const left = await seedPerson(sql, "Left");
    const [live, old] = [await seedProject(sql, team, "Live"), await seedProject(sql, team, "Old")];
    await archive(sql, team, old);
    await seedLedger(sql, team, [{ type: "spend", amount: "-1.000000", at: new Date(), actor: left.id }]);
    const { status, data } = await read<LedgerFiltersView>(app, team.admin, `/studio/${team.slug}/credits/filters`);
    expect(status).toBe(200);
    expect({ ...data, projects: data.projects.toSorted((a, b) => a.name.localeCompare(b.name)) }).toEqual({
      projects: [{ id: live, name: "Live" }, { id: old, name: "Old" }],
      members: [{ userId: left.id, name: "Left" }],
    });
    expect((await read(app, left, `/studio/${team.slug}/credits/filters`)).status).toBe(403);
  });

  it("leaves another Studio's lines out when asked for its Project", async () => {
    const [team, other] = [await seedTeam(sql), await seedTeam(sql)];
    const project = await seedProject(sql, other, "Theirs");
    await seedLedger(sql, other, [{ type: "spend", amount: "-1.000000", at: new Date(), project }]);
    expect(await studioLedger(team, { project_id: project })).toEqual([]);
  });
});

describe("what each line says (C3)", () => {
  it("names the work, the model and the person, and never sends a model id as a name", async () => {
    const team = await seedTeam(sql);
    const person = await seedPerson(sql, "Ann", "https://cdn.example/ann.png");
    const project = await seedProject(sql, team, "P");
    const task = async (type: string, source: string): Promise<string> => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO tasks (user_id, project_id, space_id, task_type, mode, source) VALUES (${person.id}, ${project}, ${randomUUID()}, ${type}, 'append', ${source}) RETURNING id`;
      return row!.id;
    };
    const cases: [string, string, string | null, string, string | null][] = [
      ["Agent chat", `turn:${randomUUID()}`, "deepseek/deepseek-v4.1-flash-1017", "agent_chat", "DeepSeek V4.1 Flash"],
      ["Task: image", await task("image", "task"), null, "image_generation", null],
      ["Task: image", await task("image", "mini_tool"), null, "image_tool", null],
      ["Task: video", await task("video", "mini_tool"), null, "video_tool", null],
      ["Task: audio", await task("audio", "mini_tool"), null, "audio_tool", null],
      ["Video mini-tool", await task("video", "mini_tool"), "sync-lipsync-2", "video_tool", "Sync Lipsync 2"],
      ["Task: video", await task("video", "task"), "nobody/knows-this", "video_generation", null],
      ["Memory consolidation", `consolidation:${randomUUID()}`, "deepseek/deepseek-v4-pro", "memory", "DeepSeek V4 Pro"],
    ];
    await seedLedger(sql, team, cases.map(([description, reference, model], n) => ({
      type: "spend", amount: "-1.000000", at: new Date(Date.now() - n * 1_000), description, reference, model, actor: person.id, project,
    })));
    const rows = await studioLedger(team);
    expect(rows.map((row) => [row.activity, row.modelName])).toEqual(cases.map(([, , , activity, name]) => [activity, name]));
    expect(rows.every((row) => row.actorAvatarUrl === "https://cdn.example/ann.png")).toBe(true);
    const own = await readAll("/credits/ledger", team.admin, {}, 100);
    expect(own.map((row) => row.modelName)).toEqual(cases.map(([, , , , name]) => name));
  });
});
