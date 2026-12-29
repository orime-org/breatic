// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from "vitest";

import {
  isModelTool,
  lengthLimitOf,
  miniToolById,
  miniToolEstimateInput,
  miniToolPrompt,
  miniToolRequestSchema,
  modelOf,
  noteKeyOf,
  outputsOf,
  paramsOf,
  placeholderKeyOf,
  promptOf,
  resultWithinCap,
  sourceFrameAllowed,
  toolParamKeys,
  type ModelToolSpec,
} from "@shared/mini-tools/index.js";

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

// inner#2441 design §5: three new tools, each pinned to one model and making one result.
describe("batch-seven tools", () => {
  it("pins each new tool to its model, prefix and one result of its medium", () => {
    const rows = ["image.extract", "video.restore", "video.replace"].map((id) => {
      const tool = modelTool(id);
      return [id, modelOf(tool), outputsOf(tool, {}).map((o) => [o.modality, o.namePrefix])];
    });
    expect(rows).toEqual([
      ["image.extract", "bria-extract-object", [["image", "EXTRACT"]]],
      ["video.restore", "video-restorer", [["video", "RESTORE"]]],
      ["video.replace", "p-video-replace", [["video", "REPLACE"]]],
    ]);
  });

  it("asks the extract tool for the thing to cut out, sending nothing when the box is left empty", () => {
    const extract = modelTool("image.extract");
    expect(extract.prompt).toBeDefined();
    expect(miniToolPrompt(extract, "   ")).toBe("");
    expect(toolParamKeys(extract)).toEqual(["force_background_removal", "autocrop"]);
  });

  it("takes one to three character pictures on the replace tool, required", () => {
    const replace = modelTool("video.replace");
    expect(replace.slots).toEqual([expect.objectContaining({ param: "images", accepts: "image", many: true, required: true })]);
    expect(toolParamKeys(replace)).toEqual(["resolution", "fps", "save_audio"]);
    expect(replace.prompt).toBeDefined();
  });

  it("lets the restore tool pick a mode and an output size, with an optional scene line", () => {
    const restore = modelTool("video.restore");
    expect(toolParamKeys(restore)).toEqual(["repair", "target_resolution"]);
    expect(restore.prompt).toBeDefined();
  });
});

// inner#2441 design §4: the upscalers become ways to run, each with its own settings.
describe("upscale ways", () => {
  it("runs the image upscaler as detail by default, or natural or lossless", () => {
    const upscale = modelTool("image.upscale");
    expect(upscale.variant?.key).toBe("method");
    expect(upscale.variant?.default).toBe("detail");
    expect(upscale.variant?.options.map((o) => [o.value, o.model])).toEqual([
      ["detail", "pro-upscaler"],
      ["natural", "clarity-flux-upscaler"],
      ["lossless", "bria-increase-resolution"],
    ]);
    for (const way of ["detail", "natural", "lossless"]) {
      expect(outputsOf(upscale, { method: way }).map((o) => [o.modality, o.namePrefix])).toEqual([["image", "UPSCALE"]]);
    }
  });

  it("runs the video upscaler as standard by default, or degraded or creative", () => {
    const upscale = modelTool("video.upscale");
    expect(upscale.variant?.key).toBe("method");
    expect(upscale.variant?.default).toBe("standard");
    expect(upscale.variant?.options.map((o) => [o.value, o.model])).toEqual([
      ["standard", "seedvr2-video"],
      ["degraded", "flashvsr"],
      ["creative", "flux-3-video-upscale"],
    ]);
  });

  it("exposes the chosen way's own settings, the default way's when none is chosen", () => {
    const image = modelTool("image.upscale");
    expect(paramsOf(image, {}).map((p) => p.key)).toEqual(["target_megapixels", "creativity"]);
    expect(paramsOf(image, { method: "natural" }).map((p) => p.key)).toEqual(["target_megapixels", "creativity"]);
    expect(paramsOf(image, { method: "lossless" }).map((p) => p.key)).toEqual(["desired_increase", "preserve_alpha"]);
    expect(toolParamKeys(image, { method: "lossless" })).toEqual(["desired_increase", "preserve_alpha", "method"]);
    const video = modelTool("video.upscale");
    expect(toolParamKeys(video, { method: "creative" })).toEqual(["upscale_factor", "creativity", "method"]);
    expect(toolParamKeys(video, { method: "degraded" })).toEqual(["target_resolution", "method"]);
  });

  it("says under the settings what each image way does, and nothing under the video ways", () => {
    const image = modelTool("image.upscale");
    expect(noteKeyOf(image, {})).toBe("canvas.miniTool.image.upscale.note.detail");
    expect(noteKeyOf(image, { method: "lossless" })).toBe("canvas.miniTool.image.upscale.note.lossless");
    expect(noteKeyOf(modelTool("video.upscale"), { method: "creative" })).toBeUndefined();
  });

  it("offers the 2K, 4K and 8K sizes on both megapixel ways", () => {
    const image = modelTool("image.upscale");
    for (const way of ["detail", "natural"]) {
      const target = paramsOf(image, { method: way }).find((p) => p.key === "target_megapixels");
      expect(target?.sizeTiers?.map((tier) => tier.label)).toEqual(["2K", "4K", "8K"]);
    }
  });

  it("asks only the creative video way for a prompt", () => {
    const video = modelTool("video.upscale");
    expect(promptOf(video, { method: "standard" })).toBeUndefined();
    expect(promptOf(video, { method: "degraded" })).toBeUndefined();
    expect(promptOf(video, { method: "creative" })).toBeDefined();
    expect(promptOf(video, {})).toBeUndefined();
  });

  it("lists the restore repairs one to a row, as their names are long", () => {
    expect(paramsOf(modelTool("video.restore"), {}).find((p) => p.key === "repair")?.display).toBe("stack");
  });

  it("hints at the period, place and colours only while old film is being restored", () => {
    const restore = modelTool("video.restore");
    const box = promptOf(restore, {});
    expect(box).toBeDefined();
    expect(placeholderKeyOf(box!, { repair: "old_film" })).toBe("canvas.miniTool.video.restore.promptOldFilm");
    expect(placeholderKeyOf(box!, { repair: "deblur" })).toBe("canvas.miniTool.video.restore.prompt");
    expect(placeholderKeyOf(box!, {})).toBe("canvas.miniTool.video.restore.prompt");
  });

  it("prices the creative way with the prompt the user typed", () => {
    const video = modelTool("video.upscale");
    const input = miniToolEstimateInput(video, {
      params: { method: "creative", upscale_factor: 2, creativity: 1 },
      prompt: "sharper  leaves",
      source: { url: "https://cdn.example.com/v.mp4", duration: 12 },
      slots: {},
    });
    expect(input.prompt).toBe("sharper leaves");
    expect(input.params).not.toHaveProperty("method");
  });

  describe("request schema", () => {
    const base = {
      project_id: "00000000-0000-4000-8000-000000000001",
      space_id: "00000000-0000-4000-8000-000000000002",
      node_ids: ["00000000-0000-4000-8000-000000000003"],
      source: { url: "https://cdn.example.com/a.png" },
      slots: {},
    };

    it("takes a lossless run with its own settings", () => {
      const parsed = miniToolRequestSchema.safeParse({
        ...base,
        tool: "image.upscale",
        params: { method: "lossless", desired_increase: 2, preserve_alpha: true },
      });
      expect(parsed.success).toBe(true);
    });

    it("refuses a way the tool does not offer", () => {
      const parsed = miniToolRequestSchema.safeParse({ ...base, tool: "image.upscale", params: { method: "other" } });
      expect(parsed.success).toBe(false);
    });

    it("takes a creative video run with its prompt", () => {
      const parsed = miniToolRequestSchema.safeParse({
        ...base,
        source: { url: "https://cdn.example.com/v.mp4" },
        tool: "video.upscale",
        prompt: "sharper leaves",
        params: { method: "creative", upscale_factor: 2, creativity: 1 },
      });
      expect(parsed.success).toBe(true);
    });
  });
});

// inner#2496: what FLUX.3's upscale takes, checked and told.
describe("a source's limits", () => {
  it("tells a minute as sixty seconds, as the way that takes it is labelled, and longer ones in minutes", () => {
    expect([15, 60, 120, 600].map(lengthLimitOf)).toEqual([
      { amount: 15, unit: "seconds" }, { amount: 60, unit: "seconds" }, { amount: 2, unit: "minutes" }, { amount: 10, unit: "minutes" },
    ]);
  });

  it("holds a frame to the largest one's pixels, whichever way it is turned, and leaves an unknown size to the model", () => {
    const declared = { max_frame: [2560, 1440] as const };
    const sizes = [{ width: 2560, height: 1440 }, { width: 1440, height: 2560 }, { width: 3840, height: 2160 }, { width: 3024, height: 1964 }, {}];
    expect(sizes.map((size) => sourceFrameAllowed(declared, size))).toEqual([true, true, false, false, true]);
    expect(sourceFrameAllowed({}, { width: 7680, height: 4320 })).toBe(true);
  });

  it("caps a listed factor alone: past a range's cap the model itself enlarges by less", () => {
    const size = { width: 1920, height: 1080 };
    expect(resultWithinCap({ max_result_pixels: 13_750_000, values: [2, 4] }, 4, size)).toBe(false);
    expect(resultWithinCap({ max_result_pixels: 13_750_000 }, 5, size)).toBe(true);
  });
});
