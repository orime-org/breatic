// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * No upstream has camera fields, so every model offering the camera switch must carry its camera in the prompt
 * (inner#2352): a model shared's `paramsToSend` does not know sends five params each upstream drops or refuses.
 */

import { initCore } from "@breatic/core";
import { paramsToSend, type SendableModel } from "@breatic/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getFullModelConfig } from "../model-catalog.js";
import { PROMPT_REWRITTEN_MODELS } from "../../provider/prompt-rewritten-models.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

const CAMERA = { enable_camera: true, camera: "Leica M6", lens: "Cooke S4/i", focal_length: 85, aperture: "f/4" };

beforeAll(() => {
  initCore(process.env);
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

describe("a model with the camera switch", () => {
  const withCamera = (): SendableModel[] => getFullModelConfig("image").models.filter((m) => m.params?.enable_camera !== undefined);

  it("is one of the Nano Banana text-to-image models", () => {
    expect(withCamera().map((m) => m.name).sort()).toEqual(["nano-banana-2", "nano-banana-3-text-to-image"]);
  });

  it("writes its camera into the prompt, which the worker rewrites, and sends none of it as params", () => {
    for (const model of withCamera()) {
      const sent = paramsToSend(model, CAMERA, "a cat");
      expect(Object.keys(sent.params).filter((name) => name in CAMERA), model.name).toEqual([]);
      expect(sent.prompt, model.name).toContain("Leica M6");
      expect(PROMPT_REWRITTEN_MODELS.has(model.name), model.name).toBe(true);
    }
  });
});
