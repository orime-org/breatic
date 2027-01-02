// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal whose generation would be sent a file its model does not take (inner#2134) is refused before it is placed,
 * naming the file and the limit, whether the file is material the proposal brings or a node already on the canvas. What
 * the canvas already holds as it stands, and a file that is still to be made, are not held against it.
 */

import type * as coreModule from "@breatic/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadLocales } from "@breatic/core";
import type { ProposalAnswer, ReadCanvas } from "@breatic/shared";

import { restoreProcessEnv, useFullCatalog } from "../../../model-catalog/__tests__/catalog-env.js";

const WIDE = "https://resource.example/wide.mp4";
const FITS = "https://resource.example/fits.mp4";
const SIZES: Record<string, [number, number]> = { "wide.mp4": [8000, 4000], "fits.mp4": [1280, 720] };

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  getStorageAdapter: async () => ({ keyFromUrl: (url: string) => url.replace("https://resource.example/", "") }),
}));
vi.mock("@domain/asset/asset.repo.js", () => ({
  findLiveByStorageKey: async (key: string) => {
    const size = SIZES[key];
    return size === undefined ? null : { width: size[0], height: size[1], sizeBytes: 1_000_000, mimeType: "video/mp4", durationSeconds: 5 };
  },
}));
vi.mock("@domain/asset/material-facts.js", () => ({
  materialFacts: async (_studioId: string, urls: readonly string[]) =>
    new Map(urls.map((url) => [url, { kind: "video", media: { coverUrl: null, width: null, height: null, duration: 5, mimeType: "video/mp4", size: 1_000_000 } }])),
}));

const { makeProposeCanvasAction } = await import("../propose-canvas-action.js");
const { inputSchema } = await import("../proposal-input.js");

const MODEL = "kling-v4.0-reference-to-video";

beforeAll(() => {
  loadLocales();
  useFullCatalog();
}, 60_000);

afterAll(() => {
  restoreProcessEnv();
});

/** A canvas with an uploaded clip over the limit, one within it, a clip a generation made, and a generation that @s the wide one. */
const CANVAS: ReadCanvas = {
  spaceId: "c1",
  spaceName: "Cast",
  nodes: [
    { id: "n-wide", type: "video", name: "Wide", locked: false, content: WIDE, partial: false, cut: [] },
    { id: "n-fits", type: "video", name: "Fits", locked: false, content: FITS, partial: false, cut: [] },
    { id: "n-made", type: "video", name: "Made", locked: false, content: WIDE, generation: { mode: "t2v", model: "kling-v4.0-text-to-video", params: { duration: 5 }, prompt: "A hall.", promptsByMode: { t2v: "A hall." } }, partial: false, cut: [] },
    { id: "n-clip", type: "video", name: "Clip", locked: false, generation: { mode: "ref", model: MODEL, params: { duration: 5 }, prompt: "Like @Wide.", promptsByMode: { ref: "Like @Wide." } }, mentions: { "n-wide": "Wide" }, partial: false, cut: [] },
    { id: "n-lips", type: "video", name: "Lips", locked: false, generation: { mode: "talking_head", model: "infinitetalk-video-to-video", params: {}, slots: { talking_head: { video: { url: WIDE, cover: "https://resource.example/cover.png" }, audio: { url: "https://resource.example/line.mp3" } } } }, partial: false, cut: [] },
    { id: "n-other", type: "video", name: "Other", locked: false, generation: { mode: "ref", model: MODEL, params: { duration: 5 }, prompt: "A hall.", promptsByMode: { ref: "A hall." } }, partial: false, cut: [] },
  ],
  edges: [{ source: "n-wide", target: "n-clip" }],
};

/**
 * The tool's answer to a proposal.
 * @param nodes - Its nodes.
 * @param wired - Whether the first node is wired into the second one's references.
 * @returns The answer.
 */
async function propose(nodes: readonly Record<string, unknown>[], wired = true): Promise<ProposalAnswer> {
  const execute = makeProposeCanvasAction().execute as unknown as (input: unknown, options: unknown) => Promise<ProposalAnswer>;
  const onCanvas = nodes.some((node) => node.existing !== undefined);
  const sent = inputSchema.parse({ ...(onCanvas && { space_id: "c1" }), nodes, edges: wired ? [{ fromIndex: 0, toIndex: 1, into: "pool" }] : [], rationale: "r", groupName: "g" });
  return execute(sent, { toolCallId: "t", messages: [], context: { studioId: "s1", readCanvases: [CANVAS] } });
}

/** A new generation that @s the first node. */
const NEW_CLIP = { role: "generate", type: "video", name: "New clip", mode: "ref", model: MODEL, params: { duration: 5 }, prompt: [{ text: "Move like " }, { ref: 0 }, { text: "." }] };
const REFUSED = { placed: false, reason: expect.stringMatching(/videos.*8000x4000.*4553/s) };

describe("a file the generation's model does not take", () => {
  it("is refused when the proposal brings it as material, naming the file", async () => {
    const answer = await propose([{ role: "source", type: "video", name: "Dance", material: WIDE }, NEW_CLIP]);
    expect(answer).toMatchObject(REFUSED);
    expect(!answer.placed && answer.reason).toContain(WIDE);
    expect(await propose([{ role: "source", type: "video", name: "Dance", material: FITS }, NEW_CLIP])).toMatchObject({ placed: true });
  });

  it("is refused when it is on a node of the canvas, wired into a new generation", async () => {
    expect(await propose([{ role: "source", type: "video", existing: "n-wide" }, NEW_CLIP])).toMatchObject(REFUSED);
    expect(await propose([{ role: "source", type: "video", existing: "n-fits" }, NEW_CLIP])).toMatchObject({ placed: true });
  });

  it("is refused when it is wired into a generation already on the canvas", async () => {
    const other = { role: "generate", type: "video", existing: "n-other", prompt: NEW_CLIP.prompt };
    expect(await propose([{ role: "source", type: "video", existing: "n-wide" }, other])).toMatchObject(REFUSED);
    expect(await propose([{ role: "source", type: "video", existing: "n-fits" }, other])).toMatchObject({ placed: true });
  });

  it("is refused when a slot the generation keeps holds it with its cover, under the model the proposal switches to", async () => {
    const swapped = { role: "generate", type: "video", existing: "n-lips", model: "sync-lipsync-3" };
    expect(await propose([swapped], false)).toMatchObject({ placed: false, reason: expect.stringMatching(/8000x4000/) });
  });

  it("is left to the run where the generation holds it as it stands", async () => {
    expect(await propose([{ role: "generate", type: "video", existing: "n-clip", params: { duration: 6 } }], false)).toMatchObject({ placed: true });
  });

  it("is not held against a node the proposal generates again, whose new file is not made yet", async () => {
    const answer = await propose([{ role: "generate", type: "video", existing: "n-made", rerun: true }, { ...NEW_CLIP, prompt: [...NEW_CLIP.prompt, { slot: { kind: "note", label: "Generate the hall first" } }] }]);
    expect(answer.placed ? "placed" : answer.reason).toBe("placed");
  });
});
