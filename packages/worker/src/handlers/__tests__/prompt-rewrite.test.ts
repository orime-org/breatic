// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Nano Banana text-to-image models' prompt is rewritten by an LLM into the structured JSON shape before the run
 * is planned (inner#1743); when the rewrite fails or answers no JSON, the shape the catalog writes itself is sent.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ warn: vi.fn(), prepare: vi.fn() }));

vi.mock("@breatic/core", () => ({ logger: { warn: h.warn } }));
vi.mock("@breatic/domain", async () => ({
  generateTextRetry: vi.fn(),
  provider: () => ({ llm: { prepare: h.prepare } }),
  // The real list: it is domain's, and the server reads the same one (inner#1953).
  ...(await import("../../../../domain/src/provider/prompt-rewritten-models.js")),
}));

import { generateTextRetry } from "@breatic/domain";
import { rewrittenPrompt, REWRITE_MODEL, REWRITTEN_MODELS } from "@worker/handlers/prompt-rewrite.js";

const mockLlm = vi.mocked(generateTextRetry);

const CAMERA = { enable_camera: true, camera: "ARRI Alexa 35", lens: "Cooke S4/i", focal_length: 85, aperture: "f/4" };
/** The shape the catalog writes when no rewrite is used. */
const FALLBACK = JSON.stringify({ subject: "a cat" });
/** A deadline nothing here reaches. */
const LATER = Date.now() + 60_000;

beforeEach(() => {
  mockLlm.mockReset();
  h.warn.mockReset();
  h.prepare.mockReset();
  h.prepare.mockReturnValue({ model: "mock-model", options: { temperature: 0.3 } });
});

describe("rewrittenPrompt", () => {
  it("rewrites on a model the shipped configuration holds to its maker's own OpenRouter backend (inner#2345)", () => {
    const llm = parse(readFileSync(resolve(import.meta.dirname, "../../../../../config/provider/llm.yaml"), "utf8")) as { openrouter_backends?: Record<string, { allow_fallbacks: boolean }> };
    expect(llm.openrouter_backends?.[REWRITE_MODEL]).toMatchObject({ allow_fallbacks: false });
  });

  it("rewrites for the Nano Banana models with a camera alone", () => {
    expect([...REWRITTEN_MODELS]).toEqual(["nano-banana-2", "nano-banana-3-text-to-image"]);
  });

  it("uses the model's rewrite when it answers JSON", async () => {
    mockLlm.mockResolvedValue({ text: 'Here: {"subject":"a cat","lighting":"dusk"}' } as never);

    expect(JSON.parse((await rewrittenPrompt("a cat", {}, FALLBACK, LATER)).prompt)).toEqual({ subject: "a cat", lighting: "dusk" });
  });

  it.each([[true, true], [false, false], [undefined, false]])("with transparency %s, asks for no background and nothing the user did not write: %s", async (transparency, asks) => {
    mockLlm.mockResolvedValue({ text: '{"subject":"a cat"}' } as never);
    await rewrittenPrompt("a cat", { transparency }, FALLBACK, LATER);
    const asked = String((mockLlm.mock.calls[0]![0] as { messages: { content: string }[] }).messages[0]!.content);
    expect(asked.includes("leave out any background, and add no surface or shadow the description does not ask for")).toBe(asks);
    expect(asked).toContain('Description: "a cat"');
  });

  it("tells the model the camera the user turned on", async () => {
    mockLlm.mockResolvedValue({ text: '{"subject":"a cat"}' } as never);

    await rewrittenPrompt("a cat", CAMERA, FALLBACK, LATER);

    const { messages } = mockLlm.mock.calls[0]![0] as { messages: { content: string }[] };
    expect(messages[0]!.content).toContain("Camera info: ARRI Alexa 35, Cooke S4/i, 85mm, f/4.");
    expect(messages[0]!.content).toContain('Description: "a cat"');
  });

  it("asks under the task's deadline", async () => {
    mockLlm.mockResolvedValue({ text: '{"subject":"a cat"}' } as never);

    await rewrittenPrompt("a cat", {}, FALLBACK, LATER);

    expect(mockLlm).toHaveBeenCalledWith(expect.objectContaining({ abortSignal: expect.any(AbortSignal) }));
  });

  it("sends the catalog's shape when the rewrite fails, and says so", async () => {
    mockLlm.mockRejectedValue(new Error("llm down"));

    expect((await rewrittenPrompt("a cat", CAMERA, FALLBACK, LATER)).prompt).toBe(FALLBACK);
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), "nano_banana_prompt_rewrite_failed");
  });

  it("sends the catalog's shape when the model answers no JSON, or broken JSON", async () => {
    mockLlm.mockResolvedValue({ text: "no braces here" } as never);
    expect((await rewrittenPrompt("a cat", {}, FALLBACK, LATER)).prompt).toBe(FALLBACK);

    mockLlm.mockResolvedValue({ text: "{not json}" } as never);
    expect((await rewrittenPrompt("a cat", {}, FALLBACK, LATER)).prompt).toBe(FALLBACK);
  });
});
