// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every paid call a chat turn makes leaves a row in `agent_usage_records`,
 * and what the turn is charged is what those rows add up to (#296). A memory
 * consolidation's calls are recorded and charged the same way, each under its
 * own key (#1363).
 *
 * Real database and Redis: the rows and the ledger are the thing under test.
 * Payments are on, so the charge reaches a lot and a balance check has
 * something to refuse.
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

let provider = "deepseek";
let finishMetadata: { openrouter: { usage: { cost: number } } } | undefined;
/** When set, the first model call of a turn asks for this search first. */
let searchFirst: string | undefined;
/** When set, the model call sends this generation id and then breaks off. */
let cutOffAfter: string | undefined;
/** When set, a call that ends normally still carries this generation id. */
let rawId: string | undefined;
let modelCalls = 0;
/** When every call of the suite was sent: a weekday peak hour, so a direct DeepSeek call is at its full price. */
const SENT_AT = Date.parse("2026-11-11T02:00:00Z");

/**
 * The id the later lookup of a generation is queued under.
 * @param lookup - The lookup.
 * @returns The job id.
 */
function jobIdOf(lookup: { upstream: string; generationId: string }): string {
  return crypto.createHash("sha256").update(JSON.stringify(lookup)).digest("hex");
}
/** When set, every consolidation call answers with this text. */
let consolidationAnswer: string | undefined;

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  const { modelProducing, saying, finishing } = await import("../helpers/model-double.js");
  return {
    ...actual,
    generateTextRetry: async (...args: Parameters<typeof actual.generateTextRetry>) =>
      consolidationAnswer === undefined
        ? actual.generateTextRetry(...args)
        : {
          text: consolidationAnswer,
          finishReason: "stop",
          usage: { inputTokens: 1_000, inputTokenDetails: { noCacheTokens: 1_000 }, outputTokens: 1_000, outputTokenDetails: {}, totalTokens: 2_000 },
          providerMetadata: { breatic: { upstream: provider, sentAt: SENT_AT } },
          response: { id: `gen-${crypto.randomBytes(6).toString("hex")}` },
        },
    // The test's model, with what provider would report about it: the cost of each call is read by this
    // process's real provider, from the upstream and the send moment its finish names.
    provider: () => ({
      llm: {
        prepare: () => ({
          model: model(),
          options: { providerOptions: {}, maxRetries: 0 },
          system: (parts: Parameters<typeof actual.instructionsText>[0]) => [{ role: "system", content: actual.instructionsText(parts) }],
          pendingCosts: () =>
            cutOffAfter === undefined
              ? []
              : provider === "openrouter"
                ? [{ state: "pending", lookup: { upstream: "openrouter", generationId: cutOffAfter } }]
                : [{ state: "missing", reason: "cut off before its finish", upstream: provider }],
        }),
        costOf: (finished: Parameters<ReturnType<typeof actual.provider>["llm"]["costOf"]>[0]) => actual.provider().llm.costOf(finished),
        servedBy: (finished: Parameters<ReturnType<typeof actual.provider>["llm"]["servedBy"]>[0]) => actual.provider().llm.servedBy(finished),
      },
    }),
  };

  /**
   * The test's model for one call.
   * @returns It.
   */
  function model(): ReturnType<typeof modelProducing> {
    return modelProducing(() => {
        modelCalls += 1;
        if (cutOffAfter !== undefined) {
          return [
            { type: "raw", rawValue: { id: cutOffAfter, choices: [] } },
            { type: "error", error: new Error("upstream connection reset") },
          ];
        }
        if (searchFirst !== undefined && modelCalls === 1) {
          return [
            {
              type: "tool-call",
              toolCallId: "search-1",
              toolName: "web_search",
              input: JSON.stringify({ query: searchFirst }),
            },
            finishing("tool-calls", 1),
          ];
        }
        const finish = finishing("stop", 1_000_000);
        const reported =
          finish.type === "finish"
            ? { ...finish, providerMetadata: { ...finishMetadata, breatic: { upstream: provider, sentAt: SENT_AT } } }
            : finish;
        return [
          ...(rawId === undefined ? [] : [{ type: "raw" as const, rawValue: { id: rawId } }]),
          ...saying("hi").filter((part) => part.type !== "finish"),
          reported,
        ];
      });
  }
});

import type * as DomainModule from "@breatic/domain";
import crypto from "node:crypto";
import postgres from "postgres";
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
  createQueue,
  getAgentConfig,
} from "@breatic/core";
import { creditLotService } from "@breatic/domain";
import { ceilToCreditCent } from "@breatic/shared";
import type { Hono } from "hono";
import { openPaymentSource } from "./payment-source.js";
import { sendAndRead } from "./chat-run-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;

/** The suite's environment: payments on, so a charge reaches a lot. */
const SUITE_ENV = {
  ...process.env,
  BRAVE_SEARCH_API_KEY: "brave-key-for-this-suite",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_unused_by_this_suite",
  STRIPE_WEBHOOK_SECRET: "whsec_unused_by_this_suite",
};

beforeAll(async () => {
  initCore(SUITE_ENV);
  initConfiguredProvider();
  loadLocales();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

// Brave, answered in-process: the only outbound request these turns make.
vi.stubGlobal("fetch", async (url: string | URL) => {
  if (!String(url).startsWith("https://api.search.brave.com/")) {
    throw new Error(`unexpected request to ${String(url)}`);
  }
  return new Response(
    JSON.stringify({
      grounding: { generic: [{ url: "https://a.example", title: "A", snippets: ["a"] }] },
      sources: {},
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

let seq = 0;

/**
 * Seed an owner with a project and an open conversation; a purchase only when asked.
 * @param credits - Credits to assign to the studio, or 0 for none.
 * @returns What a request needs.
 */
async function seed(credits: number): Promise<{
  userId: string;
  projectId: string;
  conversationId: string;
  cookie: string;
}> {
  const tag = `usage-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${user!.id}, ${`${tag}-studio`}, 'team', ${tag}) RETURNING id
  `;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')`;
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studio!.id}, ${user!.id}, ${tag}, ${`${tag}-p`}) RETURNING id
  `;
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${project!.id}, ${user!.id}, 'owner', null)
  `;
  if (credits > 0) {
    const sourceId = await openPaymentSource(sql);
    const [payment] = await sql<{ id: string }[]>`
      INSERT INTO payment_receipts (id, user_id, amount_cents, currency, credits_granted, ordered_at)
      VALUES (${sourceId}, ${user!.id}, 1000, 'usd', ${credits}, now()) RETURNING id
    `;
    const lot = await creditLotService.grantFromPayment({
      paymentId: payment!.id,
      userId: user!.id,
      purchasedCredits: credits,
    });
    await sql`UPDATE credit_lots SET designated_studio_id = ${studio!.id} WHERE id = ${lot.id}`;
  }
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, user!.id);
  const cookie = `${sessionCookieName()}=${token}`;
  const opened = await app.request("/api/v1/chat/open", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: project!.id }),
  });
  const body = (await opened.json()) as { data: { current: { conversation: { id: string } } } };
  return { userId: user!.id, projectId: project!.id, conversationId: body.data.current.conversation.id, cookie };
}

/**
 * Send one message and read its run to the end.
 * @param seeded - Who sends, and where.
 * @param model - The model to pick, when the case picks one.
 * @returns The response status.
 */
async function send(seeded: Awaited<ReturnType<typeof seed>>, model?: string): Promise<number> {
  const { status } = await sendAndRead(app, seeded.cookie, {
    message: "hello",
    project_id: seeded.projectId,
    conversation_id: seeded.conversationId,
    ...(model === undefined ? {} : { model }),
  });
  return status;
}

describe("a chat turn's model calls are recorded and charged at their cost", () => {
  it("prices a direct call to the chat model from the table and charges exactly the row", async () => {
    // The chat model is DeepSeek V4.1 Flash 1017 (config/agent.yaml), reached directly.
    provider = "deepseek";
    finishMetadata = undefined;
    const seeded = await seed(100_000);
    expect(await send(seeded)).toBe(200);

    const rows = await sql<
      { operation_key: string; feature: string; source: string; cost_usd: string; cost_source: string; credits: string; output_tokens: number }[]
    >`SELECT * FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.operation_key).toMatch(new RegExp(`^turn:${seeded.conversationId}:\\d+$`));
    expect(rows[0]).toMatchObject({ feature: "chat_turn", source: "model", cost_source: "price_table", output_tokens: 1_000_000 });
    // One uncached input token at 0.3/M plus a million output tokens at 1.2/M.
    expect(Number(rows[0]!.cost_usd)).toBeCloseTo(1.2 + 0.3 / 1_000_000, 6);

    const [spent] = await sql<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::text AS total FROM credit_ledger
      WHERE reference_id = ${rows[0]!.operation_key} AND entry_type = 'spend'
    `;
    // The row keeps the raw cost; the charge settles it to whole hundredths,
    // rounded up (inner#1666).
    expect(Number(spent!.total)).toBeCloseTo(-ceilToCreditCent(Number(rows[0]!.credits)), 6);
  }, 60_000);

  it("takes the cost OpenRouter reports, and hands nothing to the later lookup", async () => {
    provider = "openrouter";
    finishMetadata = { openrouter: { usage: { cost: 0.0123 } } };
    rawId = `gen-${crypto.randomBytes(6).toString("hex")}`;
    const queue = createQueue("usage-lookup");
    const seeded = await seed(100_000);
    try {
      expect(await send(seeded)).toBe(200);
      expect(await queue.getJob(jobIdOf({ upstream: "openrouter", generationId: rawId }))).toBeUndefined();
    } finally {
      rawId = undefined;
      await queue.close();
    }

    const [row] = await sql<{ cost_usd: string; upstream_cost_usd: string; cost_source: string; credits: string }[]>`
      SELECT * FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}
    `;
    // Our OpenRouter key's top-up fee raises what is charged, once; the row keeps what OpenRouter itself reported (inner#2160).
    const { readProviderConfig } = await import("@breatic/domain");
    const fee = readProviderConfig().upstreams["openrouter"]?.top_up_fee ?? 0;
    expect(fee).toBeGreaterThan(0);
    expect(row).toMatchObject({ cost_source: "provider" });
    expect(Number(row!.cost_usd)).toBeCloseTo(0.0123 * (1 + fee), 8);
    expect(Number(row!.upstream_cost_usd)).toBeCloseTo(0.0123, 8);
    expect(Number(row!.credits)).toBeCloseTo(1.23 * (1 + fee), 6);
  }, 60_000);

  it("records the model the user picked for the conversation", async () => {
    provider = "openrouter";
    finishMetadata = { openrouter: { usage: { cost: 0.0123 } } };
    const seeded = await seed(100_000);
    expect(await send(seeded, "anthropic/claude-sonnet-5.5")).toBe(200);

    const rows = await sql<{ model: string }[]>`
      SELECT model FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}
    `;
    expect(rows).toEqual([{ model: "anthropic/claude-sonnet-5.5" }]);
  }, 60_000);
});

describe("a memory consolidation's calls are recorded and charged", () => {
  it("charges every call of two folds from the same watermark, each under its own key", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    const seeded = await seed(100_000);
    const { consolidateWindow } = await import("@server/agent/memory-consolidator.js");
    const window = {
      userId: seeded.userId,
      conversationId: seeded.conversationId,
      projectId: seeded.projectId,
      turns: [{ turnIndex: 1, messages: [{ role: "user" as const, content: "hello" }] }],
      watermarkBefore: 0,
      newWatermark: 1,
    };
    consolidationAnswer = "not json at all";
    try {
      expect(await consolidateWindow(window)).toBe("failed");
      expect(await consolidateWindow(window)).toBe("failed");
    } finally {
      consolidationAnswer = undefined;
    }

    const rows = await sql<{ operation_key: string; model: string; credits: string }[]>`
      SELECT operation_key, model, credits FROM agent_usage_records
      WHERE actor_user_id = ${seeded.userId} AND feature = 'memory_consolidation'
    `;
    const keys = rows.map((row) => row.operation_key);
    expect(rows).toHaveLength(2 * getAgentConfig().consolidation_answer_attempts);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(rows.map((row) => row.model))).toEqual(new Set([getAgentConfig().consolidation_model]));
    const spent = await sql<{ reference_id: string; amount: string }[]>`
      SELECT reference_id, amount FROM credit_ledger WHERE reference_id IN ${sql(keys)} AND entry_type = 'spend'
    `;
    expect(new Set(spent.map((entry) => entry.reference_id))).toEqual(new Set(keys));
    for (const row of rows) {
      const charged = spent.filter((entry) => entry.reference_id === row.operation_key).reduce((sum, entry) => sum + Number(entry.amount), 0);
      expect(charged).toBeCloseTo(-ceilToCreditCent(Number(row.credits)), 6);
    }
  }, 60_000);
});

describe("a chat turn's tool calls are recorded under the same turn", () => {
  it("records the Brave search a turn made beside its model calls", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    searchFirst = "noir lighting";
    modelCalls = 0;
    try {
      const seeded = await seed(100_000);
      expect(await send(seeded)).toBe(200);

      const rows = await sql<{ operation_key: string; source: string; model: string; cost_usd: string }[]>`
        SELECT operation_key, source, model, cost_usd FROM agent_usage_records
        WHERE actor_user_id = ${seeded.userId} ORDER BY created_at
      `;
      const search = rows.filter((row) => row.source === "tool:web_search");
      expect(search).toHaveLength(1);
      expect(search[0]).toMatchObject({ model: "brave_web_search" });
      expect(Number(search[0]!.cost_usd)).toBeCloseTo(0.005, 8);
      expect(rows.filter((row) => row.source === "model")).toHaveLength(2);
      expect(new Set(rows.map((row) => row.operation_key)).size).toBe(1);
    } finally {
      searchFirst = undefined;
    }
  }, 60_000);
});

describe("a call cut off before it reported its cost", () => {
  it("is handed to the later lookup under its generation id", async () => {
    provider = "openrouter";
    finishMetadata = undefined;
    const generationId = `gen-${crypto.randomBytes(6).toString("hex")}`;
    cutOffAfter = generationId;
    const queue = createQueue("usage-lookup");
    try {
      const seeded = await seed(100_000);
      await send(seeded);

      const job = await queue.getJob(jobIdOf({ upstream: "openrouter", generationId }));
      expect(job?.data).toMatchObject({
        lookup: { upstream: "openrouter", generationId },
        upstream: "openrouter",
        feature: "chat_turn",
        source: "model",
        actorUserId: seeded.userId,
        projectId: seeded.projectId,
      });
      expect(job?.data.operationKey).toMatch(new RegExp(`^turn:${seeded.conversationId}:\\d+$`));
      expect(job?.opts.delay).toBeGreaterThan(0);

      const rows = await sql`SELECT 1 FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}`;
      expect(rows).toHaveLength(0);
      await job?.remove();
    } finally {
      cutOffAfter = undefined;
      await queue.close();
    }
  }, 60_000);

  it("is not handed off for a model reached directly", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    const generationId = `gen-${crypto.randomBytes(6).toString("hex")}`;
    cutOffAfter = generationId;
    const queue = createQueue("usage-lookup");
    try {
      const seeded = await seed(100_000);
      await send(seeded);
      expect(await queue.getJob(jobIdOf({ upstream: "openrouter", generationId }))).toBeUndefined();
    } finally {
      cutOffAfter = undefined;
      await queue.close();
    }
  }, 60_000);
});

describe("what a turn's charge does to the studio's credits", () => {
  it("takes a balance smaller than the turn's cost below zero", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    const seeded = await seed(10);
    expect(await send(seeded)).toBe(200);

    const [row] = await sql<{ operation_key: string; credits: string }[]>`
      SELECT operation_key, credits FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}
    `;
    const entries = await sql<{ entry_type: string; amount: string }[]>`
      SELECT entry_type, amount FROM credit_ledger WHERE reference_id = ${row!.operation_key}
    `;
    const total = (type: string): number =>
      entries.filter((entry) => entry.entry_type === type).reduce((sum, entry) => sum + Number(entry.amount), 0);
    expect(total("spend")).toBeCloseTo(-10, 4);
    const charged = ceilToCreditCent(Number(row!.credits));
    expect(total("debt_incurred")).toBeCloseTo(-(charged - 10), 6);

    const [debt] = await sql<{ amount: string }[]>`
      SELECT d.amount FROM studio_credit_debts d JOIN projects p ON p.studio_id = d.studio_id
      WHERE p.id = ${seeded.projectId}
    `;
    expect(Number(debt!.amount)).toBeCloseTo(charged - 10, 6);
  }, 60_000);

  it("records the turn and draws on no purchase while payments are off", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    const seeded = await seed(100);
    initCore({ ...SUITE_ENV, PAYMENT_ENABLED: "false" });
    try {
      expect(await send(seeded)).toBe(200);
    } finally {
      initCore(SUITE_ENV);
    }

    const [row] = await sql<{ operation_key: string; credits: string }[]>`
      SELECT operation_key, credits FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}
    `;
    expect(Number(row!.credits)).toBeGreaterThan(0);
    const entries = await sql<{ lot_id: string | null; amount: string }[]>`
      SELECT lot_id, amount FROM credit_ledger WHERE reference_id = ${row!.operation_key}
    `;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ lot_id: null });
    expect(Number(entries[0]!.amount)).toBeCloseTo(-ceilToCreditCent(Number(row!.credits)), 6);
    const [lot] = await sql<{ remaining_credits: string }[]>`
      SELECT remaining_credits FROM credit_lots WHERE user_id = ${seeded.userId}
    `;
    expect(Number(lot!.remaining_credits)).toBe(100);
  }, 60_000);
});

describe("a chat turn needs a positive balance", () => {
  it("refuses the turn with 402 when the studio has nothing to spend", async () => {
    provider = "deepseek";
    finishMetadata = undefined;
    const seeded = await seed(0);
    expect(await send(seeded)).toBe(402);
    const rows = await sql`SELECT 1 FROM agent_usage_records WHERE actor_user_id = ${seeded.userId}`;
    expect(rows).toHaveLength(0);
  }, 60_000);
});
