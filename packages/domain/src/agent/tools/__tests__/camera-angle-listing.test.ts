// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The multi-angle model belongs to the multi-angle mini-tool (inner#2381): the
 * agent's image-to-image listing does not offer it, so no proposal reaches it.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  generationModels,
  renderGenerationModelsForModel,
  type PricedModelsForMode,
} from "@domain/agent/tools/generation-models.js";
import {
  directProviderKeyNames,
  restoreProcessEnv,
  useEnvWithKeys,
} from "@domain/model-catalog/__tests__/catalog-env.js";

beforeEach(() => {
  restoreProcessEnv();
  useEnvWithKeys(directProviderKeyNames());
});

afterAll(() => {
  restoreProcessEnv();
});

/**
 * The listing of Qwen Image Multiple Angles in the image-to-image mode: its
 * line and the parameter lines under it.
 * @returns The block, or the empty string when it is not listed.
 */
async function qwenBlock(): Promise<string> {
  const execute = (generationModels as unknown as {
    execute: (i: unknown, o: object) => Promise<PricedModelsForMode>;
  }).execute;
  const answer = await execute({ nodeType: "image", mode: "i2i" }, {});
  const lines = renderGenerationModelsForModel(answer).split("\n");
  const start = lines.findIndex((l) => l.includes("(qwen-image-edit-multiple-angles)"));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && l.startsWith("- "));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

describe("the multi-angle model in the model listing", () => {
  it("is not offered in image to image", async () => {
    expect(await qwenBlock()).toBe("");
  });
});
