// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lent tools that change a Space or cost credits (inner#2487): a proposal
 * comes back checked, for the page on the user's computer to land, and
 * watching a video is charged to the user as it is online. The model that
 * watches is a stand-in; the checks, the prices and the ledger are real.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import postgres from "postgres";
import { tool } from "ai";
import { z } from "zod";
import { initCore, loadLocales } from "@breatic/core";
import type * as Core from "@breatic/core";
import type * as Domain from "@breatic/domain";
import type * as TurnKeys from "@server/agent/turn-keys.js";
import { carrying, FAILURE_LINES } from "@breatic/shared";

/** What the stand-in does once called: how much it says it spent, and whether it then fails. */
const watching = vi.hoisted(() => ({
  costUsd: 0,
  fails: false,
  calls: 0,
  /** Set to have the stand-in go on until it is given up. */
  waits: false,
  gaveUp: false,
  /** What the tool was built with. */
  built: {},
}));

/** The lines at each level the logger was given. */
const logged = vi.hoisted(() => [] as Array<{ level: string; event: string }>);

vi.mock("@breatic/core", async (importOriginal) => {
  const real = await importOriginal<typeof Core>();
  const keep = (level: string) => (_fields: unknown, event: string): void => {
    logged.push({ level, event });
  };
  return { ...real, logger: { ...real.logger, debug: keep("debug"), info: keep("info"), warn: keep("warn"), error: keep("error") } };
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const real = await importOriginal<typeof Domain>();
  const watch = tool({
    inputSchema: z.object({ url: z.string() }),
    contextSchema: z.looseObject({ usage: z.custom<ReturnType<typeof real.createUsageRecorder>>() }),
    execute: async (_input, { context, abortSignal }) => {
      watching.calls += 1;
      if (watching.waits) {
        await new Promise<void>((resolve) => abortSignal!.addEventListener("abort", () => resolve(), { once: true }));
        watching.gaveUp = true;
      }
      context.usage.recordServiceCall({ source: "tool:understand_media", service: "watcher", provider: "stand-in", requests: 1, costUsd: watching.costUsd });
      if (watching.fails) throw carrying(new Error("not a video"), { kind: "tool_failed", forModel: "That address holds no video.", userKey: FAILURE_LINES.unsupportedType });
      return "A cat jumps.";
    },
  });
  return {
    ...real,
    buildToolSet: (names: readonly string[], context: Parameters<typeof real.buildToolSet>[1]) => {
      if (names[0] !== real.UNDERSTAND_MEDIA) return real.buildToolSet(names, context);
      watching.built = { ...context };
      return { [real.UNDERSTAND_MEDIA]: watch };
    },
  };
});

/** The keys the Project's payer brought, when a case gives them any. */
const payer = vi.hoisted(() => ({ keys: undefined, id: undefined as string | undefined }));

vi.mock("@server/agent/turn-keys.js", async (importOriginal) => ({
  ...(await importOriginal<typeof TurnKeys>()),
  turnKeysOf: async () => ({ keys: payer.keys, keyId: null, ...(payer.id === undefined ? {} : { keyOwner: payer.id }) }),
}));

const { creditLotService, initProvider } = await import("@breatic/domain");
const { openPaymentSource } = await import("./payment-source.js");
const { seedOwner, send } = await import("./chat-run-harness.js");
const { ask, createLocalAgent, started } = await import("./local-agent-harness.js");

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  // Placeholders satisfy the config's check; nothing here reaches Stripe or a model.
  initCore({ ...process.env, WAVESPEED_API_KEY: "unused", PAYMENT_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_unused_by_this_suite", STRIPE_WEBHOOK_SECRET: "whsec_unused_by_this_suite" });
  loadLocales();
  initProvider();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

beforeEach(() => {
  Object.assign(watching, { costUsd: 0.01, fails: false, calls: 0, waits: false, gaveUp: false, built: {} });
  Object.assign(payer, { keys: undefined, id: undefined });
  logged.length = 0;
});

/** An answer about a tool call. */
type Called = { status: number; data: { output?: string; error?: string; proposal?: Record<string, unknown>; credits?: number } };

/**
 * A local Agent at work, and a way for its program to call tools.
 * @param credits - What its user has to spend.
 * @returns The user's lot and the call.
 */
async function working(credits = 0): Promise<{ userId: string; cookie: string; runId: string; lotId?: string; call: (name: string, body: Record<string, unknown>) => Promise<Called> }> {
  const owner = await seedOwner(sql, app);
  let lotId: string | undefined;
  if (credits > 0) {
    const [payment] = await sql<{ id: string }[]>`
      INSERT INTO payment_receipts (id, user_id, amount_cents, currency, credits_granted, ordered_at)
      VALUES (${await openPaymentSource(sql)}, ${owner.userId}, 1000, 'usd', ${credits}, now()) RETURNING id`;
    const [project] = await sql<{ studio_id: string }[]>`SELECT studio_id FROM projects WHERE id = ${owner.projectId}`;
    lotId = (await creditLotService.grantFromPayment({ paymentId: payment!.id, userId: owner.userId, purchasedCredits: credits })).id;
    await sql`UPDATE credit_lots SET designated_studio_id = ${project!.studio_id} WHERE id = ${lotId}`;
  }
  const who = await createLocalAgent(app, owner);
  await send(app, who);
  const { runId } = await started(app, who);
  return {
    userId: owner.userId,
    cookie: owner.cookie,
    runId,
    ...(lotId === undefined ? {} : { lotId }),
    call: async (name, body) => {
      const res = await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/${name}`, body);
      return { status: res.status, data: res.json.data as unknown as Called["data"] };
    },
  };
}

/**
 * What is left in a lot.
 * @param lotId - The lot.
 * @returns The credits.
 */
async function left(lotId: string): Promise<number> {
  const [lot] = await sql<{ n: string }[]>`SELECT remaining_credits AS n FROM credit_lots WHERE id = ${lotId}`;
  return Number(lot!.n);
}

const SPACE = randomUUID();
const CAT = { role: "generate", type: "image", name: "Cat", mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: [{ text: "A cat." }] };

describe("a proposal from the user's computer", () => {
  it("comes back checked, for the page to put on the canvas", async () => {
    const { call } = await working();
    const { status, data } = await call("propose_canvas_action", { input: { nodes: [CAT], edges: [], rationale: "One picture.", space_id: SPACE, generate: false } });
    expect(status).toBe(200);
    expect(data.proposal).toMatchObject({ placed: true, nodes: [{ name: "Cat" }] });
    expect(data.output).toContain("on the canvas");
  });

  it("is checked against the canvas the page read", async () => {
    const { call } = await working();
    const input = { nodes: [{ role: "written", type: "text", existing: "n1", prompt: [{ text: "Closing line." }] }, CAT], edges: [], rationale: "New words.", space_id: SPACE, generate: false };
    expect((await call("propose_canvas_action", { input })).data.error).toMatch(/read/i);
    const canvas = { spaceId: SPACE, spaceName: "Cast", nodes: [{ id: "n1", type: "text", name: "Note", locked: false, text: "Opening line.", partial: false, cut: [] }], edges: [] };
    const { data } = await call("propose_canvas_action", { input, read_canvases: [canvas] });
    expect(data.error).toBeUndefined();
    expect(data.proposal).toBeDefined();
  });

  it("hands nothing to land when it is refused", async () => {
    const { call } = await working();
    const { data } = await call("propose_canvas_action", { input: { nodes: [{ ...CAT, model: "no-such-model" }], edges: [], rationale: "One picture.", space_id: SPACE, generate: true } });
    expect(data.proposal).toBeUndefined();
    expect(data.output).toMatch(/refused/);
  });

  it("goes into a document the page read, and not into one it did not", async () => {
    const { call } = await working();
    const input = { space_id: SPACE, kind: "insert", body: "A line.", title: "Add a line" };
    expect((await call("propose_document_edit", { input })).data.error).toMatch(/read/i);
    const { data } = await call("propose_document_edit", { input, read_documents: [{ spaceId: SPACE, spaceName: "Script", blocks: [] }] });
    expect(data.proposal).toMatchObject({ placed: true, spaceId: SPACE, body: "A line." });
  });

  it("comes back as a 3D generation the page can start, and only for the Space it names", async () => {
    const { call } = await working();
    const input = { space_id: SPACE, mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a red fox sitting", rationale: "A fox." };
    const { data } = await call("propose_scene_generation", { input });
    expect(data.proposal).toMatchObject({ placed: true, mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a red fox sitting", images: [] });
    const { space_id: _space, ...nowhere } = input;
    expect((await call("propose_scene_generation", { input: nowhere })).data.error).toMatch(/space_id/);
  });

  it("is refused when the read it carries is not one", async () => {
    const { call } = await working();
    expect((await call("propose_document_edit", { input: {}, read_documents: [{ spaceId: 7 }] })).status).toBe(422);
  });
});

describe("watching a video for a local Agent", () => {
  const input = { url: "https://resource.example/video/a.mp4" };

  it("is charged to the user, each call once", async () => {
    const { call, lotId } = await working(1000);
    const { data } = await call("understand_media", { input });
    expect(data.output).toBe("A cat jumps.");
    const once = 1000 - (await left(lotId!));
    expect(once).toBeGreaterThan(0);
    expect(data.credits).toBeCloseTo(once, 4);
    await call("understand_media", { input });
    expect(1000 - (await left(lotId!))).toBeCloseTo(once * 2, 4);
  });

  it("is charged for what it spent before it failed", async () => {
    watching.fails = true;
    const { call, lotId } = await working(1000);
    expect((await call("understand_media", { input })).data.error).toBeTruthy();
    expect(await left(lotId!)).toBeLessThan(1000);
  });

  it("warns of what the balance could not cover, which the studio then owes (inner#1444)", async () => {
    const { call, lotId } = await working(0.01);
    await call("understand_media", { input });
    expect(await left(lotId!)).toBe(0);
    expect(logged).toContainEqual({ level: "warn", event: "CREDIT_SHORTFALL_AFTER_COMPLETION — recorded as the studio's debt" });
    expect(logged.filter(({ level }) => level === "error")).toEqual([]);
  });

  it("is not done with nothing in the balance", async () => {
    const { call } = await working();
    const { status, data } = await call("understand_media", { input });
    expect(status).toBe(200);
    expect(data.error).toMatch(/credit/i);
    expect(watching.calls).toBe(0);
  });

  it("stops when the call is given up", async () => {
    watching.waits = true;
    const { cookie, runId } = await working(1000);
    const gone = new AbortController();
    const res = await app.request(`/api/v1/local-agent/runs/${runId}/tools/understand_media`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ input }),
      signal: gone.signal,
    });
    await vi.waitFor(() => expect(watching.calls).toBe(1), 5_000);
    gone.abort();
    await res.body!.cancel();
    await vi.waitFor(() => expect(watching.gaveUp).toBe(true), 5_000);
  });

  it("goes out on the keys the Project's payer brought, and knows whose they are", async () => {
    const { userId, call } = await working(1000);
    const keys = { openrouter: "sk-test" };
    Object.assign(payer, { keys, id: userId });
    await call("understand_media", { input });
    expect(watching.built).toMatchObject({ keys, keyHolder: "self" });
    payer.id = randomUUID();
    await call("understand_media", { input });
    expect(watching.built).toMatchObject({ keys, keyHolder: "admin" });
  });

  it("wakes nobody up over a video that is not one", async () => {
    watching.fails = true;
    const { call } = await working(1000);
    expect((await call("understand_media", { input })).data.error).toBe("That address holds no video.");
    expect(logged.filter(({ level }) => level === "error")).toEqual([]);
    expect(logged).toContainEqual({ level: "warn", event: "agent_tool_failed" });
  });
});
