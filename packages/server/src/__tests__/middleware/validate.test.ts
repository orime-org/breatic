// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one way a route validates a request.
 *
 * `@hono/zod-validator`'s default failure path is a single line —
 * `if (!result.success) return c.json(result, 400)` — which sends zod's own
 * report as the response body. That body is not our envelope, and its text is
 * hardcoded English that never passes through `t()`, so a request that asked
 * for Chinese gets an English string built by a library. zod 4 packs the whole
 * report into `error.message`, down to the regex it tested against, and the
 * frontend reads exactly that field.
 *
 * `validate` keeps the library's parsing and takes back the answering: the
 * failure hook throws, the exception reaches `errorHandler`, and every error
 * response in the product is produced in one place, in the caller's language.
 *
 * @see packages/core/src/http/validate.ts
 * @see packages/server/src/middleware/error-handler.ts
 */

import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";

const logged = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@breatic/core", async (importOriginal) => ({ ...(await importOriginal<object>()), logger: logged }));

import { loadLocales, runWithLocale, validate } from "@breatic/core";
import { INTERFACE_LOCALE_CODES, REQUEST_SHAPE_REASON, chatMessageSchema, t } from "@breatic/shared";

import { errorHandler } from "@server/middleware/error-handler.js";

loadLocales();

/** What `server.error.validation` reads as, in the languages a case names. */
const INVALID_INPUT = {
  en: "Invalid input",
  "zh-CN": "输入数据无效",
} as const;

const bodySchema = z.strictObject({ email: z.email(), age: z.number().int() });
const querySchema = z.object({ limit: z.coerce.number().int().max(100) });
const paramSchema = z.object({ id: z.uuid() });
/** A value rule written as a refine, the way most of ours are. */
const refinedSchema = z.object({ kind: z.string() }).refine((v) => v.kind !== "exe", { path: ["kind"] });

/** Free text, nested, and a record whose keys come from the caller. */
const noteSchema = z.object({ note: z.string(), tags: z.record(z.string(), z.string()).optional() });
const searchSchema = z.object({ q: z.string() });

/** An app mounting every target shape a route can validate. */
function buildApp(): Hono {
  const app = new Hono();
  app.onError(errorHandler);

  app.post("/json", validate("json", bodySchema), (c) => {
    // Reading it back proves the parsed value still reaches the handler —
    // and, at compile time, that the inferred type survived the wrapper.
    const body = c.req.valid("json");
    return c.json({ echoed: body.email, age: body.age });
  });

  app.get("/query", validate("query", querySchema), (c) =>
    c.json({ limit: c.req.valid("query").limit }),
  );

  app.get("/param/:id", validate("param", paramSchema), (c) =>
    c.json({ id: c.req.valid("param").id }),
  );

  app.post("/chat", validate("json", chatMessageSchema), (c) => c.json({ ok: true }));

  app.post("/refined", validate("json", refinedSchema), (c) => c.json({ ok: true }));

  app.post("/note", validate("json", noteSchema), (c) => c.json({ ok: true }));

  app.get("/search", validate("query", searchSchema), (c) => c.json({ q: c.req.valid("query").q }));

  return app;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

/**
 * Send a request with a locale pinned, the way `localeMiddleware` does.
 * @param path - Path to request.
 * @param init - Fetch init passed through to the app.
 * @param locale - Locale to pin for this request.
 * @returns The status and parsed JSON body.
 */
async function request(
  path: string,
  init: RequestInit = {},
  locale = "en",
): Promise<{ status: number; body: Record<string, never> }> {
  const res = await runWithLocale(locale, () => buildApp().request(path, init));
  return { status: res.status, body: await res.json() };
}

describe("a request that passes its schema", () => {
  it("reaches the handler with the parsed value", async () => {
    const { status, body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "ada@example.com", age: 36 }),
    });
    expect(status).toBe(200);
    expect(body).toEqual({ echoed: "ada@example.com", age: 36 });
  });

  it("applies the schema's coercion on query values", async () => {
    const { status, body } = await request("/query?limit=20");
    expect(status).toBe(200);
    // `z.coerce.number()` — the handler must see 20, not "20".
    expect(body).toEqual({ limit: 20 });
  });
});

describe("a request whose field fails the schema", () => {
  it("answers 422", async () => {
    const { status } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "not-an-email", age: 36 }),
    });
    expect(status).toBe(422);
  });

  it("answers in our envelope", async () => {
    const { body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "not-an-email", age: 36 }),
    });
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });

  it("never puts zod's report on the wire", async () => {
    const { body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "not-an-email", age: 36 }),
    });
    const wire = JSON.stringify(body);
    expect(wire).not.toContain("ZodError");
    expect(wire).not.toContain("invalid_format");
    // The pattern zod tested against — how we check, which is ours to keep.
    expect(wire).not.toContain("A-Za-z0-9");
  });

  it("answers in the caller's language", async () => {
    for (const locale of INTERFACE_LOCALE_CODES) {
      const expected = runWithLocale(locale, () => t("server.error.validation"));
      const { body } = await request(
        "/json",
        {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({ email: "not-an-email", age: 36 }),
        },
        locale,
      );
      expect(body).toEqual({ error: { code: 422, message: expected } });
    }
  });

  it("does not name the field that failed", async () => {
    // Decided 2026-08-09: a user knows what they just typed. Naming the field
    // is also a description of our schema, which we do not owe a caller.
    const { body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "not-an-email", age: 36 }),
    });
    expect(JSON.stringify(body)).not.toContain("email");
  });
});

describe("which schema failures say the request itself is malformed", () => {
  // A page built before a release sends the old structure: a field missing,
  // a type changed, a key the route no longer knows. What a user typed only
  // ever breaks a value's limits, and that must keep reading as such.
  it.each([
    ["a missing field", { email: "ada@example.com" }],
    ["a field of the wrong type", { email: "ada@example.com", age: "36" }],
    ["a key the route does not know", { email: "ada@example.com", age: 36, extra: true }],
  ])("marks %s", async (_name, payload) => {
    const { status, body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    expect(status).toBe(422);
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en, reason: REQUEST_SHAPE_REASON } });
  });

  it("marks a structural failure even beside a value failure", async () => {
    const { body } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "not-an-email" }),
    });
    expect(body).toMatchObject({ error: { reason: REQUEST_SHAPE_REASON } });
  });

  it.each([
    ["a value past its limit", "/query?limit=999"],
    ["a value in the wrong format", "/param/not-a-uuid"],
  ])("leaves %s unmarked", async (_name, path) => {
    const { body } = await request(path);
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });
});

describe("structure the schema checks with a refine", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  /**
   * A message as a page built before inner#2258 sends it, with the open
   * Space's content beside it.
   * @param kind - The Space's kind.
   * @returns The request body.
   */
  const oldPage = (kind: "document" | "canvas"): unknown => ({
    message: "hi",
    project_id: ID,
    conversation_id: ID,
    current_space: { id: "s1", name: "Space", kind, state: "loaded", content: "x", total_chars: 1 },
  });

  it.each(["document", "canvas"] as const)("marks a message that still carries an open %s's content", async (kind) => {
    const { status, body } = await request("/chat", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(oldPage(kind)),
    });
    expect(status).toBe(422);
    expect(body).toMatchObject({ error: { reason: REQUEST_SHAPE_REASON } });
  });

  it("leaves a refine about a value unmarked", async () => {
    const { body } = await request("/refined", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ kind: "exe" }),
    });
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });
});

describe("every target a route can validate", () => {
  it("rejects a bad query the same way", async () => {
    const { status, body } = await request("/query?limit=999");
    expect(status).toBe(422);
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });

  it("rejects a bad path parameter the same way", async () => {
    const { status, body } = await request("/param/not-a-uuid");
    expect(status).toBe(422);
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });
});

describe("a body that could not be read at all", () => {
  it("answers 400, not 422 — nothing was parsed to reject", async () => {
    const { status } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: '{"email":',
    });
    expect(status).toBe(400);
  });

  it("answers in our envelope, in the caller's language", async () => {
    const { body } = await request(
      "/json",
      { method: "POST", headers: JSON_HEADERS, body: '{"email":' },
      "zh-CN",
    );
    expect(body).toEqual({
      error: { code: 400, message: INVALID_INPUT["zh-CN"], reason: REQUEST_SHAPE_REASON },
    });
  });

  it("answers 400 for an empty body too", async () => {
    const { status } = await request("/json", {
      method: "POST",
      headers: JSON_HEADERS,
      body: "",
    });
    expect(status).toBe(400);
  });

  it("falls to the schema when no Content-Type declares JSON", async () => {
    // hono's validator skips parsing entirely unless the request declares
    // JSON, so the schema sees `{}` and rejects it as a missing field. The
    // same broken body therefore answers 422 here and 400 above — measured,
    // and worth pinning so the difference is not mistaken for a defect.
    const { status } = await request("/json", {
      method: "POST",
      body: '{"email":',
    });
    expect(status).toBe(422);
  });
});

describe("text the database cannot store", () => {
  /**
   * Send a note body, written out by hand so it can hold what JSON.stringify would escape.
   * @param raw - The JSON text.
   * @returns The status and body.
   */
  const note = (raw: string): ReturnType<typeof request> => request("/note", { method: "POST", headers: JSON_HEADERS, body: raw });

  it("refuses a NUL in a field as a 422 about a value, not about the request's shape", async () => {
    const { status, body } = await note('{"note":"a\\u0000b"}');
    expect(status).toBe(422);
    expect(body).toEqual({ error: { code: 422, message: INVALID_INPUT.en } });
  });

  it("refuses a lone surrogate, and a NUL in a key the caller chose", async () => {
    expect((await note('{"note":"a\\ud800b"}')).status).toBe(422);
    expect((await note('{"note":"ok","tags":{"a\\u0000":"x"}}')).status).toBe(422);
  });

  it("refuses a NUL in a query value, and logs it as a warning naming the path", async () => {
    logged.warn.mockClear();
    expect((await request("/search?q=a%00b")).status).toBe(422);
    expect(logged.warn).toHaveBeenCalledWith({ path: "/search", userId: undefined }, "request_unstorable_text");
  });

  it("lets every other character through, a paired surrogate included", async () => {
    expect((await note(JSON.stringify({ note: "café 🎬 \t tab", tags: { "名": "値" } }))).status).toBe(200);
    expect((await request("/search?q=%F0%9F%8E%AC")).body).toEqual({ q: "🎬" });
  });
});

describe("an extra argument", () => {
  it("is refused at mount time rather than dropped", () => {
    // `typeof zValidator` is what carries the inference every route depends
    // on, and it advertises a third parameter this function does not
    // forward. Silently discarding a hook someone wrote would send them
    // hunting through the library; failing here fails at process start.
    // No `@ts-expect-error` here, and that absence is the point: the
    // annotation genuinely accepts a third argument, so the type system
    // cannot be the one to catch this. Adding the directive fails typecheck
    // with "Unused '@ts-expect-error' directive" — measured, 2026-08-10.
    expect(() =>
      validate("json", bodySchema, () => undefined),
    ).toThrow(/takes a target and a schema only/);
  });

  it("still builds middleware for the two-argument call", () => {
    expect(() => validate("json", bodySchema)).not.toThrow();
  });
});
