// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * MAGI-2 ends on a last frame at 1080p alone (inner#2512): the catalog's `last_frame_1080p` force holds the resolution
 * there while the last frame is filled. A run carries the frame; the panel and the Agent's check hold it as soon as the
 * mode asks for one (`applyForcesInMode`), before the user has picked it.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { sanitizeModelCatalog, type ModelEntry } from "@shared/index.js";
import { missingSources } from "@shared/missing-sources.js";
import { applyForcesInMode, checkParamCombination, gateHolds, resolveParams } from "@shared/param-resolution.js";

const FRAME = "https://a.example/a.png";
const file = resolve(import.meta.dirname, "../../../../config/models/video/models.yaml");
const entry = (parse(readFileSync(file, "utf-8")) as { models: ModelEntry[] }).models.find((m) => m.name === "magi-2-image-to-video")!;
// As the browser reads it, off the wire.
const model = sanitizeModelCatalog({ image: [], video: [entry], audio: [], tts: [], three_d: [] }).video[0]!;

describe("a condition on an input being filled", () => {
  it("holds once the input carries something", () => {
    expect(gateHolds({ filled: "end_image" }, { end_image: FRAME })).toBe(true);
    for (const empty of [{}, { end_image: null }, { end_image: "" }, { end_image: [] }]) expect(gateHolds({ filled: "end_image" }, empty)).toBe(false);
  });
});

describe("MAGI-2 with a last frame", () => {
  it("runs at 1080p whatever was asked, and at the resolution asked without one", () => {
    expect(resolveParams(model, { image: FRAME, end_image: FRAME, resolution: "540p" }).resolution).toBe("1080p");
    expect(resolveParams(model, { image: FRAME, resolution: "540p" }).resolution).toBe("540p");
  });

  it("is locked at 1080p in the mode that asks for a last frame, with no frame picked yet", () => {
    // The panel holds an empty slot as null.
    const params = { resolution: "540p", duration: 5, end_image: null };
    const framed = applyForcesInMode(model.forces ?? [], params, missingSources(model, "first_last", {}));
    expect(framed.params).toEqual({ ...params, resolution: "1080p" });
    expect(framed.forcedBy.resolution).toMatchObject({ id: "last_frame_1080p", lock: true });
    expect(applyForcesInMode(model.forces ?? [], params, missingSources(model, "i2v", {})).params).toEqual(params);
  });

  it("names the forced value for a lower resolution given with a last frame", () => {
    expect(checkParamCombination(model, { image: FRAME, end_image: FRAME, resolution: "720p" })).toContainEqual(
      expect.objectContaining({ param: "resolution", rule: "forced", force: "last_frame_1080p", value: "1080p" }),
    );
  });
});
