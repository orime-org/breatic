// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model tool that offers more than one way to run (inner#2082): the user's choice picks the model and the results,
 * and every reader of either goes through `modelRunOf`.
 */

import { describe, it, expect } from "vitest";

import {
  MINI_TOOLS,
  isModelTool,
  miniToolById,
  miniToolRequestMemberSchema,
  modelOf,
  modelRunOf,
  mostOutputsOf,
  outputsOf,
  toolParamKeys,
  type ModelToolSpec,
} from "@shared/mini-tools/index.js";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const SPACE = "00000000-0000-4000-8000-000000000002";
const ids = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}`);

const TWO = { model: "vocal-remover", outputs: [{ modality: "audio", namePrefix: "VOCALS" }, { modality: "audio", namePrefix: "INSTRUMENTAL" }] } as const;
const THREE = {
  model: "stem-model",
  outputs: [
    { modality: "audio", namePrefix: "SPEECH", track: "speaker" },
    { modality: "audio", namePrefix: "EFFECTS", track: "sfx" },
    { modality: "audio", namePrefix: "MUSIC", track: "music" },
  ],
} as const;

const split: ModelToolSpec = {
  id: "audio.split-test",
  source: "audio",
  labelKey: "x",
  guide: "x",
  icon: "Scissors",
  slots: [],
  sourceParam: "audio",
  sourceMany: false,
  run: { kind: "model", model: TWO.model },
  outputs: TWO.outputs,
  params: [],
  variant: {
    key: "split",
    default: "vocals",
    options: [
      { value: "vocals", label: "Vocals / Instrumental", ...TWO },
      { value: "stems", label: "Speech / Effects / Music", ...THREE },
    ],
  },
};

const plain: ModelToolSpec = { ...split, id: "audio.plain-test", variant: undefined };

describe("a model tool's run for the chosen way", () => {
  it("is the pinned model and outputs on a tool with no choice", () => {
    expect(modelRunOf(plain, { split: "stems" })).toEqual({ model: TWO.model, outputs: TWO.outputs });
  });

  it("is the chosen option's model and outputs, and the default's when nothing is chosen", () => {
    expect(modelRunOf(split, { split: "stems" })).toEqual({ model: THREE.model, outputs: THREE.outputs });
    expect(modelRunOf(split, {})).toEqual({ model: TWO.model, outputs: TWO.outputs });
    expect(modelOf(split, { split: "stems" })).toBe(THREE.model);
    expect(outputsOf(split, { split: "stems" })).toEqual(THREE.outputs);
  });

  it("bounds a run by the option with the most results", () => {
    expect(mostOutputsOf(split)).toBe(3);
  });

  it("takes the choice as one of the tool's params", () => {
    expect(toolParamKeys(split)).toContain("split");
  });
});

describe("a request for a tool with a choice", () => {
  const body = (split: unknown, n: number): unknown => ({
    tool: "audio.split-test",
    project_id: PROJECT,
    space_id: SPACE,
    node_ids: ids(n),
    source: { url: "https://example.com/a.mp3" },
    params: split === undefined ? {} : { split },
    slots: {},
  });
  const schema = miniToolRequestMemberSchema(split);

  it("numbers its result nodes by the chosen option", () => {
    expect(schema.safeParse(body("stems", 3)).success).toBe(true);
    expect(schema.safeParse(body("stems", 2)).success).toBe(false);
    expect(schema.safeParse(body(undefined, 2)).success).toBe(true);
  });

  it("refuses a choice the tool does not offer", () => {
    expect(schema.safeParse(body("karaoke", 2)).success).toBe(false);
  });
});

describe("the registry's tools with a choice", () => {
  it("states each tool's own model and results as its default option's", () => {
    for (const tool of MINI_TOOLS.filter(isModelTool)) {
      if (tool.variant === undefined) continue;
      const fallback = tool.variant.options.find((option) => option.value === tool.variant!.default);
      expect(fallback, tool.id).toBeDefined();
      expect({ model: tool.run.model, outputs: tool.outputs }, tool.id).toEqual({ model: fallback!.model, outputs: fallback!.outputs });
    }
  });

  it("splits a track into voice and backing, or into speech, effects and music matched by track", () => {
    const tool = miniToolById("audio.separate") as ModelToolSpec;
    expect(modelRunOf(tool, {})).toEqual({
      model: "vocal-remover",
      outputs: [{ modality: "audio", namePrefix: "VOCALS" }, { modality: "audio", namePrefix: "INSTRUMENTAL" }],
    });
    expect(modelRunOf(tool, { [tool.variant!.key]: "stems" })).toEqual({
      model: "seed-audio-1.5-stem-separation",
      outputs: [
        { modality: "audio", namePrefix: "SPEECH", track: "speaker" },
        { modality: "audio", namePrefix: "EFFECTS", track: "sfx" },
        { modality: "audio", namePrefix: "MUSIC", track: "bgm" },
      ],
    });
  });

  it("translates a video into a new video node, its language and glossary set in the panel", () => {
    const tool = miniToolById("video.translate") as ModelToolSpec;
    expect(tool.run.model).toBe("seed-audio-1.5-video-dubbing");
    expect(tool.outputs).toEqual([{ modality: "video", namePrefix: "DUB" }]);
    expect(tool.params).toEqual([{ key: "language", display: "languages" }, { key: "glossaries" }]);
    expect(tool.sourceParam).toBe("video");
  });
});
