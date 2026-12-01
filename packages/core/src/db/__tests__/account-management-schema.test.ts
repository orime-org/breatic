// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import * as schema from "../schema.js";

describe("account management durable facts", () => {
  it("keeps the restriction and monotonically versioned admission on the account", () => {
    const columns = getTableColumns(schema.users);
    expect(Object.keys(columns)).toEqual(expect.arrayContaining(["frozenAt", "freezeReason", "accessVersion", "accountRevision"]));
    expect(columns.accessVersion).toMatchObject({ notNull: true, default: 0 });
    expect(columns.accountRevision).toMatchObject({ notNull: true, default: 0 });
  });

  it("persists the task actor admission independently from its later status", () => {
    const columns = getTableColumns(schema.tasks);
    expect(Object.keys(columns)).toContain("admittedAccessVersion");
    expect(columns.admittedAccessVersion).toMatchObject({ notNull: true, default: 0 });
  });

  it.each(["ordinaryMembershipGrants", "accountManagementOperations"])("exports the durable %s table", (name) => {
    expect(Object.keys(schema)).toContain(name);
  });

  it("keeps no table of saved text tool results", () => {
    expect(Object.keys(schema)).not.toContain("textToolRuns");
  });
});
