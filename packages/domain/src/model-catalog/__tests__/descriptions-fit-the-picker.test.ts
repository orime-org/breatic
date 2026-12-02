// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model's description is the one line the model picker draws under its name
 * (config/models/<type>/models.yaml header): at most 40 characters, and never the
 * model's family name again, which the line above it already shows.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getModelCatalog } from "../model-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

/** The longest description the picker draws whole. */
const MAX_DESCRIPTION = 40;

beforeAll(() => {
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

describe("the catalog's model descriptions", () => {
  const models = (): { name: string; display_name: string; description: string }[] =>
    Object.values(getModelCatalog() as unknown as Record<string, unknown>)
      .filter(Array.isArray)
      .flat() as { name: string; display_name: string; description: string }[];

  it(`fit in ${MAX_DESCRIPTION} characters`, () => {
    const long = models().filter((m) => m.description.length > MAX_DESCRIPTION).map((m) => `${m.name}: ${m.description}`);
    expect(long).toEqual([]);
  });

  it("never repeat the model's family name", () => {
    // The first word of the display name is the model family ("Seedance" in "Seedance 2.5 Flash"), matched as a word.
    const family = (m: { display_name: string }): RegExp =>
      new RegExp(`\\b${m.display_name.split(" ")[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    const named = models().filter((m) => family(m).test(m.description)).map((m) => `${m.name}: ${m.description}`);
    expect(named).toEqual([]);
  });
});
