// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposed generation may say how many results its run makes (inner#2037,
 * design 4.4): `outputCount`, one of the counts the panel offers (1, 2, 4) on
 * a picture, video, music or sound-effect run; a speech run makes one.
 * Anything else is refused the way a value the panel does not offer is.
 * The guide tells the Agent where the count control sits.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasProposalSchema, t, type CanvasProposal, type ProposalNode } from "@breatic/shared";
import type * as Shared from "@breatic/shared";

import { checkProposal } from "@domain/agent/tools/propose-canvas-action.js";
import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import {
  directProviderKeyNames,
  restoreProcessEnv,
  useEnvWithKeys,
} from "@domain/model-catalog/__tests__/catalog-env.js";

/** Every message id the guide asked `t` for while rendering. */
const rendered = new Set<string>();

vi.mock("@breatic/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof Shared>();
  return {
    ...shared,
    t: (id: string, values?: Record<string, unknown>): string => {
      rendered.add(id);
      return shared.t(id, values as Parameters<typeof shared.t>[1]);
    },
  };
});

beforeEach(() => {
  restoreProcessEnv();
  useEnvWithKeys(directProviderKeyNames());
});

afterAll(() => {
  restoreProcessEnv();
});

const KLING = "kling-v4.0-text-to-video";

/**
 * A lone text-to-video generation on Kling.
 * @param node - What to put on the node beside its role and type.
 * @returns The proposal.
 */
function alone(node: Partial<ProposalNode> & { outputCount?: unknown }): CanvasProposal {
  return {
    nodes: [
      { role: "generate", type: "video", name: "The clip", mode: "t2v", model: KLING, params: { duration: 5 }, prompt: [{ text: "a paper boat" }], ...node },
    ],
    edges: [],
    modelNote: "",
    rationale: "",
    groupName: "Clip",
  };
}

describe("a proposed generation's output count", () => {
  it("is kept by the proposal's shape", () => {
    const parsed = canvasProposalSchema.parse(alone({ outputCount: 4 }));
    expect((parsed.nodes[0] as { outputCount?: unknown }).outputCount).toBe(4);
  });

  it("takes 1, 2 and 4 and refuses any other count, naming the field and the counts on offer", () => {
    for (const count of [1, 2, 4]) expect(checkProposal(alone({ outputCount: count }))).toEqual({ ok: true });
    for (const count of [0, 3, 8, 2.5]) {
      expect(checkProposal(alone({ outputCount: count }))).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/outputCount[\s\S]*\b1\b[\s\S]*\b2\b[\s\S]*\b4\b/),
      });
    }
  });
});

/**
 * A lone generation on a sound node.
 * @param mode - Its mode.
 * @param model - Its model.
 * @param outputCount - Its count.
 * @returns The proposal.
 */
function sound(mode: string, model: string, outputCount: number): CanvasProposal {
  return {
    nodes: [{ role: "generate", type: "audio", name: "The sound", mode, model, prompt: [{ text: "rain on a tin roof" }], outputCount }],
    edges: [],
    modelNote: "",
    rationale: "",
    groupName: "Sound",
  };
}

describe("a proposed sound generation's output count", () => {
  it("takes 1, 2 and 4 on a sound-effect run", () => {
    for (const count of [1, 2, 4]) expect(checkProposal(sound("sfx", "sfx-1.6-text-to-audio", count))).toEqual({ ok: true });
  });

  it("takes only 1 on a speech run, naming the count on offer", () => {
    expect(checkProposal(sound("tts", "realtime-tts-2", 1))).toEqual({ ok: true });
    expect(checkProposal(sound("tts", "realtime-tts-2", 2))).toMatchObject({ ok: false, reason: expect.stringMatching(/outputCount 2[\s\S]*takes 1\b/) });
  });
});

describe("the product guide on the count", () => {
  it("says the sound panel offers the count on music and sound effects, and not on speech", () => {
    const guide = renderProductGuide();
    expect(guide).toMatch(/In a picture, video, music or sound-effect panel's bottom row/);
    // Modes are named as the panel names them (inner#2384).
    expect(guide).toContain(`"${t("canvas.generatePanel.mode.tts")}" and "${t("canvas.generatePanel.mode.voice_clone")}" make one result each run`);
  });


  it("quotes the result row's split tip", () => {
    rendered.clear();
    renderProductGuide();
    expect(rendered.has("canvas.resultStrip.split")).toBe(true);
  });
});
