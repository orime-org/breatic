// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Seedance 2.5 draft resolves to 480p (inner#2410, design 5.2): the catalog's `draft_480p` force, applied by the one
 * resolution the worker runs and the server estimates with (`resolveParams`), sets the resolution to 480p and locks it
 * whatever the run asked for; with the switch off the asked resolution stands.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { resolveParams, type ResolvableModel } from "@shared/param-resolution.js";

const DRAFTABLE = ["seedance-2.5-text-to-video", "seedance-2.5-image-to-video", "seedance-2.5-video-extend"] as const;
const file = resolve(import.meta.dirname, "../../../../config/models/video/models.yaml");
const models = (parse(readFileSync(file, "utf-8")) as { models: Array<ResolvableModel & { name: string }> }).models;

describe.each(DRAFTABLE)("%s", (name) => {
  const model = models.find((m) => m.name === name)!;

  it("resolves every draft run to 480p and leaves every other run's resolution as asked (property)", () => {
    expect(model).toBeDefined();
    fc.assert(fc.property(fc.constantFrom("480p", "720p", "1080p", "4k"), fc.boolean(), (asked, draft) => {
      const resolved = resolveParams(model, { draft, resolution: asked });
      expect(resolved.draft).toBe(draft);
      expect(resolved.resolution).toBe(draft ? "480p" : asked);
    }));
  });
});
