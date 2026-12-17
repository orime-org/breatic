// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model that makes drafts names the model that finishes them (inner#2425): the loader refuses a catalog whose
 * `draft_final` names no model, names a model that is not a final, or sits on a model with no draft switch.
 */

import { describe, expect, it } from "vitest";
import { assertDraftFinals } from "@domain/model-catalog/draft-finals.js";

const SWITCH = { draft: { default: false, values: [true, false] } };
const FINAL = { name: "x-final", mode: "final", params: { draft: { type: "text" } } };

describe("assertDraftFinals", () => {
  it("passes a drafting model that names a final model of the catalog", () => {
    expect(() => assertDraftFinals("video", [{ name: "x", mode: ["t2v"], params: SWITCH, draft_final: "x-final" }, FINAL])).not.toThrow();
  });

  it("refuses a draft_final that names no model of the catalog", () => {
    expect(() => assertDraftFinals("video", [{ name: "x", mode: ["t2v"], params: SWITCH, draft_final: "nope" }])).toThrow(/x.*nope/);
  });

  it("refuses a draft_final that names a model which is not a final", () => {
    expect(() => assertDraftFinals("video", [{ name: "x", mode: ["t2v"], params: SWITCH, draft_final: "y" }, { name: "y", mode: ["t2v"] }])).toThrow(/x.*y.*final/);
  });

  it("refuses a draft_final on a model with no draft switch", () => {
    expect(() => assertDraftFinals("video", [{ name: "x", mode: ["t2v"], draft_final: "x-final" }, FINAL])).toThrow(/x.*draft switch/);
  });
});
