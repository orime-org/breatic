// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2370: how many results one request makes and the prompt box's own name are read on both sides, so the
 * catalog refuses a malformed one at load, and every name it gives a box is worded in every language.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, it, expect } from "vitest";

import { assertRunShape } from "@domain/model-catalog/run-shape.js";
import { getFullModelConfig } from "@domain/model-catalog/model-catalog.js";
import { INTERFACE_LOCALE_CODES } from "@breatic/shared";

const LOCALES = INTERFACE_LOCALE_CODES;
const MODALITIES = ["image", "video", "audio", "tts", "three_d"];

describe("a model's results per request and prompt box name", () => {
  it("passes a model that states neither, or states them well", () => {
    expect(() => assertRunShape("audio", [{ name: "a" }, { name: "b", outputs_per_run: 2, prompt_label: "songDescription" }])).not.toThrow();
  });

  it("refuses a count no result count is a multiple of, and a count that is not a whole number", () => {
    expect(() => assertRunShape("audio", [{ name: "three", outputs_per_run: 3 }])).toThrow(/audio.*three/s);
    expect(() => assertRunShape("audio", [{ name: "text", outputs_per_run: "2" }])).toThrow(/text/);
  });

  it("refuses a box name that is not a plain key", () => {
    expect(() => assertRunShape("audio", [{ name: "blank", prompt_label: "" }])).toThrow(/blank/);
    expect(() => assertRunShape("audio", [{ name: "dotted", prompt_label: "song.description" }])).toThrow(/dotted/);
  });

  it("finds every box name the catalog gives in every language", () => {
    const labels = MODALITIES.flatMap((modality) => getFullModelConfig(modality).models).flatMap((m) => (m.prompt_label === undefined ? [] : [m.prompt_label]));
    expect(labels.length).toBeGreaterThan(0);
    for (const locale of LOCALES) {
      const messages = JSON.parse(readFileSync(resolve(__dirname, `../../../../../locales/${locale}.json`), "utf8")) as { canvas: { generatePanel: { promptLabel?: Record<string, string> } } };
      for (const label of labels) expect(messages.canvas.generatePanel.promptLabel?.[label], `${locale} ${label}`).toBeTruthy();
    }
  });
});
