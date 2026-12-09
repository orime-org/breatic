// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as shared from "@shared/index.js";
import type { ProjectRole } from "@shared/types/role.js";

/** The four Project roles, lowest first. */
const ROLES: readonly ProjectRole[] = ["viewer", "commenter", "editor", "owner"] as ProjectRole[];

type RolePredicate = (role: ProjectRole) => boolean;

/**
 * Reads a predicate off the main entry so a missing export fails as an
 * assertion, not as a module load error.
 *
 * @param name - the export to read
 * @returns the exported predicate
 */
function predicate(name: "canEditContent" | "canComment"): RolePredicate {
  const value = (shared as Record<string, unknown>)[name];
  expect(typeof value).toBe("function");
  return value as RolePredicate;
}

describe("Project role ladder", () => {
  it("ranks viewer < commenter < editor < owner", () => {
    expect(shared.ROLE_RANK).toEqual({ viewer: 1, commenter: 2, editor: 3, owner: 4 });
  });

  it("canEditContent is true for editor and owner only", () => {
    const canEditContent = predicate("canEditContent");
    expect(ROLES.map((role) => [role, canEditContent(role)])).toEqual([
      ["viewer", false],
      ["commenter", false],
      ["editor", true],
      ["owner", true],
    ]);
  });

  it("canComment is true for commenter, editor and owner", () => {
    const canComment = predicate("canComment");
    expect(ROLES.map((role) => [role, canComment(role)])).toEqual([
      ["viewer", false],
      ["commenter", true],
      ["editor", true],
      ["owner", true],
    ]);
  });

  it("both predicates are monotonic in rank and editing implies commenting", () => {
    const canEditContent = predicate("canEditContent");
    const canComment = predicate("canComment");
    fc.assert(
      fc.property(fc.constantFrom(...ROLES), fc.constantFrom(...ROLES), (a, b) => {
        if (shared.ROLE_RANK[a] <= shared.ROLE_RANK[b]) {
          if (canEditContent(a)) expect(canEditContent(b)).toBe(true);
          if (canComment(a)) expect(canComment(b)).toBe(true);
        }
        if (canEditContent(a)) expect(canComment(a)).toBe(true);
      }),
    );
  });
});
