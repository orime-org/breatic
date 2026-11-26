// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which uploads read their media numbers after they are finished (#299,
 * design §5.6), and what a purpose takes.
 */

import { describe, it, expect } from "vitest";

const { readsMediaAtFinish, purposeAccepts, storedTypeAccepted } = await import("@domain/asset/media-read.service.js");

describe("which uploads read their media later", () => {
  it.each([
    ["a project cover", "project_cover", false],
    ["a studio avatar", "studio_avatar", false],
    ["a canvas upload", null, true],
    ["an upload filed as one", "upload", true],
    ["a generation's output", "ai", true],
    ["a video's cover frame", "cover", true],
  ] as const)("%s reads at finish: %s", (_case, source, atFinish) => {
    expect(readsMediaAtFinish(source)).toBe(atFinish);
  });
});

// A cover or an avatar can only ever be pointed at a picture, and its read is
// deferred on the strength of that. Both checks say the same thing at the two
// moments a type is known: the one the ticket names, and the one the stored
// bytes read as.
describe("what a purpose takes", () => {
  it.each([
    ["a picture", "image/jpeg", true],
    ["a film", "video/mp4", false],
    ["a recording", "audio/mpeg", false],
    ["a document", "application/pdf", false],
  ])("a purpose takes %s: %s", (_case, contentType, accepted) => {
    expect(purposeAccepts(contentType)).toBe(accepted);
  });

  it.each([
    ["a cover whose bytes are a picture", "project_cover", "image/png", true],
    ["a cover whose bytes are a film", "project_cover", "video/mp4", false],
    ["an avatar whose bytes are a recording", "studio_avatar", "audio/mpeg", false],
    ["a canvas upload of a film", null, "video/mp4", true],
    ["a generation's audio", "ai", "audio/mpeg", true],
  ] as const)("keeps %s: %s", (_case, source, contentType, accepted) => {
    expect(storedTypeAccepted(source, contentType)).toBe(accepted);
  });
});
