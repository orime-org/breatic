// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Suno's mini-tools (inner#2370): Extend continues a song from a point on its waveform into two new nodes, and
 * Separate gains Suno's two splits, each result matched to the track the gateway names by position.
 */

import { describe, it, expect } from "vitest";

import { MINI_TOOLS, isModelTool, miniToolById, modelOf, mostOutputsOf, outputsOf, type ModelToolSpec } from "@shared/mini-tools/index.js";

const SUNO_INSTRUMENTS = [
  "vocals",
  "backing_vocals",
  "drums",
  "bass",
  "guitar",
  "keys",
  "strings",
  "synth",
  "percussion",
  "brass",
  "woodwinds",
  "fx",
];

/**
 * A declared model tool.
 * @param id - The tool id.
 * @returns The tool.
 */
function modelTool(id: string): ModelToolSpec {
  const spec = miniToolById(id);
  if (spec === undefined || !isModelTool(spec)) throw new Error(`${id} is no model tool`);
  return spec;
}

describe("the audio extend tool", () => {
  const extend = modelTool("audio.extend");

  it("runs on Suno Extend and writes two new nodes from the one request", () => {
    expect(extend.run.model).toBe("suno-extend");
    expect(outputsOf(extend, {})).toEqual([
      { modality: "audio", namePrefix: "EXTEND" },
      { modality: "audio", namePrefix: "EXTEND" },
    ]);
  });

  it("picks the continuation point on the waveform and takes the lyrics as its prompt", () => {
    expect(extend.params.find((param) => param.key === "continue_at")?.display).toBe("point");
    expect(extend.params.map((param) => param.key)).toEqual(["continue_at", "version", "max_mode", "title", "style", "negative_tags"]);
    expect(extend.prompt?.defaultText).toBeUndefined();
    expect(extend.prompt?.labelKey).toBe("canvas.generatePanel.musicLyricsLabel");
    expect(extend.sourceParam).toBe("audio");
  });

  it("sits in the audio menu right before Separate", () => {
    const audio = MINI_TOOLS.filter((tool) => tool.source === "audio").map((tool) => tool.id);
    expect(audio.indexOf("audio.extend")).toBe(audio.indexOf("audio.separate") - 1);
  });
});

describe("Suno's splits in the separate tool", () => {
  const separate = modelTool("audio.separate");

  it("offers vocals and instrumental on Suno, matched by track", () => {
    expect(modelOf(separate, { split: "suno_vocals" })).toBe("suno-stems");
    expect(outputsOf(separate, { split: "suno_vocals" })).toEqual([
      { modality: "audio", namePrefix: "VOCALS", track: "vocals" },
      { modality: "audio", namePrefix: "INSTRUMENTAL", track: "instrumental" },
    ]);
  });

  it("offers all twelve instrument tracks on Suno, each a node", () => {
    expect(modelOf(separate, { split: "suno_instruments" })).toBe("suno-stems-all");
    const outputs = outputsOf(separate, { split: "suno_instruments" });
    expect(outputs.map((output) => output.track)).toEqual(SUNO_INSTRUMENTS);
    expect(outputs.map((output) => output.namePrefix)).toEqual(SUNO_INSTRUMENTS.map((track) => track.toUpperCase().replace("_", "-")));
    expect(mostOutputsOf(separate)).toBe(12);
  });

  it("names the two ways in English, after the splits already offered", () => {
    expect(separate.variant?.options.map((option) => option.label)).toEqual([
      "Vocals / Instrumental",
      "Speech / Effects / Music",
      "Vocals / Instrumental (Suno)",
      "Instruments (Suno)",
    ]);
  });
});
