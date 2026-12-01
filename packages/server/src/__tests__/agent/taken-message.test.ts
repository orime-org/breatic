// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { takenMessageOf } from "@server/agent/taken-message.js";

describe("a queued message as the turn reads it", () => {
  it("keeps every Space field it was sent with, the count of Spaces left off the list included", () => {
    const spaces = [{ id: "s1", name: "One", kind: "canvas" as const }];
    const taken = takenMessageOf({
      id: "m1",
      sentAt: "2026-11-13T00:00:00.000Z",
      userId: "u1",
      accessVersion: 0,
    acceptLanguage: "en",
      message: "which Spaces are there",
      attached_chips: [],
      spaces,
      spaces_total: 300,
    });
    expect(taken.space).toEqual({ spaces, spaces_total: 300 });
  });
});

describe("a queued message names the current Space and the selected nodes (inner#2258)", () => {
  it("keeps the current Space's id and the selected nodes it was sent with", () => {
    const spaces = [{ id: "c1", name: "Cast", kind: "canvas" as const }];
    const selected = [{ id: "n1", name: "Hero", type: "image" }];
    const taken = takenMessageOf({
      id: "m1",
      sentAt: "2026-11-29T00:00:00.000Z",
      userId: "u1",
      accessVersion: 0,
      acceptLanguage: "en",
      message: "how should this change",
      attached_chips: [],
      spaces,
      spaces_total: 1,
      current_space_id: "c1",
      selected_nodes: selected,
    });
    expect(taken.space).toEqual({ spaces, spaces_total: 1, current_space_id: "c1", selected_nodes: selected });
  });
});
