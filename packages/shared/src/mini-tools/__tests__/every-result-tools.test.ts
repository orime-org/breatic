// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from "vitest";

import {
  isModelTool,
  miniToolById,
  miniToolEstimateInput,
  miniToolPrompt,
  miniToolRequestSchema,
  modelOf,
  outputsOf,
  toolParamKeys,
  type ModelToolSpec,
} from "@shared/mini-tools/index.js";

const SOURCE = "https://cdn.example.com/a.png";

/**
 * The model tool with this id.
 * @param id - The tool id.
 * @returns The tool.
 * @throws {Error} When the id is no model tool.
 */
function modelTool(id: string): ModelToolSpec {
  const spec = miniToolById(id);
  if (spec === undefined || !isModelTool(spec)) throw new Error(`${id} is no model tool`);
  return spec;
}

// inner#2467 design §3 and §4: two picture tools whose one result node takes every picture the model answers.
describe("tools whose one node takes every result", () => {
  it("pins each to its model and makes one node that takes every picture", () => {
    const rows = ["image.layers", "image.series"].map((id) => {
      const tool = modelTool(id);
      return [id, modelOf(tool), outputsOf(tool, { max_images: 9 })];
    });
    expect(rows).toEqual([
      ["image.layers", "seedream-v5.5-layer-decomposition", [{ modality: "image", namePrefix: "LAYERS", every: true }]],
      ["image.series", "seedream-v5.0-lite-edit-sequential", [{ modality: "image", namePrefix: "SERIES", every: true }]],
    ]);
  });

  it("runs the layer tool with no prompt, and asks for the size and how many pictures at most", () => {
    const layers = modelTool("image.layers");
    expect(toolParamKeys(layers)).toEqual(["max_images", "resolution"]);
    expect(layers.slots).toEqual([]);
    expect(layers.prompt).toBeDefined();
    expect(miniToolPrompt(layers, "  ")).toBe("");
    expect(layers.prompt?.defaultText).toBe("");
  });

  it("needs a prompt on the group edit, whose reference pictures are optional", () => {
    const series = modelTool("image.series");
    expect(series.prompt).toBeDefined();
    expect(series.prompt?.defaultText).toBeUndefined();
    expect(series.slots).toEqual([expect.objectContaining({ key: "references", param: "reference_images", accepts: "image", many: true })]);
    expect(series.slots[0]?.required).toBeUndefined();
    expect(toolParamKeys(series)).toEqual(["max_images", "aspect_ratio", "resolution"]);
  });

  it("has the group edit's count share its cap with the references", () => {
    const count = modelTool("image.series").params.find((param) => param.key === "max_images");
    expect(count?.sharesCap).toBe("references");
  });

  it("lays the group edit's nine ratios in three columns", () => {
    expect(modelTool("image.series").params.find((param) => param.key === "aspect_ratio")?.display).toBe("thirds");
  });

  it("takes the ratio from the source unless the user picks one, so the request may carry it", () => {
    const series = modelTool("image.series");
    expect(series.sourceAspectParam).toBe("aspect_ratio");
    const base = {
      project_id: "00000000-0000-4000-8000-000000000001",
      space_id: "00000000-0000-4000-8000-000000000002",
      node_ids: ["00000000-0000-4000-8000-000000000003"],
      source: { url: SOURCE },
    };
    const parsed = miniToolRequestSchema.safeParse({
      ...base, tool: "image.series", prompt: "four seasons", slots: { references: [{ url: SOURCE }] },
      params: { max_images: 4, aspect_ratio: "16:9", resolution: "2k" },
    });
    expect(parsed.success).toBe(true);
  });

  it("prices the source and the references as two lists, so the source stays first once they are joined", () => {
    const references = ["https://cdn.example.com/r1.png", "https://cdn.example.com/r2.png"];
    const input = miniToolEstimateInput(modelTool("image.series"), {
      params: { max_images: 4 }, prompt: "four seasons", source: { url: SOURCE }, slots: { references: references.map((url) => ({ url })) },
    });
    expect(input.params).toMatchObject({ images: [SOURCE], reference_images: references, max_images: 4 });
  });
});
