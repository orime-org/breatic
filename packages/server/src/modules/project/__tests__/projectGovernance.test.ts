// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import type { ProjectRole } from "@breatic/shared";
import { projectPermissions } from "@server/modules/project/projectGovernance.js";

/**
 * Whether a member with this role may leave.
 * @param projectRole - The stored project role
 * @param archived - Whether the project is archived
 * @returns The canLeave flag
 */
function canLeave(projectRole: ProjectRole, archived: boolean): boolean {
  return projectPermissions({ studioRole: "maintainer", projectRole, archived }).canLeave;
}

describe("projectPermissions canLeave", () => {
  it("lets every member but the owner leave a live project, a commenter included", () => {
    expect((["owner", "editor", "commenter", "viewer"] as ProjectRole[]).map((role) => [role, canLeave(role, false)])).toEqual([
      ["owner", false],
      ["editor", true],
      ["commenter", true],
      ["viewer", true],
    ]);
  });

  it("lets nobody leave an archived project", () => {
    expect((["owner", "editor", "commenter", "viewer"] as ProjectRole[]).some((role) => canLeave(role, true))).toBe(false);
  });
});
