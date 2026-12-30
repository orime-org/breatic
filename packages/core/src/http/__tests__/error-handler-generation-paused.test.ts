// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A generation refused while new generation is paused for a deployment
 * (inner#2522, design 4.3): a 503 whose `reason` the web client recognises,
 * whose sentence is the server's own in the user's language, and which says
 * when to try again in `Retry-After`.
 */

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { INTERFACE_LOCALE_CODES, t } from "@breatic/shared";
import { loadLocales, runWithLocale } from "@core/i18n/locale-loader.js";
import { GenerationPausedError, UnavailableError } from "../../app-errors.js";
import { createErrorHandler } from "../error-handler.js";

loadLocales();

describe("GenerationPausedError", () => {
  it("is a 503 unavailable error with reason generation_paused and a whole-second retry delay", () => {
    const err = new GenerationPausedError();
    expect(err).toBeInstanceOf(UnavailableError);
    expect(err.statusCode).toBe(503);
    expect(err.reason).toBe("generation_paused");
    expect(Number.isInteger(err.retryAfterSeconds)).toBe(true);
    expect(err.retryAfterSeconds).toBeGreaterThan(0);
  });

  it.each(INTERFACE_LOCALE_CODES)("carries the translated server sentence in %s", async (locale) => {
    await runWithLocale(locale, async () => {
      const err = new GenerationPausedError();
      expect(err.message).toBe(t("server.generation.paused"));
      expect(err.message).not.toBe("server.generation.paused");
    });
  });
});

describe("the error handler on a paused generation", () => {
  it("answers 503 with the reason, the sentence and a Retry-After header, and reports nothing", async () => {
    const report = vi.fn();
    const app = new Hono();
    app.onError(createErrorHandler({ report }));
    const thrown = new GenerationPausedError();
    app.post("/generate", () => {
      throw thrown;
    });

    const res = await app.request("/generate", { method: "POST" });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: 503, message: thrown.message, reason: "generation_paused" } });
    expect(res.headers.get("Retry-After")).toBe(String(thrown.retryAfterSeconds));
    expect(report).not.toHaveBeenCalled();
  });
});
