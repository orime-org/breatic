// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A commenter may ask the owner for editor access, exactly as a viewer may (inner#2291 design §5): filing the
 * request, approving it (commenter -> editor, only while the requester is still a commenter), rejecting it, and the
 * activity entry naming the role the requester left. Runs against the testcontainer Postgres + Redis.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

// `ai` is stubbed: the real SDK is replaced with a double that reaches no
// network, so this suite needs no API key and the SDK stays out of its
// module graph.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import postgres from "postgres";
import { initCore } from "@breatic/core";
import * as roleUpgradeService from "@server/modules/role-upgrade-request/roleUpgradeRequest.service.js";

// @breatic/integration-tests/env injects the container URLs into process.env but
// deliberately does not call initCore itself — a setup file runs for every
// suite, so importing the core barrel there would pull the application into
// every module graph.
// Guarded because the worker process is shared (one process) with sibling suites.
try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}

const PG_DRIVER_LOCAL = "role-upgrade-commenter-test-driver";

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  const url = inject("DATABASE_URL");
  sql = postgres(url, {
    max: 4,
    prepare: false,
    connection: { application_name: PG_DRIVER_LOCAL },
  });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

async function insertUser(tag: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`rupc-${tag}-${seq++}@example.com`}, true)
    RETURNING id
  `;
  return row!.id;
}

async function insertStudio(createdByUserId: string, tag: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${createdByUserId}, ${`rupc-studio-${tag}-${seq++}`}, 'personal', ${`studio-${tag}`})
    RETURNING id
  `;
  return row!.id;
}

async function insertProject(
  studioId: string,
  creatorUserId: string,
  tag: string,
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${creatorUserId}, ${`proj-${tag}`}, ${`proj-${tag}-${seq++}`})
    RETURNING id
  `;
  return row!.id;
}

async function insertMember(
  projectId: string,
  userId: string,
  role: "owner" | "editor" | "commenter" | "viewer",
  addedBy: string | null,
): Promise<void> {
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${projectId}, ${userId}, ${role}, ${addedBy})
  `;
}

async function memberRole(projectId: string, userId: string): Promise<string | null> {
  const rows = await sql<{ role: string }[]>`
    SELECT role FROM project_members
    WHERE project_id = ${projectId} AND user_id = ${userId} AND deleted_at IS NULL
  `;
  return rows[0]?.role ?? null;
}

async function requestStatus(requestId: string): Promise<string | null> {
  const rows = await sql<{ status: string }[]>`SELECT status FROM role_upgrade_requests WHERE id = ${requestId}`;
  return rows[0]?.status ?? null;
}

interface Seeded {
  ownerId: string;
  commenterId: string;
  projectId: string;
}

async function seedCommenter(tag: string): Promise<Seeded> {
  const ownerId = await insertUser(`owner-${tag}`);
  const commenterId = await insertUser(`commenter-${tag}`);
  const studioId = await insertStudio(ownerId, tag);
  const projectId = await insertProject(studioId, ownerId, tag);
  await insertMember(projectId, ownerId, "owner", null);
  await insertMember(projectId, commenterId, "commenter", ownerId);
  return { ownerId, commenterId, projectId };
}

async function fileAsCommenter(seeded: Seeded): Promise<string> {
  const filed = await roleUpgradeService.request({ fromRole: "commenter",
    requesterUserId: seeded.commenterId,
    projectId: seeded.projectId,
    projectName: "Demo",
  });
  return filed.requestId;
}

describe("a commenter asks for editor access", () => {
  it("approval makes the commenter an editor and the activity names commenter as the previous role", async () => {
    const seeded = await seedCommenter("approve");
    const requestId = await fileAsCommenter(seeded);

    await roleUpgradeService.approve({ requestId, ownerUserId: seeded.ownerId });

    expect(await memberRole(seeded.projectId, seeded.commenterId)).toBe("editor");
    expect(await requestStatus(requestId)).toBe("approved");
    const activities = await sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM project_activities
      WHERE project_id = ${seeded.projectId} AND type = 'member:role-changed'
    `;
    expect(activities.map((row) => row.payload)).toEqual([
      expect.objectContaining({ role: "editor", previousRole: "commenter", targetUserId: seeded.commenterId }),
    ]);
  });

  it("rejection settles the request and leaves the commenter a commenter", async () => {
    const seeded = await seedCommenter("reject");
    const requestId = await fileAsCommenter(seeded);

    await roleUpgradeService.reject({ requestId, ownerUserId: seeded.ownerId });

    expect(await requestStatus(requestId)).toBe("rejected");
    expect(await memberRole(seeded.projectId, seeded.commenterId)).toBe("commenter");
  });

  it("approval after the commenter was made a viewer writes no role and invalidates the request", async () => {
    const seeded = await seedCommenter("demoted");
    const requestId = await fileAsCommenter(seeded);
    await sql`
      UPDATE project_members SET role = 'viewer'
      WHERE project_id = ${seeded.projectId} AND user_id = ${seeded.commenterId} AND deleted_at IS NULL
    `;

    await expect(roleUpgradeService.approve({ requestId, ownerUserId: seeded.ownerId })).rejects.toThrow();

    expect(await memberRole(seeded.projectId, seeded.commenterId)).toBe("viewer");
    expect(await requestStatus(requestId)).not.toBe("approved");
  });
});
