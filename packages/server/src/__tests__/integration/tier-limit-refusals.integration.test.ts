// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A plan's ceiling told as fields the page can act on (inner#1040, design 4.1 and 4.2). Real Postgres and Redis
 * through the real Hono app.
 *
 * Every write refused for one of the five ceilings (team studios, projects, studio members, collaborators, storage)
 * answers `reason: "tier_limit_reached"` with which ceiling, its number and what the caller can do about it, and
 * `GET /tier-limits` answers the same fields before the write is made. The paying account is the studio's admin: its
 * tier decides the number, and only it is told a storage total.
 */

import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

import crypto from "node:crypto";
import postgres from "postgres";
import type { Hono } from "hono";
import { getMembershipConfig, initCore, loadLocales } from "@breatic/core";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { request, signIn } from "./paid-account-fixtures.js";

/** A deployment that sells memberships through a billing service nobody answers on. */
const SELLING = {
  ...process.env,
  CHARGING_ENABLED: "true",
  INTERNAL_API_ENABLED: "true",
  INTERNAL_API_SECRET: "internal-secret-current-0123456789abcdef",
  COMMERCE_API_URL: "http://127.0.0.1:9",
  COMMERCE_API_SECRET: "commerce-secret-current-0123456789abcdef",
};

/** What this suite's base plan and its agreement both allow, small enough to fill. */
const CAPS = { team_studios: 1, projects_per_studio: 2, studio_members: 3, project_members: 1, storage_bytes: 1000 };

type Caps = typeof CAPS;
type Limit = "team_studios" | "projects" | "studio_members" | "project_members" | "storage";
type Remedy = "upgrade" | "ask_admin" | "contact" | "none";

const MAX: Record<Limit, number> = { team_studios: 1, projects: 2, studio_members: 3, project_members: 1, storage: 1000 };

let sql: ReturnType<typeof postgres>;
let app: Hono;
let shipped: Caps;

/**
 * The base tier's ceilings, writable.
 * @returns The config's own object.
 */
function baseTier(): Caps {
  return getMembershipConfig().tiers.base;
}

beforeAll(async () => {
  initCore(SELLING);
  loadLocales();
  const { team_studios, projects_per_studio, studio_members, project_members, storage_bytes } = baseTier();
  shipped = { team_studios, projects_per_studio, studio_members, project_members, storage_bytes };
  Object.assign(baseTier(), CAPS);
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "tier-limit-refusals-test" } });
  app = (await import("@server/app.js")).createApp();
});

afterEach(() => {
  initCore(SELLING);
});

afterAll(async () => {
  Object.assign(baseTier(), shipped);
  initCore(process.env);
  await sql?.end({ timeout: 1 });
});

/** A signed-in person. */
interface Person {
  id: string;
  email: string;
  cookie: string;
}

/** A team studio with every ceiling reached: 2 projects, 3 members, 1 collaborator, 1000 bytes. */
interface Scene {
  studioId: string;
  slug: string;
  /** Owned by `owner`, with `editor` as its one collaborator. */
  projectId: string;
  admin: Person;
  /** A maintainer of the studio, owner of the project. */
  owner: Person;
  editor: Person;
}

/**
 * A signed-in person on the base plan.
 * @returns The person.
 */
async function person(): Promise<Person> {
  const id = crypto.randomUUID();
  const email = `${id}@example.test`;
  await sql`insert into users (id, email, email_verified, membership_tier) values (${id}, ${email}, true, 'base')`;
  return { id, email, cookie: await signIn(id) };
}

/**
 * A project and its owner row.
 * @param studioId - Its studio.
 * @param ownerId - Its owner.
 * @returns Its id.
 */
async function project(studioId: string, ownerId: string): Promise<string> {
  const id = crypto.randomUUID();
  await sql`insert into projects (id, studio_id, created_by_user_id, name, slug) values (${id}, ${studioId}, ${ownerId}, 'Limits', ${id})`;
  await sql`insert into project_members (project_id, user_id, role) values (${id}, ${ownerId}, 'owner')`;
  return id;
}

/**
 * Bytes held in a studio.
 * @param studioId - Whose pool.
 * @param userId - Who produced them.
 * @param size - How many.
 */
async function bytes(studioId: string, userId: string, size: number): Promise<void> {
  const key = crypto.randomUUID();
  await sql`insert into studio_assets (studio_id, produced_by_user_id, content_hash, storage_key, file_url, mime_type, kind, source, size_bytes)
    values (${studioId}, ${userId}, ${key}, ${key}, ${`https://example.test/${key}.png`}, 'image/png', 'image', 'upload', ${size})`;
}

/**
 * A studio at every ceiling.
 * @param enterprise - Whether its admin has an agreement in force, with the same numbers.
 * @returns The scene.
 */
async function fullScene(enterprise = false): Promise<Scene> {
  const [admin, owner, editor] = [await person(), await person(), await person()];
  if (enterprise) {
    await sql`update users set membership_tier = 'enterprise' where id = ${admin.id}`;
    await sql`insert into enterprise_memberships (user_id, expires_at, entry_timezone, contract_number, team_studios, projects_per_studio, concurrent_editors, studio_members, project_members, storage_bytes, fallback_tier, revision)
      values (${admin.id}, '2070-01-01T00:00:00Z', 'UTC', 'TEST-1040', ${CAPS.team_studios}, ${CAPS.projects_per_studio}, 2, ${CAPS.studio_members}, ${CAPS.project_members}, ${CAPS.storage_bytes}, 'base', 1)`;
  }
  const studioId = crypto.randomUUID();
  const slug = `tr-${studioId}`;
  await sql`insert into studios (id, created_by_user_id, slug, type, name) values (${studioId}, ${admin.id}, ${slug}, 'team', 'Limits')`;
  await sql`insert into studio_members (studio_id, user_id, role) values (${studioId}, ${admin.id}, 'admin'), (${studioId}, ${owner.id}, 'maintainer'), (${studioId}, ${editor.id}, 'guest')`;
  const projectId = await project(studioId, owner.id);
  await project(studioId, admin.id);
  await sql`insert into project_members (project_id, user_id, role, added_by) values (${projectId}, ${editor.id}, 'editor', ${owner.id})`;
  await bytes(studioId, admin.id, CAPS.storage_bytes);
  return { studioId, slug, projectId, admin, owner, editor };
}

/**
 * Ask which ceilings are reached.
 * @param cookie - Whose session.
 * @param query - The query string.
 * @returns The status and the answer.
 */
async function ask(cookie: string, query: string): Promise<{ status: number; full: unknown }> {
  const res = await request(app, cookie, "GET", `/tier-limits?${query}`, undefined);
  const body = (await res.json()) as { data?: { full: unknown } };
  return { status: res.status, full: body.data?.full };
}

/** How each ceiling is asked about before the write, and the write that meets it. */
const WAYS: Record<Limit, { query: (s: Scene) => string; write: (s: Scene, cookie: string) => Promise<Response> }> = {
  team_studios: {
    query: () => "limit=team_studios",
    write: (_s, cookie) => request(app, cookie, "POST", "/studios", { name: "One more", slug: `tr-${crypto.randomUUID().slice(0, 12)}` }),
  },
  projects: {
    query: () => "limit=projects",
    write: (s, cookie) => request(app, cookie, "POST", "/projects", {
      studioId: s.studioId, name: "One more", slug: `tr-${crypto.randomUUID().slice(0, 12)}`, spaceType: "canvas",
    }),
  },
  studio_members: {
    query: (s) => `limit=studio_members&studioId=${s.studioId}`,
    write: async (s, cookie) => request(app, cookie, "POST", `/studio/${s.slug}/members`, { email: (await person()).email, role: "guest" }),
  },
  project_members: {
    query: (s) => `limit=project_members&projectId=${s.projectId}`,
    write: async (s, cookie) => request(app, cookie, "POST", `/projects/${s.projectId}/invitations`, { email: (await person()).email, role: "viewer" }),
  },
  storage: {
    query: (s) => `limit=storage&projectId=${s.projectId}`,
    write: (s, cookie) => request(app, cookie, "POST", "/assets/ingest-url", {
      url: "https://example.com/a.png", project_id: s.projectId, space_id: crypto.randomUUID(), upload_id: crypto.randomUUID(),
    }),
  },
};

/**
 * Hold that the read and the write say the same thing about a reached ceiling.
 * @param s - The scene.
 * @param limit - Which ceiling.
 * @param who - Who acts.
 * @param remedy - What they can do about it.
 * @param max - The number they are told.
 */
async function expectBoth(s: Scene, limit: Limit, who: Person, remedy: Remedy, max: number | null = MAX[limit]): Promise<void> {
  const facts = { limit, max, remedy };
  expect(await ask(who.cookie, WAYS[limit].query(s))).toEqual({
    status: 200,
    full: [limit === "projects" ? { ...facts, studioId: s.studioId } : facts],
  });
  const refused = await WAYS[limit].write(s, who.cookie);
  expect(refused.status).toBe(limit === "storage" ? 507 : 409);
  expect(((await refused.json()) as { error: object }).error).toMatchObject({ reason: "tier_limit_reached", ...facts });
}

const LIMITS = Object.keys(WAYS) as Limit[];

describe("what the paying admin is told", () => {
  it.each(LIMITS)("%s: may upgrade", async (limit) => {
    const s = await fullScene();
    await expectBoth(s, limit, await actingAdmin(s, limit), "upgrade");
  });

  it.each(LIMITS)("%s: is told to contact us under an agreement", async (limit) => {
    const s = await fullScene(true);
    await expectBoth(s, limit, await actingAdmin(s, limit), "contact");
  });

  it.each(LIMITS)("%s: is offered nothing where nothing is sold", async (limit) => {
    const s = await fullScene();
    initCore(process.env);
    await expectBoth(s, limit, await actingAdmin(s, limit), "none");
  });
});

/**
 * The studio's admin, put in charge of the scene's project where the write needs a place on it.
 * @param s - The scene.
 * @param limit - Which ceiling the write meets.
 * @returns The admin.
 */
async function actingAdmin(s: Scene, limit: Limit): Promise<Person> {
  if (limit === "project_members" || limit === "storage") {
    await sql`update project_members set user_id = ${s.admin.id} where project_id = ${s.projectId} and role = 'owner'`;
  }
  return s.admin;
}

describe("what anyone else is told", () => {
  it("a maintainer creating a project is sent to the admin", async () => {
    const s = await fullScene();
    await expectBoth(s, "projects", s.owner, "ask_admin");
  });

  it("a project's owner inviting to it is sent to the admin", async () => {
    const s = await fullScene();
    await expectBoth(s, "project_members", s.owner, "ask_admin");
  });

  it("an editor storing a file is sent to the admin without the admin's storage total", async () => {
    const s = await fullScene();
    await expectBoth(s, "storage", s.editor, "ask_admin", null);
  });

  it("an editor under an agreement is still sent to the admin", async () => {
    const s = await fullScene(true);
    await expectBoth(s, "storage", s.editor, "ask_admin", null);
  });

  it("is offered nothing where nothing is sold", async () => {
    const s = await fullScene();
    initCore(process.env);
    await expectBoth(s, "projects", s.owner, "none");
    await expectBoth(s, "storage", s.editor, "none", null);
  });
});

describe("the other writes that add a project or a collaborator", () => {
  it("duplicating a project in a full studio is refused with the same fields", async () => {
    const s = await fullScene();
    const res = await request(app, s.owner.cookie, "POST", `/projects/${s.projectId}/duplicate`, undefined);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: object }).error).toMatchObject({ reason: "tier_limit_reached", limit: "projects", max: 2, remedy: "ask_admin" });
  });

  it("restoring a project into a full studio is refused with the same fields and stays archived", async () => {
    const s = await fullScene();
    const archived = await project(s.studioId, s.admin.id);
    await sql`update projects set archived_at = now(), archived_by_user_id = ${s.admin.id} where id = ${archived}`;
    const res = await request(app, s.admin.cookie, "POST", `/projects/${archived}/restore`, undefined);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: object }).error).toMatchObject({ reason: "tier_limit_reached", limit: "projects", max: 2, remedy: "upgrade" });
    const [row] = await sql<{ archived: boolean }[]>`select archived_at is not null as archived from projects where id = ${archived}`;
    expect(row).toEqual({ archived: true });
  });

  it("letting a requester into a full project is refused with the same fields and leaves the request open", async () => {
    const s = await fullScene();
    const requester = await person();
    await sql`insert into studio_members (studio_id, user_id, role) values (${s.studioId}, ${requester.id}, 'guest')`;
    const token = crypto.randomUUID();
    const [open] = await sql<{ id: string }[]>`
      insert into project_join_requests (project_id, requester_user_id, status, expires_at, share_token)
      values (${s.projectId}, ${requester.id}, 'pending', now() + interval '1 day', ${token}) returning id`;
    const res = await request(app, s.owner.cookie, "POST", "/decisions/respond", { token, action: "confirm", role: "viewer" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: object }).error).toMatchObject({ reason: "tier_limit_reached", limit: "project_members", max: 1, remedy: "ask_admin" });
    const [row] = await sql<{ status: string }[]>`select status from project_join_requests where id = ${open!.id}`;
    expect(row).toEqual({ status: "pending" });
  });
});

describe("GET /tier-limits while there is room", () => {
  it.each(LIMITS)("%s: answers nothing one below the ceiling, and the ceiling's own number is the first refused", async (limit) => {
    const s = await fullScene();
    if (limit === "team_studios") await sql`update studios set deleted_at = now() where id = ${s.studioId}`;
    if (limit === "projects") await sql`update projects set archived_at = now(), archived_by_user_id = ${s.admin.id} where id = ${s.projectId}`;
    if (limit === "studio_members") await sql`update studio_members set deleted_at = now() where studio_id = ${s.studioId} and user_id = ${s.editor.id}`;
    if (limit === "project_members") await sql`update project_members set deleted_at = now() where project_id = ${s.projectId} and user_id = ${s.editor.id}`;
    if (limit === "storage") await sql`update studio_assets set size_bytes = size_bytes - 1 where studio_id = ${s.studioId}`;
    const who = limit === "project_members" ? s.owner : s.admin;
    expect(await ask(who.cookie, WAYS[limit].query(s))).toEqual({ status: 200, full: [] });
  });

  it("reads the new ceiling right after an upgrade", async () => {
    const s = await fullScene();
    expect(await ask(s.admin.cookie, WAYS.projects.query(s))).toMatchObject({ full: [{ remedy: "upgrade" }] });
    await sql`update users set membership_tier = 'pro' where id = ${s.admin.id}`;
    expect(await ask(s.admin.cookie, WAYS.projects.query(s))).toEqual({ status: 200, full: [] });
  });
});

describe("GET /tier-limits for projects", () => {
  it("names each full studio the caller may create in, and no other", async () => {
    const mine = await fullScene();
    const theirs = await fullScene();
    const asGuest = await fullScene();
    await sql`insert into studio_members (studio_id, user_id, role) values (${theirs.studioId}, ${mine.admin.id}, 'maintainer'), (${asGuest.studioId}, ${mine.admin.id}, 'guest')`;
    const roomy = crypto.randomUUID();
    await sql`insert into studios (id, created_by_user_id, slug, type, name) values (${roomy}, ${mine.admin.id}, ${`tr-${roomy}`}, 'personal', 'Roomy')`;
    await sql`insert into studio_members (studio_id, user_id, role) values (${roomy}, ${mine.admin.id}, 'admin')`;
    const { status, full } = await ask(mine.admin.cookie, "limit=projects");
    expect(status).toBe(200);
    expect(full).toHaveLength(2);
    expect(full).toEqual(expect.arrayContaining([
      { limit: "projects", max: 2, remedy: "upgrade", studioId: mine.studioId },
      { limit: "projects", max: 2, remedy: "ask_admin", studioId: theirs.studioId },
    ]));
  });
});

describe("who may ask GET /tier-limits", () => {
  it("refuses a caller the matching write would refuse", async () => {
    const s = await fullScene();
    const stranger = await person();
    expect((await ask(s.owner.cookie, WAYS.studio_members.query(s))).status).toBe(403);
    expect((await ask(s.editor.cookie, WAYS.project_members.query(s))).status).toBe(403);
    expect((await ask(stranger.cookie, WAYS.storage.query(s))).status).toBe(404);
    expect((await ask(s.owner.cookie, `limit=storage&studioId=${s.studioId}`)).status).toBe(403);
  });

  it("answers a studio admin about storage for a cover without being on the project, and about their studio's own picture", async () => {
    const s = await fullScene();
    const facts = { limit: "storage", max: 1000, remedy: "upgrade" };
    expect(await ask(s.admin.cookie, WAYS.storage.query(s))).toEqual({ status: 200, full: [facts] });
    expect(await ask(s.admin.cookie, `limit=storage&studioId=${s.studioId}`)).toEqual({ status: 200, full: [facts] });
  });

  it.each(["", "limit=storage", "limit=studio_members", "limit=project_members", "limit=concurrent_editors"])(
    "refuses the query %j",
    async (query) => {
      const who = await person();
      expect((await ask(who.cookie, query)).status).toBe(422);
    },
  );

  it("needs a session", async () => {
    expect((await app.request("/api/v1/tier-limits?limit=team_studios")).status).toBe(401);
  });
});

describe("GET /tier-limits for a full storage", () => {
  it("tells the paying admin in the bell once, as a refused write does, when somebody else meets it before a write", async () => {
    const s = await fullScene();
    for (let press = 0; press < 2; press += 1) await ask(s.editor.cookie, WAYS.storage.query(s));
    const rows = await sql<{ user_id: string }[]>`select user_id from notifications where type = 'storage.quota_exceeded' and user_id in (${s.admin.id}, ${s.editor.id})`;
    expect(rows).toEqual([{ user_id: s.admin.id }]);
  });

  it("tells nobody while there is room", async () => {
    const s = await fullScene();
    await sql`update studio_assets set size_bytes = size_bytes - 1 where studio_id = ${s.studioId}`;
    await ask(s.editor.cookie, WAYS.storage.query(s));
    expect(await sql`select 1 from notifications where type = 'storage.quota_exceeded' and user_id = ${s.admin.id}`).toHaveLength(0);
  });
});

describe("the last free place", () => {
  it("two creations at once: one is created, the other told the ceiling", async () => {
    const s = await fullScene();
    await sql`update projects set archived_at = now(), archived_by_user_id = ${s.admin.id} where id = ${s.projectId}`;
    // Both read room before either writes; the row lock is what lets only one through.
    expect(await ask(s.admin.cookie, WAYS.projects.query(s))).toEqual({ status: 200, full: [] });
    const gate = await sql.reserve();
    await gate`begin`;
    await gate`select id from studios where id = ${s.studioId} for update`;
    let both: Promise<Response[]>;
    try {
      both = Promise.all([WAYS.projects.write(s, s.admin.cookie), WAYS.projects.write(s, s.owner.cookie)]);
      await waitUntilBlockedOn(sql, ["studios", "for update"], 2);
    } finally {
      await gate`commit`;
      gate.release();
    }
    const answers = await both;
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    const refused = answers.find((res) => res.status === 409)!;
    expect(((await refused.json()) as { error: object }).error).toMatchObject({ reason: "tier_limit_reached", limit: "projects", max: 2 });
  });
});
