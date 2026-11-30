// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { textToolSchema } from "../schemas.js";

const body = { tool: "polish", project_id: "00000000-0000-4000-8000-000000000189", selection: "Selected", document: "Context" };
describe("accepted text records identify their source Document", () => {
  it("requires explicit space_id without reading a Yjs document on the server", () => {
    expect(textToolSchema.safeParse(body).success).toBe(false);
    expect(textToolSchema.parse({ ...body, space_id: "00000000-0000-4000-8000-000000000190" })).toEqual({ ...body, space_id: "00000000-0000-4000-8000-000000000190" });
  });
});
