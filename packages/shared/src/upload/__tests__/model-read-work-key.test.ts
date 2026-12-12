// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.4 JSON 作业输出 row (restore DD extension-of-type row): lip-sync's `track_join` and `faces`
 * jobs write JSON as text/plain work objects. Their work key carries `.txt`, `isWorkKeyOf` recognises it so the run's end
 * reclaims it, and text/plain is still not an uploadable type.
 */
import { describe, expect, it } from "vitest";
import { isUploadableMediaType } from "@shared/upload/media-type.js";
import { isWorkKeyOf, modelReadWorkKeyFor } from "@shared/upload/model-read-work-key.js";
import { videoPresentationWorkKeyFor } from "@shared/upload/video-presentation-keys.js";

const SOURCE_KEY = "studio/assets/source.mp4";
const JOB = "10000000-0000-4000-8000-000000000001:faces:0:a1";

describe("text/plain work objects (§13.4 JSON 作业输出 row)", () => {
  it("WK01 a text/plain work object's key is the work key followed by .txt", () => {
    expect(modelReadWorkKeyFor(SOURCE_KEY, JOB, "text/plain")).toBe(`${videoPresentationWorkKeyFor(SOURCE_KEY, JOB)}.txt`);
  });

  it("WK02 the attempt's .txt work key is recognised as its work key", () => {
    const bare = videoPresentationWorkKeyFor(SOURCE_KEY, JOB);
    expect(isWorkKeyOf(`${bare}.txt`, SOURCE_KEY, JOB)).toBe(true);
    expect(isWorkKeyOf(`${bare}.txt`, SOURCE_KEY, `${JOB}x`)).toBe(false);
  });

  it("WK03 the media work keys are still recognised and other endings are not", () => {
    const bare = videoPresentationWorkKeyFor(SOURCE_KEY, JOB);
    for (const key of [bare, `${bare}.mp4`, `${bare}.m4a`]) expect(isWorkKeyOf(key, SOURCE_KEY, JOB)).toBe(true);
    for (const key of [`${bare}.json`, `${bare}.txt.mp4x`, `${bare}x.txt`]) expect(isWorkKeyOf(key, SOURCE_KEY, JOB)).toBe(false);
  });

  it("WK04 text/plain is not an uploadable type", () => {
    expect(isUploadableMediaType("text/plain")).toBe(false);
  });
});
