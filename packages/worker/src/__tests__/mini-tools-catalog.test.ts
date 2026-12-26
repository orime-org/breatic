// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mini-tool registry lives in `@breatic/shared`, which cannot read the
 * model yaml; this file checks each model tool against the catalog the
 * worker loads.
 */

import { MINI_TOOLS, isModelTool, modelOf, promptOf, toolFilledParams, toolParamKeys, variantKeyOf, type MiniToolSpec } from "@breatic/shared/mini-tools";
import {
  IMAGE_GENERATION_MODES,
  VIDEO_GENERATION_MODES,
  DEFAULT_LIGHT_ANGLE,
  LIGHT_ANGLE_GRID,
  LIGHT_COLORS,
  LIGHT_INTENSITIES,
  LIGHT_QUALITIES,
} from "@breatic/shared";
import { getMiniToolsConfig, initCore } from "@breatic/core";
import { getFullModelConfig, readProviderConfig } from "@breatic/domain";
import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  initCore({
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL ?? "postgres://localhost:5432/breatic_test",
  });
});

type FullModel = ReturnType<typeof getFullModelConfig>["models"][number];

/**
 * Every model in the catalog, keyed by name.
 * @returns The catalog's models.
 */
function catalog(): Map<string, FullModel> {
  const byName = new Map<string, FullModel>();
  for (const bucket of ["image", "video", "audio"]) {
    for (const model of getFullModelConfig(bucket).models) byName.set(model.name, model);
  }
  return byName;
}

const modelTools = MINI_TOOLS.filter((tool) => tool.run.kind === "model");

/**
 * Every way a tool runs: its one pinned model, or each of its ways with the params that pick it (inner#2082, inner#2441).
 * @param tool - The tool.
 * @returns The model names, each with the params choosing it.
 */
const waysOf = (tool: MiniToolSpec): { name: string; picked: Record<string, unknown> }[] =>
  isModelTool(tool) && tool.variant !== undefined
    ? tool.variant.options.map((option) => ({ name: option.model, picked: { [tool.variant!.key]: option.value } }))
    : [{ name: modelOf(tool)!, picked: {} }];

/**
 * The params one way of a tool sends its model: every key that way lists but the way itself, which picks the model.
 * @param tool - The tool.
 * @param picked - The params choosing the way.
 * @returns The keys.
 */
const modelParamKeysOf = (tool: MiniToolSpec, picked: Record<string, unknown> = {}): string[] =>
  toolParamKeys(tool, picked).filter((key) => key !== variantKeyOf(tool));

/** One row per tool and way it runs. */
const toolModels = modelTools.flatMap((tool) => waysOf(tool).map(({ name, picked }) => [`${tool.id} on ${name}`, tool, name, picked] as const));
const plannedClaims = {
  "video.remove-bg": ["video", "background_color", "output_container_and_codec", "preserve_audio"],
} as const;
// Erase and expand fill every request field of their model in the worker's step runner (execution design §10.4, §10.5).
// Lip-sync names its one model the same way (inner#2403); that model takes its audio and video from the canvas, so it
// claims no tool field. The segment retake (inner#2262) sends Seedance its panel and canvas fields, so it claims none either.
const modelRunClaims = {
  "video.lip-sync": [],
  "video.retake": [],
  "video.erase": ["video", "mask_video", "copy_audio"],
  "video.expand": ["video", "mask_video", "image", "task", "duration", "size", "num_inference_steps", "guidance_scale", "flow_shift", "context_scale", "seed"],
} as const;
const plannedContainerClasses = {
  "video.extract-frames": "MiniToolContainerStd4",
  "video.split": "MiniToolContainerStd4",
  // Transitions encode and stitch on standard-4; their window chunks run on the GL class (inner#2047 §13.5 GL 容器类 row).
  "video.transitions": "MiniToolContainerStd4",
} as const;

/**
 * The model each erase, expand or lip-sync execution configures under `model.name`.
 * @returns Configured operation-to-model names.
 * @throws {Error} When the execution configuration cannot be loaded.
 */
function modelRunExecutions(): Record<string, string> {
  return Object.fromEntries(Object.entries(getMiniToolsConfig().executions).flatMap(([operation, execution]) =>
    "model" in execution && typeof execution.model === "object" ? [[operation, execution.model.name]] : []));
}

/**
 * Enumerate only model-backed planned executions; the container branch has its own closed-set assertion.
 * @returns Configured operation-to-model names without treating containers as models.
 * @throws {Error} When the execution configuration cannot be loaded.
 */
function plannedModelExecutions(): Record<string, string> {
  return Object.fromEntries(Object.entries(getMiniToolsConfig().executions).flatMap(([operation, execution]) => "model" in execution && typeof execution.model === "string" ? [[operation, execution.model]] : []));
}

describe("model tools against the catalog", () => {
  it("binds every planned execution model to its declared parameter owner", () => {
    const executions = plannedModelExecutions();
    expect(Object.keys(executions).sort()).toEqual(Object.keys(plannedClaims).sort());
    for (const [operation, keys] of Object.entries(plannedClaims)) {
      const tool = MINI_TOOLS.find((candidate) => candidate.id === operation);
      expect(tool?.run.kind).toBe("planned");
      const model = catalog().get(executions[operation]!);
      expect(model?.takes_prompt).toBe(false);
      for (const key of keys) expect(model?.params?.[key]?.fill, `${operation}.${key}`).toBe("tool");
      expect(model?.params?.video?.accepts).toBe("video");
      expect(model?.params?.video?.type === "list").toBe(false);
    }
  });
  it("binds every planned container execution to its declared registry and Std4 class", () => {
    const config = getMiniToolsConfig();
    const executions = Object.entries(config.executions).filter(([, execution]) => !("model" in execution));
    expect(executions.map(([operation]) => operation).sort()).toEqual(Object.keys(plannedContainerClasses).sort());
    for (const [operation, execution] of executions) {
      expect(MINI_TOOLS.find((tool) => tool.id === operation)?.run.kind).toBe("planned");
      expect(execution).toMatchObject({ container_class: plannedContainerClasses[operation as keyof typeof plannedContainerClasses],
        precheck_seconds: expect.any(Number), max_outputs: expect.any(Number) });
    }
    expect(config.executions["video.transitions"]).toMatchObject({ window_container_class: "MiniToolContainerGl", max_outputs: 1 });
    // Lip-sync prepares, composites and stitches on standard-4 (inner#2047).
    expect(config.executions["video.lip-sync"]).toMatchObject({ container_class: "MiniToolContainerStd4" });
    expect(config.classes.MiniToolContainerStd4).toMatchObject({ vcpu: 4, memory_gib: 12 });
    expect(config.classes.MiniToolContainerGl).toMatchObject({ vcpu: 4, memory_gib: 12, render_pixels_per_second: expect.any(Number) });
  });
  it.each(toolModels)(
    "%s names a served model whose params it declares",
    (_id, tool, name, picked) => {
      const model = catalog().get(name);
      expect(model).toBeDefined();
      const params = model!.params ?? {};
      for (const key of toolFilledParams(tool)) expect(Object.keys(params)).toContain(key);
      expect(params[tool.sourceParam]?.type === "list").toBe(tool.sourceMany);
      if (tool.drawing?.kind === "mask") expect(params[tool.drawing.maskParam]?.accepts).toBe("image");
      for (const slot of tool.slots) {
        expect(Object.keys(params)).toContain(slot.param);
        expect(params[slot.param]?.accepts).toBe(slot.accepts);
        if (slot.many) expect(params[slot.param]?.max_items).toBeGreaterThan(0);
      }
      for (const key of modelParamKeysOf(tool, picked)) {
        expect(["tool", "panel"]).toContain(params[key]?.fill ?? "none");
      }
      expect(promptOf(tool, picked) !== undefined).toBe(model!.takes_prompt);
    },
  );

  // inner#2441 design §5: the generation panels offer a model by its mode, so the batch-7 models carry none of theirs.
  it("keeps the batch-7 models out of the generation panels by their modes", () => {
    const generating = new Set<string>([...IMAGE_GENERATION_MODES, ...VIDEO_GENERATION_MODES]);
    const names = ["bria-extract-object", "clarity-flux-upscaler", "bria-increase-resolution", "video-restorer", "flashvsr", "flux-3-video-upscale", "p-video-replace",
      // inner#2467: the two tools whose one node takes every result.
      "seedream-v5.5-layer-decomposition", "seedream-v5.0-lite-edit-sequential"];
    for (const name of names) {
      const model = catalog().get(name);
      expect(model, name).toBeDefined();
      const modes = [model!.mode ?? []].flat();
      expect(modes.filter((mode) => generating.has(mode)), name).toEqual([]);
    }
  });

  // inner#1304: what a tool declares about a catalog param must hold in the catalog.
  it.each(toolModels)(
    "%s declares defaults, layouts and server-filled params the catalog holds",
    (_id, tool, name) => {
      const params = catalog().get(name)!.params ?? {};
      if (!isModelTool(tool)) return;
      for (const param of tool.params) {
        if (param.default === undefined) continue;
        expect(params[param.key]?.values, `${tool.id}.${param.key}`).toContain(param.default);
      }
      if (tool.sourceAspectParam !== undefined) {
        const spec = params[tool.sourceAspectParam];
        // A ratio the user may pick is a setting of the tool's; one only the server fills is offered nowhere (inner#2467).
        expect(spec?.fill).toBe(tool.params.some((param) => param.key === tool.sourceAspectParam) ? "tool" : "none");
        expect(spec?.values).toContain("auto");
        expect(spec?.absent_value).toBe("auto");
      }
    },
  );

  // inner#2467: a setting that shares its cap with a slot counts up to what the slot's own cap leaves it at least one of.
  it("leaves every setting that shares its cap with a slot at least its minimum when the slot is full", () => {
    const sharing = modelTools.flatMap((tool) => (isModelTool(tool) ? tool.params.flatMap((param) => (param.sharesCap === undefined ? [] : [{ tool, key: param.key, shared: param.sharesCap }])) : []));
    expect(sharing.map(({ tool, key }) => `${tool.id}.${key}`)).toEqual(["image.series.max_images"]);
    for (const { tool, key, shared } of sharing) {
      const params = catalog().get(modelOf(tool)!)!.params ?? {};
      const slot = tool.slots.find((each) => each.key === shared)!;
      expect((params[key]?.max ?? 0) - (params[slot.param]?.max_items ?? Infinity)).toBeGreaterThanOrEqual(params[key]?.min ?? Infinity);
    }
  });

  it("draws the light sphere on exactly the light grid, from its reset pose", () => {
    const relight = MINI_TOOLS.find((tool) => tool.id === "image.relight")!;
    const params = catalog().get(modelOf(relight)!)!.params ?? {};
    const sphere = isModelTool(relight) ? relight.params.filter((p) => p.display === "lightAngle").map((p) => p.key) : [];
    expect(sphere).toEqual(["light_azimuth", "light_elevation"]);
    const walk = (key: string): number[] => {
      const spec = params[key]!;
      const steps: number[] = [];
      for (let v = Number(spec.min); v <= Number(spec.max); v += Number(spec.step)) steps.push(v);
      return steps;
    };
    expect(walk("light_azimuth")).toEqual([...LIGHT_ANGLE_GRID.azimuth]);
    expect(walk("light_elevation")).toEqual([...LIGHT_ANGLE_GRID.elevation]);
    expect(params.light_azimuth?.default).toBe(DEFAULT_LIGHT_ANGLE.azimuth);
    expect(params.light_elevation?.default).toBe(DEFAULT_LIGHT_ANGLE.elevation);
    for (const key of ["light_azimuth", "light_elevation"]) {
      expect(Object.keys(params[key]?.value_labels ?? {}).map(Number).sort((a, b) => a - b), key).toEqual(walk(key));
    }
  });

  it("has a phrase for every light colour, intensity and quality the catalog offers", () => {
    const params = catalog().get("nano-banana-2-relight")!.params ?? {};
    const offered = (key: string): unknown[] => (params[key]?.values ?? []).filter((v) => v !== "auto");
    expect(offered("light_color")).toEqual([...Object.keys(LIGHT_COLORS), "custom"]);
    expect(params.light_color_hex).toMatchObject({ type: "text", fill: "tool" });
    expect(offered("light_intensity")).toEqual(Object.keys(LIGHT_INTENSITIES));
    expect(offered("light_quality")).toEqual(Object.keys(LIGHT_QUALITIES));
  });
  it("leaves no fill: tool param unclaimed", () => {
    const claimed = new Set<string>();
    for (const tool of modelTools) {
      for (const { name, picked } of waysOf(tool)) {
        for (const key of [...toolFilledParams(tool), ...modelParamKeysOf(tool, picked)]) claimed.add(`${name}.${key}`);
      }
    }
    const executions = plannedModelExecutions();
    for (const [operation, keys] of Object.entries(plannedClaims)) {
      const name = executions[operation];
      for (const key of keys) claimed.add(`${name}.${key}`);
    }
    const runs = modelRunExecutions();
    expect(Object.keys(runs).sort()).toEqual(Object.keys(modelRunClaims).sort());
    for (const [operation, keys] of Object.entries(modelRunClaims)) for (const key of keys) claimed.add(`${runs[operation]}.${key}`);
    // A model called after another one's run is filled from that run (inner#1696).
    for (const { followed_by: followed } of Object.values(readProviderConfig().media.models)) {
      if (followed === undefined) continue;
      for (const key of ["images", ...Object.keys(followed.params), ...Object.keys(followed.values)]) claimed.add(`${followed.model}.${key}`);
    }
    const unclaimed: string[] = [];
    for (const model of catalog().values()) {
      for (const [key, spec] of Object.entries(model.params ?? {})) {
        if (spec.fill === "tool" && !claimed.has(`${model.name}.${key}`)) {
          unclaimed.push(`${model.name}.${key}`);
        }
      }
    }
    expect(unclaimed).toEqual([]);
  });
});
