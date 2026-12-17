// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * project.service access — `loadForViewer` + `listByStudioForViewer` /
 * `listByStudioSlug` unit tests (mock).
 *
 * The SQL-level truth is verified against real Postgres in
 * `__tests__/integration/project-join-requests.integration.test.ts`. This file
 * locks the service-layer branching:
 *   - the project-load path: a member gets their role, a studio member who is
 *     not on the project gets 403, anyone else gets 404;
 *   - the list short-circuits: non-member → [], member → every project.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(),
  generateText: vi.fn(),
  stepCountIs: vi.fn(),
}));

vi.mock("@server/modules/studio/studio.service.js", () => ({
  getStudioBySlug: vi.fn(),
  getPersonalStudio: vi.fn(),
}));

vi.mock("@breatic/core", async (importActual: () => Promise<Record<string, unknown>>) => {
  const actual = await importActual();
  return {
    ...actual,
    projectAuthService: { loadProjectRole: vi.fn(), loadProjectAccess: vi.fn() },
  };
});

// The list cursor is pure and its real codec runs, so a page request carries
// the cursor and collation the service really derives.
vi.mock("@breatic/domain", async () => ({
  ...(await import("@domain/project/project-list-cursor.js")),
  studioAuthService: { loadStudioRole: vi.fn() },
  studioRepo: { getById: vi.fn() },
  projectRepo: { getProjectById: vi.fn(), listStudioProjectPage: vi.fn() },
}));

import * as studioService from "@server/modules/studio/studio.service.js";
import { projectAuthService, ForbiddenError, NotFoundError } from "@breatic/core";
import { projectRepo, studioAuthService, studioRepo } from "@breatic/domain";
import {
  loadForViewer,
  listByStudioForViewer,
  listByStudioSlug,
} from "@server/modules/project/project.service.js";
import type { ProjectEntity } from "@breatic/shared";

/** Build a project fixture with an overridable studio. */
function makeProject(over: Partial<ProjectEntity> = {}): ProjectEntity {
  return {
    id: "p-1",
    studioId: "s-1",
    createdByUserId: "u-owner",
    name: "Project",
    description: null,
    thumbnailUrl: null,
    slug: "project",
    createdAt: new Date("2026-06-07T00:00:00Z"),
    updatedAt: new Date("2026-06-07T00:00:00Z"),
    deletedAt: null,
    archivedAt: null,
    copying: false,
    ...over,
  };
}

const loadProjectAccess = vi.mocked(projectAuthService.loadProjectAccess);
const loadStudioRole = vi.mocked(studioAuthService.loadStudioRole);
const getProjectById = vi.mocked(projectRepo.getProjectById);
const listRepo = vi.mocked(projectRepo.listStudioProjectPage);
const getStudioBySlug = vi.mocked(studioService.getStudioBySlug);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(studioRepo.getById).mockResolvedValue({ slug: "lumen" } as Awaited<ReturnType<typeof studioRepo.getById>>);
});

describe("project.service.loadForViewer — members enter, studio members are refused", () => {
  it("returns an existing member's role unchanged, and an editor may not rename", async () => {
    loadProjectAccess.mockResolvedValue({ role: "editor", archived: false });
    loadStudioRole.mockResolvedValue("maintainer");
    getProjectById.mockResolvedValue(makeProject());

    const result = await loadForViewer("p-1", "u-1");

    expect(result.myRole).toBe("editor");
    expect(result.project.id).toBe("p-1");
    expect(result.studioSlug).toBe("lumen");
    expect(result.canManageMeta).toBe(false);
  });

  it("refuses a studio member who is not on the project with 403", async () => {
    loadProjectAccess.mockResolvedValue(null);
    getProjectById.mockResolvedValue(makeProject({ studioId: "s-9" }));
    loadStudioRole.mockResolvedValue("guest");

    await expect(loadForViewer("p-1", "u-1")).rejects.toBeInstanceOf(ForbiddenError);
    expect(loadStudioRole).toHaveBeenCalledWith("u-1", "s-9");
  });

  it("refuses a studio admin who is not on the project with 403 too", async () => {
    loadProjectAccess.mockResolvedValue(null);
    getProjectById.mockResolvedValue(makeProject());
    loadStudioRole.mockResolvedValue("admin");

    await expect(loadForViewer("p-1", "u-1")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("hides the project (404) from someone outside the studio", async () => {
    loadProjectAccess.mockResolvedValue(null);
    getProjectById.mockResolvedValue(makeProject());
    loadStudioRole.mockResolvedValue(null);

    await expect(loadForViewer("p-1", "u-1")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFound for a missing / soft-deleted project", async () => {
    loadProjectAccess.mockResolvedValue(null);
    getProjectById.mockResolvedValue(null);

    await expect(loadForViewer("p-1", "u-1")).rejects.toBeInstanceOf(NotFoundError);
    expect(loadStudioRole).not.toHaveBeenCalled();
  });
});

describe("project.service.listByStudioForViewer — studio members see every project", () => {
  it("returns an empty page for a non-studio-member without touching the repo", async () => {
    loadStudioRole.mockResolvedValue(null);

    const result = await listByStudioForViewer("s-1", "u-1", { archived: false, locale: "en" });

    expect(result).toEqual({ items: [], nextCursor: null, total: 0 });
    expect(listRepo).not.toHaveBeenCalled();
  });

  it("lists for any studio member", async () => {
    loadStudioRole.mockResolvedValue("guest");
    listRepo.mockResolvedValue({ rows: [], next: null, total: 0 });

    await listByStudioForViewer("s-1", "u-1", { archived: false, locale: "en" });

    expect(listRepo).toHaveBeenCalledWith(
      expect.objectContaining({ studioId: "s-1", viewerUserId: "u-1", archived: false, sort: "opened" }),
    );
  });
});

describe("project.service.listByStudioSlug — slug resolution", () => {
  it("resolves the slug then lists for the viewer", async () => {
    getStudioBySlug.mockResolvedValue({ id: "s-7" } as never);
    loadStudioRole.mockResolvedValue("guest");
    listRepo.mockResolvedValue({ rows: [], next: null, total: 0 });

    await listByStudioSlug("acme", "u-1", { archived: false, locale: "en" });

    expect(getStudioBySlug).toHaveBeenCalledWith("acme");
    expect(listRepo).toHaveBeenCalledWith(
      expect.objectContaining({ studioId: "s-7", viewerUserId: "u-1", archived: false }),
    );
  });

  it("throws NotFound for an unknown slug", async () => {
    getStudioBySlug.mockResolvedValue(null);

    await expect(listByStudioSlug("nope", "u-1", { archived: false, locale: "en" })).rejects.toBeInstanceOf(NotFoundError);
    expect(listRepo).not.toHaveBeenCalled();
  });
});
