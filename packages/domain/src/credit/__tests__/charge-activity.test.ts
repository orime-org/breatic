// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a ledger row says was done, and the name of the model that did it (inner#1680). */

import { readFileSync } from "node:fs";
import { getAgentConfig } from "@breatic/core";
import { RETIRED_MODELS, UNDERSTAND_MODEL } from "@breatic/shared";
import { describe, expect, it } from "vitest";
import { activityOf, CHARGE_DESCRIPTIONS, taskChargeDescription, textToolChargeDescription } from "@domain/credit/charge-activity.js";
import { modelDisplayName } from "@domain/credit/model-display-name.js";
import { getFullModelConfig, MODALITIES } from "@domain/model-catalog/model-catalog.js";

describe("activityOf", () => {
  it("reads back every text the services write", () => {
    expect(activityOf(CHARGE_DESCRIPTIONS.agentChat)).toBe("agent_chat");
    expect(activityOf(CHARGE_DESCRIPTIONS.memory)).toBe("memory");
    expect(activityOf(CHARGE_DESCRIPTIONS.promptRewrite)).toBe("prompt_rewrite");
    expect(activityOf(CHARGE_DESCRIPTIONS.webAnimation)).toBe("motion");
    expect(activityOf(CHARGE_DESCRIPTIONS.videoMiniTool, "video")).toBe("video_tool");
    expect(activityOf(textToolChargeDescription("translate"))).toBe("text_tool");
    expect(["image", "video", "audio", "tts", "three_d", "understand"].map((type) => activityOf(taskChargeDescription(type)))).toEqual([
      "image_generation", "video_generation", "audio_generation", "audio_generation", "three_d_generation", "understand",
    ]);
  });

  it("calls a run a mini-tool's when its task is one, and extracting frames a video tool", () => {
    expect(["image", "video", "audio"].map((type) => activityOf(taskChargeDescription(type), type))).toEqual(["image_tool", "video_tool", "audio_tool"]);
    expect(activityOf(CHARGE_DESCRIPTIONS.videoMiniTool, "image")).toBe("video_tool");
  });

  it("says nothing about a text it does not know", () => {
    for (const description of [null, "", "Task: ", "Task: hologram", "constructor", "toString", "something else"]) expect(activityOf(description)).toBeNull();
  });

  it("keeps the texts rows were written with, which are stored", () => {
    expect(CHARGE_DESCRIPTIONS).toEqual({
      agentChat: "Agent chat", memory: "Memory consolidation", promptRewrite: "Task: prompt rewrite", videoMiniTool: "Video mini-tool", webAnimation: "timeline_web_animation",
    });
  });
});

describe("modelDisplayName", () => {
  it("names every model of the catalog, and every one it retired", () => {
    const catalog = MODALITIES.flatMap((modality) => getFullModelConfig(modality).models);
    expect(catalog.length).toBeGreaterThan(20);
    const unnamed = [...catalog.map((m) => m.name), ...Object.keys(RETIRED_MODELS)].filter((id) => [null, id].includes(modelDisplayName(id)));
    expect(unnamed).toEqual([]);
  });

  it("names every language model a charge can carry now", () => {
    const config = getAgentConfig();
    const read = (path: string): string => readFileSync(new URL(`../../../../../${path}`, import.meta.url), "utf8");
    const inFiles = ["config/text-tools.yaml", "config/timeline.yaml", "packages/worker/src/handlers/prompt-rewrite.ts"].flatMap((path) => {
      const ids = [...read(path).matchAll(/(?:model: |REWRITE_MODEL = ")([a-z0-9-]+\/[a-z0-9.-]+)/g)].map((m) => m[1]!);
      expect(ids.length, path).toBeGreaterThan(0);
      return ids;
    });
    for (const id of [...config.chat_models.map((m) => m.id), config.consolidation_model, UNDERSTAND_MODEL.id, ...inFiles]) expect(modelDisplayName(id), id).toEqual(expect.any(String));
  });

  it("has no name for an id it does not know", () => {
    for (const id of [null, "", "nobody/knows-this", "constructor", "__proto__"]) expect(modelDisplayName(id)).toBeNull();
  });
});
