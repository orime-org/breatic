// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import { getSceneConfig, sceneConfigSchema } from "@core/config/scene.js";

const IMPORT_DEFAULTS = {
  max_input_bytes: 67108864,
  max_expanded_bytes: 268435456,
  max_artifact_bytes: 268435456,
  max_files: 4096,
  max_entry_json_bytes: 4194304,
  decoder_worker_limit: 1,
  max_texture_edge: 8192,
  max_texture_bytes: 268435456,
  max_picture_header_bytes: 67108864,
  progress_publish_ms: 1000,
};
const IMPORT_FIELDS = Object.keys(IMPORT_DEFAULTS) as (keyof typeof IMPORT_DEFAULTS)[];
const CAPTURE_DEFAULTS = { long_edge_px: 2048, min_frame_px: 120, canvas_sync_timeout_ms: 10000 };
const CAPTURE_FIELDS = Object.keys(CAPTURE_DEFAULTS) as (keyof typeof CAPTURE_DEFAULTS)[];
const MODEL_SCRIPT_DEFAULTS = { timeout_ms: 60000 };
const DIRECTOR_DEFAULTS = { monitor_refresh_ms: 200, max_lights: 16, wheel_commit_ms: 400, shadow_map_px: 2048, point_shadow_map_px: 512, shadow_ground_reach: 3 };
const DIRECTOR_BIAS_DEFAULTS = { shadow_bias: -0.0005, shadow_normal_bias: 0.02, point_shadow_bias: -0.002, point_shadow_normal_bias: 0.02 };
const DIRECTOR_FIELDS = Object.keys(DIRECTOR_DEFAULTS) as (keyof typeof DIRECTOR_DEFAULTS)[];

describe("3D scene runtime configuration", () => {
  it("loads the shipped uniform-scale sensitivity and caches a frozen value", () => {
    const config = getSceneConfig();
    expect(config).toEqual({ scale_sensitivity: 0.01, import: IMPORT_DEFAULTS, capture: CAPTURE_DEFAULTS, model_script: MODEL_SCRIPT_DEFAULTS, director: { ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS } });
    expect(getSceneConfig()).toBe(config);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("uses the approved default when the YAML field is absent", () => {
    expect(sceneConfigSchema.parse({})).toEqual({ scale_sensitivity: 0.01, import: IMPORT_DEFAULTS, capture: CAPTURE_DEFAULTS, model_script: MODEL_SCRIPT_DEFAULTS, director: { ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS } });
  });

  it.each([0.001, 0.01, 0.1, 1])("accepts a positive sensitivity of %s", (value) => {
    expect(sceneConfigSchema.parse({ scale_sensitivity: value })).toEqual({ scale_sensitivity: value, import: IMPORT_DEFAULTS, capture: CAPTURE_DEFAULTS, model_script: MODEL_SCRIPT_DEFAULTS, director: { ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS } });
  });

  it.each([0, -0.01, NaN, Infinity, -Infinity, "0.01", null])(
    "rejects a non-positive or non-finite sensitivity of %s",
    (value) => {
      expect(() => sceneConfigSchema.parse({ scale_sensitivity: value })).toThrow();
    },
  );
});

describe("scene model import budgets", () => {
  it("uses the same approved defaults for an omitted or empty import section", () => {
    expect(sceneConfigSchema.parse({}).import).toEqual(IMPORT_DEFAULTS);
    expect(sceneConfigSchema.parse({ import: {} }).import).toEqual(IMPORT_DEFAULTS);
  });

  it("preserves every configured budget and the scale sensitivity", () => {
    const configured = {
      max_input_bytes: 33554432,
      max_expanded_bytes: 134217728,
      max_artifact_bytes: 150994944,
      max_files: 2048,
      max_entry_json_bytes: 2097152,
      decoder_worker_limit: 2,
      max_texture_edge: 4096,
      max_texture_bytes: 100663296,
      max_picture_header_bytes: 33554432,
      progress_publish_ms: 500,
    };

    expect(sceneConfigSchema.parse({ scale_sensitivity: 0.025, import: configured })).toEqual({
      scale_sensitivity: 0.025, import: configured, capture: CAPTURE_DEFAULTS, model_script: MODEL_SCRIPT_DEFAULTS, director: { ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS },
    });
  });

  it.each(IMPORT_FIELDS)("overrides %s while retaining the other defaults", (field) => {
    expect(sceneConfigSchema.parse({ import: { [field]: 7 } }).import).toEqual({
      ...IMPORT_DEFAULTS, [field]: 7,
    });
  });

  it.each(IMPORT_FIELDS)("rejects invalid values for %s", (field) => {
    for (const value of [0, -1, 0.5, NaN, Infinity, -Infinity, "1", null, false, [], {}]) {
      const result = sceneConfigSchema.safeParse({ import: { [field]: value } });

      expect(result.success, `Invalid ${field} was accepted: ${String(value)}`).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(["import", field]);
    }
  });

  it.each([
    { label: "null", value: null },
    { label: "an array", value: [] },
    { label: "a string", value: "import" },
    { label: "a boolean", value: false },
    { label: "a number", value: 1 },
  ])("rejects an import section written as $label", ({ value }) => {
    expect(sceneConfigSchema.safeParse({ import: value }).success).toBe(false);
  });
});

describe("viewfinder capture parameters (#1411)", () => {
  it("uses the approved defaults for an omitted or empty capture section", () => {
    expect(sceneConfigSchema.parse({}).capture).toEqual(CAPTURE_DEFAULTS);
    expect(sceneConfigSchema.parse({ capture: {} }).capture).toEqual(CAPTURE_DEFAULTS);
  });

  it.each(CAPTURE_FIELDS)("overrides %s while retaining the other defaults", (field) => {
    expect(sceneConfigSchema.parse({ capture: { [field]: 9 } }).capture).toEqual({ ...CAPTURE_DEFAULTS, [field]: 9 });
  });

  it.each(CAPTURE_FIELDS)("rejects invalid values for %s", (field) => {
    for (const value of [0, -1, 0.5, NaN, Infinity, "1", null, false]) {
      const result = sceneConfigSchema.safeParse({ capture: { [field]: value } });

      expect(result.success, `Invalid ${field} was accepted: ${String(value)}`).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(["capture", field]);
    }
  });
});

describe("director console parameters (inner#1694)", () => {
  it("uses the approved defaults for an omitted or empty director section", () => {
    expect(sceneConfigSchema.parse({}).director).toEqual({ ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS });
    expect(sceneConfigSchema.parse({ director: {} }).director).toEqual({ ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS });
  });

  it.each(DIRECTOR_FIELDS)("overrides %s while retaining the other defaults", (field) => {
    expect(sceneConfigSchema.parse({ director: { [field]: 9 } }).director).toEqual({ ...DIRECTOR_DEFAULTS, ...DIRECTOR_BIAS_DEFAULTS, [field]: 9 });
  });

  it.each(DIRECTOR_FIELDS)("rejects invalid values for %s", (field) => {
    for (const value of [0, -1, NaN, Infinity, "1", null, false]) {
      const result = sceneConfigSchema.safeParse({ director: { [field]: value } });

      expect(result.success, `Invalid ${field} was accepted: ${String(value)}`).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(["director", field]);
    }
  });
});

describe("director shadow offsets (inner#1694 design 3.6)", () => {
  it.each(Object.keys(DIRECTOR_BIAS_DEFAULTS))("accepts a finite %s of either sign and rejects a non-number", (field) => {
    expect(sceneConfigSchema.parse({ director: { [field]: -0.01 } }).director).toMatchObject({ [field]: -0.01 });
    expect(sceneConfigSchema.parse({ director: { [field]: 0.05 } }).director).toMatchObject({ [field]: 0.05 });
    for (const value of [NaN, Infinity, "1", null, false]) expect(sceneConfigSchema.safeParse({ director: { [field]: value } }).success).toBe(false);
  });
});
