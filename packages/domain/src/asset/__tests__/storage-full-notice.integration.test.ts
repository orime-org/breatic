// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Telling a full account's admin (#89), against real Postgres and Redis: one bell row and one mail per account per
 * window, and every leg that fails comes back to the caller instead of throwing, so the refusal it rides on stands.
 * Server request paths and the worker's run steps (inner#2193) both send it through here.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as core from "@breatic/core";
import type * as notificationRepo from "@domain/notification/notification.repo.js";
import type * as studioMembersRepo from "@domain/auth/studioMembers.repo.js";

const ctl = vi.hoisted(() => ({ bellFails: false, mailReadFails: false, redisFails: false, sent: [] as { mail: { to: string; subject: string; text: string; html: string }; ctx: unknown }[] }));

vi.mock("@domain/notification/notification.repo.js", async (original) => {
  const actual = await original<typeof notificationRepo>();
  return {
    ...actual,
    create: async (...args: Parameters<typeof actual.create>) => {
      if (ctl.bellFails) throw new Error("synthetic bell failure");
      return actual.create(...args);
    },
  };
});
vi.mock("@domain/auth/studioMembers.repo.js", async (original) => {
  const actual = await original<typeof studioMembersRepo>();
  return {
    ...actual,
    adminMailFacts: async (...args: Parameters<typeof actual.adminMailFacts>) => {
      if (ctl.mailReadFails) throw new Error("synthetic read failure");
      return actual.adminMailFacts(...args);
    },
  };
});
vi.mock("@domain/mail/mail-queue.js", () => ({
  enqueueMail: async (job: (typeof ctl.sent)[number]) => {
    ctl.sent.push(job);
  },
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof core>();
  return {
    ...actual,
    getRedis: () => {
      const redis = actual.getRedis();
      return new Proxy(redis, {
        get: (target, prop, receiver) => {
          if (prop === "set" && ctl.redisFails) return async () => { throw new Error("synthetic redis failure"); };
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  };
});

import crypto from "node:crypto";
import { createPgClient, initCore, loadLocales } from "@breatic/core";
import { reportStorageFull, tellAdminStorageFull } from "@domain/asset/storage-full-notice.js";
import type { StorageFull } from "@domain/asset/storage-full.js";

let pg: ReturnType<typeof createPgClient>;

beforeAll(() => {
  initCore(process.env);
  loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "storage-full-notice", max: 2 });
});
afterAll(async () => {
  await pg?.end({ timeout: 1 });
});
beforeEach(() => {
  ctl.bellFails = false;
  ctl.mailReadFails = false;
  ctl.redisFails = false;
  ctl.sent.length = 0;
});

/**
 * An admin with a personal Studio, judged full.
 * @param enterprise - Whether the admin's effective tier is enterprise.
 * @returns What the gate hands over, and the admin's address.
 */
async function fullAdmin(enterprise = false): Promise<{ full: StorageFull; email: string }> {
  const email = `sfn-${crypto.randomUUID()}@example.test`;
  const [user] = await pg<{ id: string }[]>`INSERT INTO users (email, email_verified) VALUES (${email}, true) RETURNING id`;
  const [studio] = await pg<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${user!.id}, ${`sfn-${crypto.randomUUID()}`}, 'personal', 'Acme') RETURNING id`;
  await pg`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')`;
  return { full: { studioId: studio!.id, adminUserId: user!.id, enterprise, storageBytes: 1, usedBytes: 1 }, email };
}

/**
 * Another team Studio the same admin runs.
 * @param adminUserId - The admin.
 * @returns What the gate hands over for a refusal there.
 */
async function otherStudio(adminUserId: string): Promise<StorageFull> {
  const [studio] = await pg<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${adminUserId}, ${`sfn-${crypto.randomUUID()}`}, 'team', 'Team') RETURNING id`;
  await pg`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${adminUserId}, 'admin')`;
  return { studioId: studio!.id, adminUserId, enterprise: false, storageBytes: 1, usedBytes: 1 };
}

/**
 * The storage notices in an admin's bell.
 * @param userId - The admin.
 * @returns Their payloads.
 */
async function bell(userId: string): Promise<Record<string, unknown>[]> {
  const rows = await pg<{ payload: Record<string, unknown> }[]>`
    SELECT payload FROM notifications WHERE user_id = ${userId} AND type = 'storage.quota_exceeded'`;
  return rows.map((row) => row.payload);
}

describe("tellAdminStorageFull", () => {
  it("puts a row naming where it happened in the admin's bell and mails the admin", async () => {
    const { full, email } = await fullAdmin();
    expect(await tellAdminStorageFull(full)).toEqual([]);
    expect(await bell(full.adminUserId)).toEqual([{ studioId: full.studioId }]);
    expect(ctl.sent).toHaveLength(1);
    expect(ctl.sent[0]!.mail.to).toBe(email);
    expect(ctl.sent[0]!.mail.subject).toContain("storage is full");
    expect(ctl.sent[0]!.mail.html).toContain("Acme");
    expect(ctl.sent[0]!.ctx).toEqual({ userId: full.adminUserId, subject: "storage_quota_exceeded" });
  });

  it("ends the mail on the agreement for an enterprise admin", async () => {
    const { full } = await fullAdmin(true);
    await tellAdminStorageFull(full);
    expect(ctl.sent[0]!.mail.text).toContain("Your storage is set by your agreement. Contact us to change it.");
    expect(ctl.sent[0]!.mail.text).not.toContain("Raise your membership");
  });

  it("sends one notice per account per window, not one per Studio", async () => {
    const { full } = await fullAdmin();
    await tellAdminStorageFull(full);
    await tellAdminStorageFull(await otherStudio(full.adminUserId));
    expect(await bell(full.adminUserId)).toHaveLength(1);
    expect(ctl.sent).toHaveLength(1);
  });

  it("lets exactly one of two simultaneous refusals take the window", async () => {
    const { full } = await fullAdmin();
    await Promise.all([tellAdminStorageFull(full), tellAdminStorageFull(full)]);
    expect(await bell(full.adminUserId)).toHaveLength(1);
    expect(ctl.sent).toHaveLength(1);
  });

  it("returns a failed bell insert and gives the window back, so the next refusal tells the admin", async () => {
    const { full } = await fullAdmin();
    ctl.bellFails = true;
    expect((await tellAdminStorageFull(full)).map((failure) => failure.event)).toEqual(["storage_notice_failed"]);
    expect(await bell(full.adminUserId)).toHaveLength(0);
    expect(ctl.sent).toHaveLength(0);
    ctl.bellFails = false;
    expect(await tellAdminStorageFull(full)).toEqual([]);
    expect(await bell(full.adminUserId)).toHaveLength(1);
  });

  it("keeps the window once the bell row is in, even when the mail's own read fails", async () => {
    const { full } = await fullAdmin();
    ctl.mailReadFails = true;
    expect((await tellAdminStorageFull(full)).map((failure) => failure.event)).toEqual(["mail_enqueue_failed"]);
    expect(await bell(full.adminUserId)).toHaveLength(1);
    expect(ctl.sent).toHaveLength(0);
    ctl.mailReadFails = false;
    await tellAdminStorageFull(full);
    expect(await bell(full.adminUserId)).toHaveLength(1);
  });

  it("still tells the admin when Redis cannot be reached, and returns that", async () => {
    const { full } = await fullAdmin();
    ctl.redisFails = true;
    expect((await tellAdminStorageFull(full)).map((failure) => failure.event)).toEqual(["storage_notice_window_unavailable"]);
    expect(await bell(full.adminUserId)).toHaveLength(1);
    expect(ctl.sent).toHaveLength(1);
  });

  it("logs every refusal for full storage, also the ones the window silences", async () => {
    const { full } = await fullAdmin();
    const first = await reportStorageFull(full, "upload");
    const second = await reportStorageFull(full, "upload");
    for (const lines of [first, second]) {
      expect(lines[0]).toEqual({ level: "info", event: "storage_quota_exceeded", fields: { studioId: full.studioId, adminUserId: full.adminUserId, storageBytes: 1, usedBytes: 1, purpose: "upload" } });
    }
    expect(await bell(full.adminUserId)).toHaveLength(1);
  });
});
