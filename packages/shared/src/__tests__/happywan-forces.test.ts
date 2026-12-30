// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What HappyWan's top settings pull along (inner#2496): HDR is made at 4K alone and 4K on Prime alone, so the catalog's
 * forces, applied by the one resolution every caller runs (`resolveParams`), set and lock both.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { applyForces, resolveParams, type ResolvableModel } from "@shared/param-resolution.js";

const file = resolve(import.meta.dirname, "../../../../config/models/video/models.yaml");
const models = (parse(readFileSync(file, "utf-8")) as { models: Array<ResolvableModel & { name: string }> }).models;
const HDR = ["happywan-text-to-video", "happywan-image-to-video", "happywan-reference-to-video"];

describe.each([...HDR, "happywan-motion-control", "happywan-talking-avatar"])("%s", (name) => {
  const model = models.find((m) => m.name === name)!;

  it("runs HDR at 4K and 4K on Prime, and leaves every other run as asked (property)", () => {
    fc.assert(fc.property(fc.constantFrom("480p", "720p", "1080p", "4k"), fc.boolean(), fc.constantFrom("sdr", "hdr"), (resolution, prime, range) => {
      const hdr = HDR.includes(name) && range === "hdr";
      const resolved = resolveParams(model, { resolution, prime, ...(HDR.includes(name) ? { dynamic_range: range } : {}) });
      expect(resolved.resolution).toBe(hdr ? "4k" : resolution);
      expect(resolved.prime).toBe(hdr || resolution === "4k" ? true : prime);
    }));
  });

  it("locks what it sets", () => {
    expect(applyForces(model.forces ?? [], { resolution: "4k", prime: false }).forcedBy.prime).toMatchObject({ id: "prime_4k", lock: true });
    if (HDR.includes(name)) expect(applyForces(model.forces ?? [], { dynamic_range: "hdr" }).forcedBy.resolution).toMatchObject({ id: "hdr_4k", lock: true });
  });
});
