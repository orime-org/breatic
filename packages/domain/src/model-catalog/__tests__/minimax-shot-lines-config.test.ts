// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * MiniMax H3 reads multi-shot prompts its own way (inner#2040): the first shot
 * carries no time, and every later shot opens with its cut time, as
 * MiniMax's video prompt guide writes them ("[Shot 2] At 00:03.500, ...").
 */

import { initCore } from "@breatic/core";
import { describe, it, expect, beforeAll } from "vitest";

import { getFullModelConfig } from "../model-catalog.js";

beforeAll(() => {
  initCore(process.env);
});

const H3 = ["minimax-h3-text-to-video", "minimax-h3-image-to-video", "minimax-h3-reference-to-video"] as const;

describe("MiniMax H3's shot lines in the real catalog", () => {
  it.each(H3)("%s writes the first shot bare and later shots at their cut time", (name) => {
    const entry = getFullModelConfig("video").models.find((m) => m.name === name);
    expect(entry?.params?.shots?.first_into_prompt).toBe("[Shot 1] {prompt}");
    expect(entry?.params?.shots?.into_prompt).toBe("[Shot {n}] At {at}, {prompt}");
  });
});
