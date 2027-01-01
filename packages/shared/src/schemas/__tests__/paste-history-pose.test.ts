// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A pasted pose image keeps its figures in its history (inner#1827): restoring the row brings them back to the node. */

import { describe, expect, it } from "vitest";

import { pasteHistoryItemSchema } from "@shared/schemas/api.js";

const POSE = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: "dog", facing: "right", preset: "stand", build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };
const ITEM = { node_id: "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b", kind: "media" as const, content: "https://assets.example.test/image/pose.png" };

describe("pasteHistoryItemSchema: a pose", () => {
  it("keeps the figures a media item carries", () => {
    expect(pasteHistoryItemSchema.parse({ ...ITEM, pose: POSE }).pose).toEqual(POSE);
  });

  it("takes an item with no pose as before, and rejects one that is no pose", () => {
    expect(pasteHistoryItemSchema.parse(ITEM)).not.toHaveProperty("pose");
    expect(pasteHistoryItemSchema.safeParse({ ...ITEM, pose: { ...POSE, figures: [] } }).success).toBe(false);
  });
});
