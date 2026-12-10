// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * studio.service unit tests — personal-studio creation + lookup.
 *
 * Mocks studio.repo + studioMembersRepo + the db transaction so the test
 * runs without Postgres. The atomicity guarantee (studio + admin row in
 * one tx) and the partial-unique-index conflict mapping are covered for
 * real against Postgres in the setup-studio integration suite; these unit
 * tests pin the service wiring (slug = name, type personal, admin insert,
 * conflict-to-typed-error).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// db.transaction(cb) runs the callback immediately with a stub tx handle.
// Whether this deployment charges credits decides whether the trial grant's
// figure is read at all, so the flag is a knob here rather than whatever the
// developer's own .env happens to say.
const { envRef, mockTrialGrantCredits } = vi.hoisted(() => ({
  envRef: { CHARGING_ENABLED: true, PAYMENT_ENABLED: true },
  mockTrialGrantCredits: vi.fn(() => 100),
}));
vi.mock("@breatic/core", async (importOriginal: () => Promise<Record<string, unknown>>) => {
  const actual = await importOriginal();
  return {
    ...actual,
    env: envRef,
    db: {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({ TX: true }),
      ),
    },
  };
});

// The credits file is a deployment's own and git does not track it, so a test
// that opened the real one would pass or fail on whether the machine running
// it happens to grant anything.
vi.mock("@server/config/credits.js", () => ({
  getTrialGrantCredits: mockTrialGrantCredits,
}));

// Explicit (no importOriginal) so loading @breatic/domain never pulls the
// real agent llm and the `ai` SDK behind it.
// `vi.hoisted` keeps the spy reference valid inside the hoisted factory.
const { mockInsertAdmin, mockLoadStudioRole, mockGrantTrialCredits } =
  vi.hoisted(() => ({
    mockInsertAdmin: vi.fn().mockResolvedValue(undefined),
    mockLoadStudioRole: vi.fn(),
    mockGrantTrialCredits: vi.fn().mockResolvedValue(null),
  }));
vi.mock("@breatic/domain", () => ({
  studioMembersRepo: { insertAdmin: mockInsertAdmin, getRole: vi.fn() },
  studioAuthService: { loadStudioRole: mockLoadStudioRole },
  creditLotService: { grantTrialCredits: mockGrantTrialCredits },
  studioRepo: {
    createPersonalStudio: vi.fn(),
    getPersonalByCreator: vi.fn(),
    getPersonalIdentitiesByCreators: vi.fn(),
    getPersonalProfilesByCreators: vi.fn(),
    getBySlug: vi.fn(),
    listByUser: vi.fn(),
    countMembersByStudioIds: vi.fn(),
  },
}));

vi.mock("@breatic/shared", async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  t: (k: string) => k,
}));

import { studioRepo } from "@breatic/domain";
import {
  createPersonalStudio,
  getPersonalStudio,
  getPersonalStudioIdentitiesByUserIds,
  getPersonalStudioProfilesByUserIds,
  getStudioDetail,
  listUserStudios,
} from "../studio.service.js";
import type { Studio } from "@breatic/shared";

const STUDIO: Studio = {
  id: "studio-1",
  createdByUserId: "user-1",
  slug: "alice-handle",
  type: "personal",
  name: "alice-handle",
  avatarUrl: null,
  bio: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
};

const TEAM_STUDIO: Studio = {
  id: "studio-team",
  createdByUserId: "user-9",
  slug: "acme",
  type: "team",
  name: "Acme",
  avatarUrl: null,
  bio: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  envRef.CHARGING_ENABLED = true;
  envRef.PAYMENT_ENABLED = true;
  mockTrialGrantCredits.mockReturnValue(100);
});

describe("createPersonalStudio", () => {
  it("creates the studio with slug = name = the chosen slug, type personal, + admin row in one tx", async () => {
    vi.mocked(studioRepo.createPersonalStudio).mockResolvedValueOnce(STUDIO);

    const result = await createPersonalStudio("user-1", "alice-handle");

    expect(result).toBe(STUDIO);
    // slug AND name are both the chosen slug (display name initially = slug).
    expect(studioRepo.createPersonalStudio).toHaveBeenCalledWith(
      "user-1",
      "alice-handle",
      "alice-handle",
      { TX: true },
    );
    // Admin member row written in the SAME tx (atomic with the studio insert).
    expect(mockInsertAdmin).toHaveBeenCalledWith("studio-1", "user-1", { TX: true });
    // And the trial grant in that same tx, aimed at the studio just made: a
    // grant that committed beside a studio that did not would point nowhere.
    // How much comes from the price file, so it is read from there rather
    // than written here.
    expect(mockGrantTrialCredits).toHaveBeenCalledWith(
      { userId: "user-1", studioId: "studio-1", credits: 100 },
      { TX: true },
    );
  });

  it("never opens the trial grant file when this deployment charges nothing", async () => {
    // The grant discards the figure with charging off, and the file it comes
    // from belongs to a deployment that charges. Reading it anyway would fail
    // every registration on a self-hosted install over a number about to be
    // thrown away.
    envRef.CHARGING_ENABLED = false;
    vi.mocked(studioRepo.createPersonalStudio).mockResolvedValueOnce(STUDIO);

    await createPersonalStudio("user-1", "alice-handle");

    expect(mockTrialGrantCredits).not.toHaveBeenCalled();
    expect(mockGrantTrialCredits).toHaveBeenCalledWith(
      { userId: "user-1", studioId: "studio-1", credits: 0 },
      { TX: true },
    );
  });

  it("maps a unique-violation (SQLSTATE 23505) slug collision to ConflictError, not a raw 500", async () => {
    const dbErr = Object.assign(new Error("duplicate key"), { code: "23505" });
    vi.mocked(studioRepo.createPersonalStudio).mockRejectedValueOnce(dbErr);

    await expect(createPersonalStudio("user-1", "taken-slug")).rejects.toMatchObject({
      name: "ConflictError",
      statusCode: 409,
    });
  });

  it("rethrows a non-unique-violation DB error unchanged (no silent swallow)", async () => {
    const dbErr = Object.assign(new Error("connection reset"), { code: "08006" });
    vi.mocked(studioRepo.createPersonalStudio).mockRejectedValueOnce(dbErr);

    await expect(createPersonalStudio("user-1", "some-slug")).rejects.toBe(dbErr);
  });
});

describe("getPersonalStudio", () => {
  it("returns the user's personal studio when present", async () => {
    vi.mocked(studioRepo.getPersonalByCreator).mockResolvedValueOnce(STUDIO);
    expect(await getPersonalStudio("user-1")).toBe(STUDIO);
  });

  it("returns null when the user has not completed onboarding (no studio)", async () => {
    vi.mocked(studioRepo.getPersonalByCreator).mockResolvedValueOnce(null);
    expect(await getPersonalStudio("user-1")).toBeNull();
  });
});

describe("getPersonalStudioIdentitiesByUserIds", () => {
  it("delegates to the repo's batch identity lookup (name, avatar and handle)", async () => {
    const identities = new Map([
      ["user-1", { name: "Alice", avatarUrl: "https://cdn/a.png", slug: "alice-handle" }],
    ]);
    vi.mocked(studioRepo.getPersonalIdentitiesByCreators).mockResolvedValueOnce(
      identities,
    );

    const result = await getPersonalStudioIdentitiesByUserIds([
      "user-1",
      "user-2",
    ]);

    expect(result).toBe(identities);
    expect(studioRepo.getPersonalIdentitiesByCreators).toHaveBeenCalledWith([
      "user-1",
      "user-2",
    ]);
  });
});

describe("getPersonalStudioProfilesByUserIds", () => {
  it("delegates to the repo's batch profile lookup (name + slug)", async () => {
    const profiles = new Map([
      ["user-1", { name: "Alice", slug: "alice-handle", deleted: false }],
    ]);
    vi.mocked(studioRepo.getPersonalProfilesByCreators).mockResolvedValueOnce(
      profiles,
    );

    const result = await getPersonalStudioProfilesByUserIds([
      "user-1",
      "user-2",
    ]);

    expect(result).toBe(profiles);
    expect(studioRepo.getPersonalProfilesByCreators).toHaveBeenCalledWith([
      "user-1",
      "user-2",
    ]);
  });
});

describe("getStudioDetail", () => {
  it("assembles the detail with the viewer's role + memberCount", async () => {
    vi.mocked(studioRepo.getBySlug).mockResolvedValueOnce(STUDIO);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(
      new Map([["studio-1", 3]]),
    );
    mockLoadStudioRole.mockResolvedValueOnce("admin");

    const detail = await getStudioDetail("alice-handle", "user-1");

    expect(detail).toEqual({
      id: "studio-1",
      slug: "alice-handle",
      name: "alice-handle",
      type: "personal",
      avatarUrl: null,
      bio: null,
      memberCount: 3,
      myStudioRole: "admin",
    });
    expect(studioRepo.getBySlug).toHaveBeenCalledWith("alice-handle");
    // loadStudioRole(userId, studioId) — service flips to the repo's order.
    expect(mockLoadStudioRole).toHaveBeenCalledWith("user-1", "studio-1");
  });

  it("returns myStudioRole null for a non-member — the public shell (decision A: 200 + non-member, not 403)", async () => {
    vi.mocked(studioRepo.getBySlug).mockResolvedValueOnce(STUDIO);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(
      new Map([["studio-1", 1]]),
    );
    mockLoadStudioRole.mockResolvedValueOnce(null);

    const detail = await getStudioDetail("alice-handle", "stranger");

    expect(detail.myStudioRole).toBeNull();
  });

  it("throws NotFoundError when no active studio has that slug", async () => {
    vi.mocked(studioRepo.getBySlug).mockResolvedValueOnce(null);

    await expect(getStudioDetail("ghost", "user-1")).rejects.toMatchObject({
      name: "NotFoundError",
      statusCode: 404,
    });
  });

  it("defaults memberCount to 0 when the count map has no entry", async () => {
    vi.mocked(studioRepo.getBySlug).mockResolvedValueOnce(STUDIO);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(new Map());
    mockLoadStudioRole.mockResolvedValueOnce("admin");

    const detail = await getStudioDetail("alice-handle", "user-1");

    expect(detail.memberCount).toBe(0);
  });
});

describe("listUserStudios", () => {
  it("maps the user's studios to summaries with memberCount + myStudioRole", async () => {
    vi.mocked(studioRepo.listByUser).mockResolvedValueOnce([
      { ...STUDIO, myStudioRole: "admin" },
    ]);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(
      new Map([["studio-1", 1]]),
    );

    const result = await listUserStudios("user-1");

    expect(result).toEqual([
      {
        id: "studio-1",
        slug: "alice-handle",
        name: "alice-handle",
        type: "personal",
        avatarUrl: null,
        bio: null,
        memberCount: 1,
        myStudioRole: "admin",
      },
    ]);
  });

  it("returns the personal studio first even when the repo lists a team studio earlier", async () => {
    vi.mocked(studioRepo.listByUser).mockResolvedValueOnce([
      { ...TEAM_STUDIO, myStudioRole: "guest" },
      { ...STUDIO, myStudioRole: "admin" },
    ]);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(
      new Map([
        ["studio-team", 4],
        ["studio-1", 1],
      ]),
    );

    const result = await listUserStudios("user-1");

    expect(result.map((s) => s.id)).toEqual(["studio-1", "studio-team"]);
  });

  it("carries each studio's myStudioRole through for the rail ④⑤ split", async () => {
    // user-1 is admin of their personal STUDIO and only a member of TEAM_STUDIO
    // — the rail splits 我的 (admin) vs 我加入的 (maintainer/guest) on this role.
    vi.mocked(studioRepo.listByUser).mockResolvedValueOnce([
      { ...STUDIO, myStudioRole: "admin" },
      { ...TEAM_STUDIO, myStudioRole: "guest" },
    ]);
    vi.mocked(studioRepo.countMembersByStudioIds).mockResolvedValueOnce(
      new Map([
        ["studio-1", 1],
        ["studio-team", 4],
      ]),
    );

    const result = await listUserStudios("user-1");
    const roleById = new Map(result.map((s) => [s.id, s.myStudioRole]));

    expect(roleById.get("studio-1")).toBe("admin");
    expect(roleById.get("studio-team")).toBe("guest");
  });

  it("returns [] (no count query) when the user belongs to no studios", async () => {
    vi.mocked(studioRepo.listByUser).mockResolvedValueOnce([]);

    const result = await listUserStudios("user-1");

    expect(result).toEqual([]);
    expect(studioRepo.countMembersByStudioIds).not.toHaveBeenCalled();
  });
});
