// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The project role gate fails closed (inner#2291): a member whose stored role string is not one of the known roles
 * (a value left over from an old ladder such as "admin", or anything else a row may hold) is refused at every minimum.
 * `ROLE_RANK[unknown]` is undefined, and `undefined < n` is false, so a gate written as "refuse when the rank is
 * lower" lets such a member through; these cases hold the gate to refusing instead.
 *
 * The middleware is called directly with a stand-in context, the narrowest seam that runs the real gate.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

const { loadProjectRole } = vi.hoisted(() => ({ loadProjectRole: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  projectAuthService: { loadProjectRole },
}));

import { ForbiddenError } from "@breatic/core";
import type { ProjectRole } from "@breatic/shared";
import { requireRole, requireRoleOnParam } from "@server/middleware/role.js";

const PID = "11111111-1111-4111-8111-111111111111";

/** The minimums a route may ask for. */
const MINIMUMS = ["viewer", "commenter", "editor", "owner"] as ProjectRole[];

/** Role strings no ladder knows. */
const UNKNOWN = ["admin", "Owner", "", "superuser", "toString", "constructor", "__proto__"];

/**
 * Run a gate once for a member holding `role`.
 * @param gate - The middleware.
 * @param role - The stored role string.
 * @returns Whether the next handler ran, and what the gate threw.
 */
async function run(
  gate: ReturnType<typeof requireRole>,
  role: string,
): Promise<{ passed: boolean; thrown: unknown }> {
  loadProjectRole.mockResolvedValue(role);
  const next = vi.fn(async () => undefined);
  const c = {
    get: (key: string) => (key === "user" ? { id: "user-1" } : undefined),
    set: vi.fn(),
    req: { param: () => PID },
  };
  let thrown: unknown;
  try {
    await gate(c as never, next);
  } catch (err) {
    thrown = err;
  }
  return { passed: next.mock.calls.length > 0, thrown };
}

beforeEach(() => {
  loadProjectRole.mockReset();
});

describe("requireRole fails closed on an unknown role", () => {
  it.each(MINIMUMS)("refuses a member stored as \"admin\" at minimum %s", async (min) => {
    const { passed, thrown } = await run(requireRole(min), "admin");
    expect(passed).toBe(false);
    expect(thrown).toBeInstanceOf(ForbiddenError);
  });

  it("requireRoleOnParam refuses an unknown role too", async () => {
    const { passed, thrown } = await run(requireRoleOnParam("id", "viewer"), "admin");
    expect(passed).toBe(false);
    expect(thrown).toBeInstanceOf(ForbiddenError);
  });

  it("refuses every role string outside the ladder, at every minimum", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constantFrom(...UNKNOWN), fc.string().filter((s) => !(MINIMUMS as string[]).includes(s))),
        fc.constantFrom(...MINIMUMS),
        async (role, min) => {
          const { passed, thrown } = await run(requireRole(min), role);
          expect(passed).toBe(false);
          expect(thrown).toBeInstanceOf(ForbiddenError);
        },
      ),
    );
  });

  it("still lets a known role at or above the minimum through", async () => {
    const { passed } = await run(requireRole("viewer"), "owner");
    expect(passed).toBe(true);
  });
});
