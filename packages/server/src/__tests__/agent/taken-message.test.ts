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

describe("a queued message says where the user is on the current Timeline (inner#1451)", () => {
  it("keeps the playhead and the selected clip it was sent with", () => {
    const spaces = [{ id: "t1", name: "Cut", kind: "timeline" as const }];
    const view = { playhead_seconds: 14.25, selected_clip: { id: "k1", name: "beach-02.mp4", kind: "video" as const, seconds: [12, 21] as [number, number] } };
    const taken = takenMessageOf({
      id: "m1",
      sentAt: "2026-12-16T00:00:00.000Z",
      userId: "u1",
      accessVersion: 0,
      acceptLanguage: "en",
      message: "is this clip too long",
      attached_chips: [],
      spaces,
      spaces_total: 1,
      current_space_id: "t1",
      timeline_view: view,
    });
    expect(taken.space).toEqual({ spaces, spaces_total: 1, current_space_id: "t1", timeline_view: view });
  });
});

describe("a queued message names the objects selected in the current 3D Space (inner#2488)", () => {
  it("keeps them and how many there were", () => {
    const space = { spaces: [{ id: "s1", name: "Cafe", kind: "3d" as const }], current_space_id: "s1", selected_objects: [{ id: "o1", name: "Chair" }], selected_objects_total: 3 };
    expect(takenMessageOf({ id: "m1", sentAt: "2027-01-01T00:00:00.000Z", userId: "u1", accessVersion: 0, acceptLanguage: "en", message: "make it red", attached_chips: [], ...space }).space).toEqual(space);
  });
});

describe("a queued message keeps only what it was sent with", () => {
  it("leaves the Space empty when the message named no Space", () => {
    const taken = takenMessageOf({
      id: "m1",
      sentAt: "2026-12-17T00:00:00.000Z",
      userId: "u1",
      accessVersion: 0,
      acceptLanguage: "en",
      message: "hello",
      attached_chips: [],
    });
    expect(taken.space).toEqual({});
    expect(taken).not.toHaveProperty("timeZone");
    expect(taken).not.toHaveProperty("model");
  });

  it("keeps the selected-node count, the time zone and the model it was sent with", () => {
    const spaces = [{ id: "c1", name: "Cast", kind: "canvas" as const }];
    const selected = [{ id: "n1", name: "Hero", type: "image" }];
    const taken = takenMessageOf({
      id: "m1",
      sentAt: "2026-12-17T00:00:00.000Z",
      userId: "u1",
      accessVersion: 0,
      acceptLanguage: "en",
      message: "change these",
      attached_chips: [],
      spaces,
      current_space_id: "c1",
      selected_nodes: selected,
      selected_nodes_total: 40,
      time_zone: "Asia/Singapore",
      model: "deepseek-v4-flash-1017",
    });
    expect(taken.space).toEqual({ spaces, current_space_id: "c1", selected_nodes: selected, selected_nodes_total: 40 });
    expect(taken.timeZone).toBe("Asia/Singapore");
    expect(taken.model).toBe("deepseek-v4-flash-1017");
  });
});
