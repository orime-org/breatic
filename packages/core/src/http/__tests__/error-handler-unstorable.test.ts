// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A request refused for text the database cannot store (NUL, a lone
 * surrogate) answers 422 like any refused value, and is reported with the
 * path and the signed-in user so the service can log who sent it.
 */

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadLocales } from "../../i18n/locale-loader.js";
import { createErrorHandler } from "../error-handler.js";
import { validate } from "../validate.js";

loadLocales();

/**
 * An app with one validated route, signed in as `u-1`.
 * @param report - Where the error handler reports.
 * @returns The app.
 */
function appReportingTo(report: (event: unknown) => void): Hono {
  const app = new Hono();
  app.onError(createErrorHandler({ report }));
  app.use("*", async (c, next) => {
    c.set("user" as never, { id: "u-1" } as never);
    await next();
  });
  app.post("/notes", validate("json", z.object({ note: z.string().max(10) })), (c) => c.json({ ok: true }));
  return app;
}

/**
 * Post a note written out by hand.
 * @param app - The app.
 * @param raw - The JSON text.
 * @returns The response.
 */
function post(app: Hono, raw: string): Promise<Response> {
  return Promise.resolve(app.request("/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: raw }));
}

describe("the error handler on unstorable text", () => {
  it("answers 422 and reports the path and the user", async () => {
    const report = vi.fn();
    const res = await post(appReportingTo(report), '{"note":"a\\u0000b"}');

    expect(res.status).toBe(422);
    expect(report).toHaveBeenCalledWith({ kind: "unstorable_text", path: "/notes", userId: "u-1" });
  });

  it("reports nothing for any other refused value", async () => {
    const report = vi.fn();
    const res = await post(appReportingTo(report), JSON.stringify({ note: "far too long a note" }));

    expect(res.status).toBe(422);
    expect(report).not.toHaveBeenCalled();
  });
});
