// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Seeds for the usage and ledger suites: a team studio, its people, projects, files and ledger rows (inner#1045). */

import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type postgres from "postgres";
import { getRedis, sessionCookieName, setSession } from "@breatic/core";

type Sql = ReturnType<typeof postgres>;

/** Someone who can sign in, with the personal studio their name comes from. */
export interface Person {
  id: string;
  name: string;
  avatarUrl: string | null;
  cookie: string;
}

/** A team studio and its admin. */
export interface Team {
  id: string;
  slug: string;
  admin: Person;
}

/** One ledger row as a case writes it; an amount is negative when it was consumed. */
export interface LedgerSeed {
  type: "spend" | "debt_incurred" | "debt_repayment" | "rounding_adjustment";
  amount: string;
  at: Date | string;
  reference?: string | null;
  actor?: string | null;
  project?: string | null;
  payer?: string | null;
  lot?: string | null;
  model?: string | null;
  description?: string | null;
}

/**
 * Sign up a person.
 * @param sql - The test's connection.
 * @param name - Their display name.
 * @param avatarUrl - Their picture, if any.
 * @returns The person.
 */
export async function seedPerson(sql: Sql, name: string, avatarUrl: string | null = null): Promise<Person> {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`usage-${randomUUID()}@example.test`}, true) RETURNING id`;
  await sql`
    INSERT INTO studios (created_by_user_id, slug, type, name, avatar_url)
    VALUES (${user!.id}, ${`up-${randomUUID()}`}, 'personal', ${name}, ${avatarUrl})`;
  const token = randomBytes(24).toString("hex");
  await setSession(getRedis(), token, user!.id);
  return { id: user!.id, name, avatarUrl, cookie: `${sessionCookieName()}=${token}` };
}

/**
 * Open a team studio with its admin.
 * @param sql - The test's connection.
 * @returns The studio.
 */
export async function seedTeam(sql: Sql): Promise<Team> {
  const admin = await seedPerson(sql, "Admin");
  const slug = `ut-${randomUUID()}`;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${admin.id}, ${slug}, 'team', 'Team') RETURNING id`;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${admin.id}, 'admin')`;
  return { id: studio!.id, slug, admin };
}

/**
 * Put a person in a studio.
 * @param sql - The test's connection.
 * @param studioId - The studio.
 * @param userId - The person.
 */
export async function joinStudio(sql: Sql, studioId: string, userId: string): Promise<void> {
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studioId}, ${userId}, 'maintainer')`;
}

/**
 * Open a project in a studio.
 * @param sql - The test's connection.
 * @param team - The studio.
 * @param name - The project's name.
 * @param roles - Who is on it, and as what.
 * @returns Its id.
 */
export async function seedProject(sql: Sql, team: Team, name: string, roles: Record<string, string> = {}): Promise<string> {
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, slug, name)
    VALUES (${team.id}, ${team.admin.id}, ${`pj-${randomUUID().slice(0, 8)}`}, ${name}) RETURNING id`;
  for (const [userId, role] of Object.entries(roles)) {
    await sql`INSERT INTO project_members (project_id, user_id, role) VALUES (${project!.id}, ${userId}, ${role})`;
  }
  return project!.id;
}

/**
 * Archive a project.
 * @param sql - The test's connection.
 * @param team - Its studio.
 * @param projectId - The project.
 */
export async function archive(sql: Sql, team: Team, projectId: string): Promise<void> {
  await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${team.admin.id} WHERE id = ${projectId}`;
}

/**
 * Store a file in a studio and use it in projects.
 * @param sql - The test's connection.
 * @param team - The studio.
 * @param sizeBytes - The file's size.
 * @param usedIn - The projects whose media it is in.
 * @param extra - Its source, and the cover it points at.
 * @param extra.source - Where it came from.
 * @param extra.cover - Its cover's id.
 * @returns Its id.
 */
export async function seedFile(
  sql: Sql, team: Team, sizeBytes: number, usedIn: string[] = [], extra: { source?: string; cover?: string } = {},
): Promise<string> {
  const key = randomUUID();
  const [asset] = await sql<{ id: string }[]>`
    INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id, cover_asset_id)
    VALUES (${team.id}, ${randomBytes(32).toString("hex")}, ${`image/${key}.png`}, ${`https://cdn.example/${key}.png`}, ${sizeBytes},
      'image/png', 'image', ${extra.source ?? "upload"}, ${team.admin.id}, ${extra.cover ?? null}) RETURNING id`;
  for (const projectId of usedIn) await sql`INSERT INTO project_asset_refs (project_id, asset_id) VALUES (${projectId}, ${asset!.id})`;
  return asset!.id;
}

/**
 * Write ledger rows as a settlement would have left them.
 * @param sql - The test's connection.
 * @param team - The studio they belong to.
 * @param rows - The rows.
 */
export async function seedLedger(sql: Sql, team: Team, rows: LedgerSeed[]): Promise<void> {
  if (rows.length === 0) return;
  const values = rows.map((row) => ({
    studio_id: team.id,
    payer_user_id: row.type === "debt_incurred" || row.type === "rounding_adjustment" ? null : (row.payer ?? team.admin.id),
    actor_user_id: row.actor === undefined ? team.admin.id : row.actor,
    lot_id: row.lot ?? null,
    project_id: row.project ?? null,
    entry_type: row.type,
    amount: row.amount,
    model: row.model ?? null,
    description: row.description ?? null,
    reference_id: row.reference === undefined ? `turn:${randomUUID()}` : row.reference,
    created_at: row.at,
  }));
  await sql`INSERT INTO credit_ledger ${sql(values)}`;
}

/**
 * Ask the API for a page's data.
 * @param app - The server.
 * @param person - Who asks.
 * @param path - The path under `/api/v1`.
 * @param query - The query.
 * @returns The status and the answer's data.
 */
export async function read<T>(
  app: Hono, person: Person, path: string, query: Record<string, string> = {},
): Promise<{ status: number; data: T }> {
  const res = await app.request(`/api/v1${path}?${new URLSearchParams({ amountFormat: "decimal-v1", ...query })}`, { headers: { Cookie: person.cookie } });
  const body = (await res.json()) as { data: T };
  return { status: res.status, data: body.data };
}
