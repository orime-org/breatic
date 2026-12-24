// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The shape a finished turn leaves in the message store.
 *
 * One turn of the assistant is one message. What it did along the way — the
 * tools it called, what they returned, the prose it wrote — are parts of that
 * one message, in the order they happened. This is the model the `parts`
 * column was built for, and the one every chat product renders from: a tool
 * call is a foldable block inside the reply, not a reply of its own.
 *
 * Storing it as several messages instead is what forces every consumer to
 * reassemble it, and each of them gets a different answer — the frontend
 * would have to filter, the acceptance count would stop matching, and the
 * internal marker a tool result carries would ride along into both.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";
import type * as CoreModule from "@breatic/core";

// The stream the model would have produced. Each test sets this before it
// sends, so one double covers every shape a turn can take.
const stream = vi.hoisted(() => ({ parts: [] as ModelStreamPart[] }));

// What the double was handed on the way out. The store is one half of the
// question and this is the other: a turn is written down in one shape and
// read back out in another, and the tests below check both ends.
const handedToModel = vi.hoisted(() => ({ calls: [] as Array<{ prompt: unknown }> }));

// These text/tool storage cases do not need the external picture catalog.
vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    getAgentConfig: () => ({ ...actual.getAgentConfig(), main_model_sees_pictures: "no" as const }),
  };
});

// 替身在**模型**那一层，不在 `streamText` 上。后端出口现在是
// `createUIMessageStream`，`streamText` 的结果经 `toUIMessageStream()` 变成上线
// 的协议 —— 把 `streamText` 换成替身就等于把这段转换自己 mock 掉，而这几条要
// 钉的正是「存下来的东西再交给模型时长什么样」，那段转换必须真跑。
vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  actual.initProvider((await import("../helpers/fake-provider.js")).assemblyProvider());
  const { modelProducing } = await import("../helpers/model-double.js");
  const { tool } = await import("ai");
  const { z } = await import("zod");
  const { makeAskUserTool } = await import("../../../../domain/src/agent/tools/ask-user.js");
  return {
    ...actual,
    // A tool belonging to this file. What these cases check is how any tool's
    // answer reaches the model, and standing that on whichever real tool
    // happens to be registered makes them fail whenever the tool set changes
    // -- which says nothing about the conversion they are here for. This one
    // answers with the object it was handed and reaches no network.
    //
    // Swapped in here rather than at `buildToolSet`, which the assembly calls
    // through its own module: a double on that export is never consulted, and
    // the model then asks for a tool that is not in the set -- which produces
    // no result at all and sends the turn round again until it runs out of
    // steps.
    buildAgentConfig: async (request: Parameters<typeof actual.buildAgentConfig>[0]) => ({
      ...await actual.buildAgentConfig(request),
      tools: {
        echoes_its_input: tool({
          description: "Answers with whatever it was given.",
          inputSchema: z.object({ sourceQuery: z.string() }),
          execute: async (input: { sourceQuery: string }) => input,
        }),
        // Fails every time, so a turn can be run in which one step fails and
        // the model carries on.
        // The real one, built per turn as the registry builds it: one question
        // a turn is held by the tool itself.
        ask_user: makeAskUserTool({ mediaUrlAllowed: () => false }),
        always_fails: tool({
          description: "Never succeeds.",
          inputSchema: z.object({}),
          execute: async (): Promise<string> => {
            throw new Error("the far side refused");
          },
        }),
      },
    }),
    provider: (await import("../helpers/fake-provider.js")).fakeProvider(() =>
      modelProducing(
        () => stream.parts,
        (asked) => handedToModel.calls.push(asked),
      )),
  };
});

import type * as DomainModule from "@breatic/domain";
import crypto from "node:crypto";
import { FINISHED, FINISHED_ASKING_FOR_A_TOOL, finishing, saying } from "../helpers/model-double.js";
import type { ModelStreamPart } from "../helpers/model-double.js";
import { TURNED_AWAY } from "@breatic/shared";
import postgres from "postgres";
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
} from "@breatic/core";
import type { Hono } from "hono";
import { sendAndRead } from "./chat-run-harness.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

const PG_DRIVER_LOCAL = "turn-shape-test-driver";

/** A stored message row, as the assertions below need it. */
interface StoredRow {
  role: string;
  turn_index: number;
  seq: number;
  parts: Array<Record<string, unknown>>;
}

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 8,
    prepare: false,
    connection: { application_name: PG_DRIVER_LOCAL },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/**
 * Seed a studio with a project and an owner who is signed in.
 * @returns The project id plus an authenticating Cookie header for the owner.
 * @throws {Error} When any of the seed inserts returns no row.
 */
async function seedProject(): Promise<{ projectId: string; cookie: string }> {
  const tag = `tms-${seq++}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${user!.id}, ${`${tag}-studio`}, 'team', ${tag}) RETURNING id
  `;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')
  `;
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studio!.id}, ${user!.id}, ${tag}, ${`${tag}-p`}) RETURNING id
  `;
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${project!.id}, ${user!.id}, 'owner', null)
  `;
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, user!.id);
  return {
    projectId: project!.id,
    cookie: `${sessionCookieName()}=${token}`,
  };
}

/**
 * Open chat in a project and return the conversation the server hands back.
 * @param projectId - Project to open chat in.
 * @param cookie - Caller's session cookie.
 * @returns The current conversation's id.
 * @throws {Error} When the endpoint answers with anything but 200.
 */
async function openConversation(projectId: string, cookie: string): Promise<string> {
  const res = await app.request("/api/v1/chat/open", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ project_id: projectId }),
  });
  if (res.status !== 200) throw new Error(`open chat failed: ${res.status}`);
  const body = (await res.json()) as {
    data: { current: { conversation: { id: string } } };
  };
  return body.data.current.conversation.id;
}

/**
 * Send one message and read the run it opens to the end, so the turn finishes.
 * @param conversationId - Conversation to append to.
 * @param projectId - Project the conversation belongs to.
 * @param cookie - Caller's session cookie.
 * @param text - What the user says.
 * @throws {Error} When the endpoint refuses the message.
 */
async function sendAndDrain(
  conversationId: string,
  projectId: string,
  cookie: string,
  text: string,
): Promise<void> {
  const res = await sendAndRead(app, cookie, {
    message: text,
    project_id: projectId,
    conversation_id: conversationId,
  });
  if (res.status !== 200) throw new Error(`send failed: ${res.status}`);
}

/**
 * Read back every stored row of a conversation, oldest first.
 * @param conversationId - Conversation to read.
 * @returns The rows, ordered the way they were written.
 */
async function storedRows(conversationId: string): Promise<StoredRow[]> {
  return sql<StoredRow[]>`
    SELECT role, turn_index, seq, parts
    FROM conversation_messages
    WHERE conversation_id = ${conversationId} AND deleted_at IS NULL
    ORDER BY turn_index ASC, seq ASC
  `;
}

/**
 * What the model was handed on the most recent call, or nothing yet.
 * @returns The messages of that call, oldest first
 * @throws {Error} When the double was never called
 */
function lastMessagesToModel(): Array<Record<string, unknown>> {
  const last = handedToModel.calls.at(-1);
  if (!last) throw new Error('the model double was never called');
  return last.prompt as Array<Record<string, unknown>>;
}

/**
 * Every part of every message the model was handed, flattened.
 * @returns Those parts, in order
 */
function partsToModel(): Array<Record<string, unknown>> {
  return lastMessagesToModel().flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [],
  );
}

/**
 * 一轮:调一次工具,拿到结果,然后说一句话。
 *
 * 替身在模型那一层,所以工具由真的 `streamText` 按模型的请求真调。这几条要看
 * 的是「工具这件事怎么落库、怎么再交给模型」,所以工具得满足两条:把参数装成一
 * 个对象就返回,不碰网络也不要 key;而且这一轮还得能接着说话——`ask_user` 是
 * 唯一会把这一轮停在那儿的,它一答完后面那句就永远轮不到。
 * @param toolCallId - 这次调用的 id。
 * @param sourceQuery - 产出这批结果的那次查询,也就是这次调用的参数。
 * @param said - 拿到结果之后说的那句。
 * @returns 模型这一轮吐出来的片段,按真实顺序。
 */
function usesATool(toolCallId: string, sourceQuery: string, said: string): ModelStreamPart[] {
  return [
    {
      type: 'tool-call',
      toolCallId,
      toolName: 'echoes_its_input',
      input: JSON.stringify({ sourceQuery }),
    },
    FINISHED_ASKING_FOR_A_TOOL,
    ...saying(said),
  ];
}

describe("carrying a turn that used a tool back to the model", () => {
  // What a tool returned is stored as a string, because that is what a tool
  // returns. The protocol wants it as a typed value, and handing over the
  // bare string fails the whole turn before it leaves — which is what made a
  // conversation unusable from its first tool onward (task #75).

  it("hands the model a typed tool result, not the stored string", async () => {
    stream.parts = usesATool('tc-75a', 'which era of noir?', 'Found some.');
    const { projectId, cookie } = await seedProject();
    const conversationId = await openConversation(projectId, cookie);
    await sendAndDrain(conversationId, projectId, cookie, 'find me noir references');

    // Second turn: now the history in front of the model contains that tool.
    stream.parts = saying('Sure.');
    handedToModel.calls.length = 0;
    await sendAndDrain(conversationId, projectId, cookie, 'and one more');

    const result = partsToModel().find((p) => p.type === 'tool-result');
    expect(result).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tc-75a',
      // The typed value, not the stored string.
      output: { type: 'json', value: { sourceQuery: 'which era of noir?' } },
    });
  });
});

describe("what one turn leaves in the store", () => {
  it("keeps a turn that called a tool in a single assistant message", async () => {
    stream.parts = usesATool("tc-1", "which era of cyberpunk?", "Here is what I found.");

    const { projectId, cookie } = await seedProject();
    const conversationId = await openConversation(projectId, cookie);
    await sendAndDrain(conversationId, projectId, cookie, "find me cyberpunk references");

    const rows = await storedRows(conversationId);
    const assistantRows = rows.filter((r) => r.role === "assistant");

    // One reply, one row. Not one row per thing the reply did.
    expect(assistantRows).toHaveLength(1);

    // And nothing is stored under a role the reply is not.
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
  });

  it("puts the tool and the prose in that message's parts, in the order they happened", async () => {
    stream.parts = usesATool("tc-2", "which era of noir?", "Here you go.");

    const { projectId, cookie } = await seedProject();
    const conversationId = await openConversation(projectId, cookie);
    await sendAndDrain(conversationId, projectId, cookie, "find me noir references");

    const rows = await storedRows(conversationId);
    const reply = rows.find((r) => r.role === "assistant");

    expect(reply?.parts.map((p) => p.type)).toEqual(["tool", "text"]);

    const toolPart = reply?.parts.find((p) => p.type === "tool");
    expect(toolPart).toMatchObject({
      type: "tool",
      toolCallId: "tc-2",
      toolName: "echoes_its_input",
      input: { sourceQuery: "which era of noir?" },
      status: "success",
      output: { sourceQuery: "which era of noir?" },
    });

    expect(reply?.parts.find((p) => p.type === "text")).toMatchObject({
      type: "text",
      text: "Here you go.",
    });
  });

  // 「哨兵前缀不许进库」那条删了:哨兵机制本身在这次迁移里删掉了,四个交互
  // 工具改成直接返回 payload 对象。它们返回什么、怎么落库,由
  // `domain/src/agent/tools/__tests__/interaction-tools-payload.test.ts` 钉。
});

describe("the language an error about the request comes back in", () => {
  it("is the one the request asked for, not the browser's own", async () => {
    // Chat posts through the SDK's own transport, which sent no language at
    // all until this task added one. Without it the server negotiates from
    // whatever the browser advertises, so a user on an English interface in
    // a Chinese browser is told off in Chinese.
    const { projectId, cookie } = await seedProject();
    const conversationId = await openConversation(projectId, cookie);

    const res = await app.request("/api/v1/chat/message", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "Accept-Language": "zh-CN",
      },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        message: "x".repeat(100_000),
        project_id: projectId,
        conversation_id: conversationId,
      }),
    });

    const body = (await res.json()) as { error?: { message?: string } };
    expect(res.status).toBe(422);
    expect(body.error?.message).toContain("这条消息太长了");
  });
});

/**
 * Read a conversation back the way a reopened panel does.
 * @param conversationId - Conversation to read.
 * @param cookie - Caller's session cookie.
 * @returns The messages the read route answers with, oldest first.
 * @throws {Error} When the route answers with anything but 200.
 */
async function readBack(
  conversationId: string,
  cookie: string,
): Promise<Array<{ role: string; parts: Array<Record<string, unknown>> }>> {
  const res = await app.request(`/api/v1/chat/conversations/${conversationId}`, {
    headers: { Cookie: cookie },
  });
  if (res.status !== 200) throw new Error(`read failed: ${res.status}`);
  const body = (await res.json()) as {
    data: { messages: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
  };
  return body.data.messages;
}

/**
 * Run one turn on a fresh conversation and read it back.
 * @param parts - What the model streams.
 * @returns The reply the read route hands the panel.
 * @throws {Error} When the read-back has no reply after the user's message.
 */
async function replyReadBack(parts: ModelStreamPart[]): Promise<Record<string, unknown>[]> {
  stream.parts = parts;
  const { projectId, cookie } = await seedProject();
  const conversationId = await openConversation(projectId, cookie);
  await sendAndDrain(conversationId, projectId, cookie, "say something");
  const messages = await readBack(conversationId, cookie);
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  return messages[1]!.parts;
}

describe("how a turn's ending reads back when the conversation is reopened", () => {
  it("carries the failed mark for a turn that failed before its first word", async () => {
    const parts = await replyReadBack([{ type: "error", error: new Error("provider down") }]);
    expect(parts).toEqual([{ type: "data-failed", data: {} }]);
  });

  it("carries why, for a turn the content filter ended (inner#2472)", async () => {
    const parts = await replyReadBack([finishing("content-filter", 1)]);
    expect(parts).toEqual([{ type: "data-failed", data: { reason: "content_blocked" } }]);
  });

  it("keeps a reply with no parts for a turn that finished having produced nothing", async () => {
    const parts = await replyReadBack([FINISHED]);
    expect(parts).toEqual([]);
  });

  it("carries a failed tool step with the user's line and how it ended", async () => {
    const parts = await replyReadBack([
      { type: "tool-call", toolCallId: "tc-fail", toolName: "always_fails", input: "{}" },
      FINISHED_ASKING_FOR_A_TOOL,
      ...saying("Carrying on without it."),
    ]);
    expect(parts.find((p) => p.type === "tool-always_fails")).toMatchObject({
      state: "output-error",
      errorText: "chat.tool.failure.ourFault",
      failureKind: "tool_failed",
    });
    expect(parts.find((p) => p.type === "text")).toMatchObject({ text: "Carrying on without it." });
  });
});

describe("how a turn that was steered reads back", () => {
  it("keeps the first of two questionnaires asked in one step waiting, and turns the second away", async () => {
    const card = (header: string): string =>
      JSON.stringify({ questions: [{ header, question: `${header}?`, options: [{ label: "A" }, { label: "B" }] }] });
    const parts = await replyReadBack([
      { type: "tool-call", toolCallId: "tc-q1", toolName: "ask_user", input: card("Style") },
      { type: "tool-call", toolCallId: "tc-q2", toolName: "ask_user", input: card("Length") },
      FINISHED_ASKING_FOR_A_TOOL,
    ]);

    expect(parts.find((p) => p.toolCallId === "tc-q1")).toMatchObject({ state: "input-available" });
    expect(parts).toContainEqual({ type: "data-ask-awaiting", data: { toolCallId: "tc-q1" } });
    expect(parts.find((p) => p.toolCallId === "tc-q2")).toMatchObject({
      state: "output-error",
      errorText: TURNED_AWAY,
      failureKind: "turned_away",
    });
    expect(parts.filter((p) => p.type === "text")).toEqual([]);
  });

  it("reads input the SDK refused back as turned away, with no line for the user", async () => {
    const parts = await replyReadBack([
      {
        type: "tool-call",
        toolCallId: "tc-bad",
        toolName: "echoes_its_input",
        input: JSON.stringify({ sourceQuery: 5 }),
      },
      FINISHED_ASKING_FOR_A_TOOL,
      ...saying("Fixed it."),
    ]);

    expect(parts.find((p) => p.toolCallId === "tc-bad")).toMatchObject({
      state: "output-error",
      errorText: TURNED_AWAY,
      failureKind: "turned_away",
    });
  });
});
