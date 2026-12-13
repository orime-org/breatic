// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A 3D generation refused for a text setting written too short (inner#1825):
 * the sentence names the setting the way the dialog's control does.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";

const { planSceneGeneration, servability, resolveProjectImageInputs, inputRefusalFor } = vi.hoisted(() => ({
  planSceneGeneration: vi.fn(),
  servability: vi.fn(),
  resolveProjectImageInputs: vi.fn(),
  inputRefusalFor: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@breatic/domain", async () => ({
  // The refusal sentences are domain's, and real: what this suite reads is the sentence the user gets.
  ...(await import("../../../../../domain/src/model-catalog/run-refusals.js")),
  estimateTaskCredits: vi.fn(),
  planSceneGeneration,
  resolveProjectImageInputs,
  sceneTaskService: {},
  servability,
  llmServability: vi.fn(),
  inputRefusalFor,
}));

import { resetLocales, setLocale, setLocaleMessages } from "@breatic/shared";

import { checkSubmission } from "@server/modules/asset/scene-generation.service.js";

afterEach(() => {
  resetLocales();
  vi.clearAllMocks();
});

/** The English catalog, as the server reads it. */
const EN = (): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../../locales/en.json"), "utf8")) as Record<string, unknown>;

describe("checkSubmission", () => {
  it("names a text setting emptied below its least length by its control's label, not its param name", async () => {
    setLocaleMessages("en", JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../../locales/en.json"), "utf8")) as Record<string, unknown>);
    setLocale("en");
    planSceneGeneration.mockReturnValue({
      ok: false,
      problem: { kind: "violation", violation: { param: "negative_prompt", rule: "min_length", length: 0, min: 1 } },
    });

    const refused = await checkSubmission("p", { mode: "t23d", model: "m", prompt: "a chair", params: {} } as never).catch((error: unknown) => error);

    const label = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../../locales/en.json"), "utf8")).canvas.generatePanel.param.negative_prompt as string;
    expect(String((refused as Error).message)).toBe(`Fill in ${label} first`);
    expect(String((refused as Error).message)).not.toContain("negative_prompt");
  });

  it("refuses a model no upstream here can serve before anything is held, naming the variables it needs", async () => {
    setLocaleMessages("en", EN());
    setLocale("en");
    planSceneGeneration.mockReturnValue({
      ok: true,
      entry: { name: "tripo-h3.1-t23d", display_name: "Tripo H3.1" },
      params: {},
      prompt: "a chair",
      imageParam: null,
    });
    servability.mockReturnValue({ servable: false, reason: "unconfigured", envVars: ["TRIPO_API_KEY", "WAVESPEED_API_KEY"] });

    const refused = await checkSubmission("p", { mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a chair", params: {} } as never)
      .catch((error: unknown) => error);

    expect(servability).toHaveBeenCalledWith("tripo-h3.1-t23d", undefined, undefined);
    expect(refused).toMatchObject({ statusCode: 503, message: "Tripo H3.1 is not set up on this deployment: it needs TRIPO_API_KEY, WAVESPEED_API_KEY." });
    expect(resolveProjectImageInputs).not.toHaveBeenCalled();
  });

  it("refuses a run no upstream here takes before anything is held, naming the limit (#1521)", async () => {
    setLocaleMessages("en", EN());
    setLocale("en");
    planSceneGeneration.mockReturnValue({ ok: true, entry: { name: "tripo-h3.1-t23d", display_name: "Tripo H3.1" }, params: { face_limit: 10 }, prompt: "a chair", imageParam: null });
    servability.mockReturnValue({ servable: true });
    inputRefusalFor.mockResolvedValue({ reason: "Tripo prompt up to 1024", limit: { field: "prompt", measure: "characters", max: 1024 } });

    const refused = await checkSubmission("p", { mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a chair", params: {} } as never)
      .catch((error: unknown) => error);

    expect(inputRefusalFor).toHaveBeenCalledWith("tripo-h3.1-t23d", { params: { face_limit: 10 }, prompt: "a chair" }, undefined, undefined);
    expect(refused).toMatchObject({ statusCode: 422, message: "Tripo H3.1 takes at most 1,024 characters in the text." });
    expect(resolveProjectImageInputs).not.toHaveBeenCalled();
  });
});

describe("a model that does not serve the mode (inner#2384)", () => {
  it("names the mode the way the dialog shows it", async () => {
    const zh = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../../locales/zh-CN.json"), "utf8")) as { canvas: { generatePanel: { mode: Record<string, string> } } };
    setLocaleMessages("zh-CN", zh as unknown as Record<string, unknown>);
    setLocale("zh-CN");
    planSceneGeneration.mockReturnValue({ ok: false, problem: { kind: "model", model: "m", mode: "t23d" } });

    const refused = await checkSubmission("p", { mode: "t23d", model: "m", prompt: "a chair", params: {} } as never).catch((error: unknown) => error);

    expect(String((refused as Error).message)).toContain(zh.canvas.generatePanel.mode["t23d"] ?? "missing");
    expect(String((refused as Error).message)).not.toContain("t23d");
  });
});

