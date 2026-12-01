// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent reads Spaces on its own, with no card for the user to answer
 * (inner#2258).
 *
 * A turn that calls `request_space_content` still stops there and resumes
 * when the page sends what it read, but the page now answers by itself: the
 * server keeps, per user and project, the conversations paused at a read, so
 * a page opened later finds them in `GET /chat/running`. A read answer has no
 * "declined" any more, and what one call reads is held to one total. A read
 * document's blocks ride beside the answer and are stored apart from what
 * the model reads, so a document proposal can be checked against the blocks
 * last read of that document in the conversation.
 *
 * The model is a double, and everything else is real: the route, the turn,
 * the store and Redis.
 */
import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

/** What the model says, one script per call; empty means a short reply. */
const model = vi.hoisted(() => ({
  queue: [] as ModelStreamPart[][],
  calls: [] as Array<{ prompt: unknown }>,
}));

/** Whether a run's own balance check refuses, as an empty balance does. */
const credits = vi.hoisted(() => ({ refuse: false }));

/** Each listing of a paused conversation, and whether its run still held the conversation then. */
const marks = vi.hoisted(() => [] as Array<{ conversationId: string; awaiting: boolean; held: boolean }>);

vi.mock("@server/modules", async (importOriginal) => {
  const actual = await importOriginal<typeof ModulesModule>();
  return {
    ...actual,
    // Only the run's check: the route's own (`precheckAgentTurn`) lets the answer in.
    precheckCredits: async (...args: Parameters<typeof actual.precheckCredits>) => {
      if (credits.refuse) throw new AppError(402, "no credits");
      return actual.precheckCredits(...args);
    },
    runningTurnsService: {
      ...actual.runningTurnsService,
      markAwaitingRead: async (...args: Parameters<typeof actual.runningTurnsService.markAwaitingRead>) => {
        const [{ conversationId }, awaiting] = args;
        const { getRedis: redis } = await import("@breatic/core");
        const { chatQueueKeys } = await import("@server/modules/chat-queue/chat-queue.service.js");
        marks.push({ conversationId, awaiting, held: (await redis().exists(chatQueueKeys(conversationId).active)) === 1 });
        return actual.runningTurnsService.markAwaitingRead(...args);
      },
    },
  };
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  actual.initProvider((await import("../helpers/fake-provider.js")).assemblyProvider());
  const { modelProducing, saying } = await import("../helpers/model-double.js");
  return {
    ...actual,
    provider: (await import("../helpers/fake-provider.js")).fakeProvider(() =>
      modelProducing(
        () => model.queue.shift() ?? saying("ok"),
        (asked) => model.calls.push(asked),
      )),
  };
});

import type * as DomainModule from "@breatic/domain";
import type * as ModulesModule from "@server/modules";
import crypto from "node:crypto";
import postgres from "postgres";
import { AppError, chatAwaitingReadChannelName, env, getRedis, getStreamRedis, initCore, loadLocales, getAgentConfig } from "@breatic/core";
import { chatAwaitingReadEventSchema, type ChatAwaitingReadEvent } from "@breatic/shared";
import type { Hono } from "hono";
import { FINISHED_ASKING_FOR_A_TOOL } from "../helpers/model-double.js";
import type { ModelStreamPart } from "../helpers/model-double.js";
import { seedProject, type Seeded } from "./transfer-fixtures.js";
import { keysOf, sendAndRead, until, untilIdle, type SentAndRead } from "./chat-run-harness.js";
import { awaitingCallIdOf } from "@server/modules/chat-queue/chat-queue.service.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 8, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/** A stored message row, as the assertions read it. */
interface StoredRow {
  role: string;
  parts: Array<Record<string, unknown>>;
  for_model: { messages?: Array<Record<string, unknown>> } | null;
}

/** Every canvas reduction at zero. */
const WHOLE = {
  selected_total: 0,
 
  selected_whole: 0,
  slim: false,
  texts_cut: 0,
  names_only: 0,
  edges_not_listed: 0,
  nodes_not_listed: 0,
  groups_not_listed: 0,
};

const DOC = { id: crypto.randomUUID(), name: "Script", kind: "document" as const };
const CANVAS = { id: crypto.randomUUID(), name: "Cast", kind: "canvas" as const };
const SPACES = [DOC, CANVAS];

/** Blocks 2 and 3 of the script, as the page read them. */
const BLOCK_2 = { id: "blk-2", type: "paragraph", text: "SCENE TWO opens on the pier.", lossy: false, partial: false };
const BLOCK_3 = { id: "blk-3", type: "paragraph", text: "SCENE THREE is at night.", lossy: false, partial: false };
const READ_DOC = {
  ...DOC,
  state: "read",
  part: { blocks: { from: 2, to: 3 } },
  content: `<!-- b:2 -->\n${BLOCK_2.text}\n\n<!-- b:3 -->\n${BLOCK_3.text}`,
  total_chars: 69,
  blocks_total: 7,
  blocks: [BLOCK_2, BLOCK_3],
};
const READ_CANVAS = { ...CANVAS, state: "read", content: "THE CAST LIST: Ada, Ben", total_chars: 23, detail: WHOLE };

/** A request for blocks 2 to 3 of the script. */
const READ_SCRIPT = { reason: "To read scenes two and three.", spaces: [{ id: DOC.id, blocks: { from: 2, to: 3 } }] };

/** A conversation the cases below talk in. */
interface Chat extends Seeded {
  conversationId: string;
}

/**
 * A fresh project and conversation.
 * @returns Its ids and A's cookie.
 * @throws {Error} When opening chat answers with anything but 200.
 */
async function newChat(): Promise<Chat> {
  const seeded = await seedProject(sql);
  const res = await app.request("/api/v1/chat/open", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: seeded.a.cookie },
    body: JSON.stringify({ project_id: seeded.projectId }),
  });
  if (res.status !== 200) throw new Error(`open chat failed: ${String(res.status)}`);
  const body = (await res.json()) as { data: { current: { conversation: { id: string } } } };
  return { ...seeded, conversationId: body.data.current.conversation.id };
}

/**
 * Post to `/chat/message` as A with the Space list every message carries and
 * the script as the current Space, and read the run it opens to its end.
 * @param chat - Where.
 * @param body - What, beyond the conversation, project and Space list.
 * @returns What it answered.
 */
async function post(chat: Chat, body: Record<string, unknown>): Promise<SentAndRead> {
  return sendAndRead(app, chat.a.cookie, {
    project_id: chat.projectId,
    conversation_id: chat.conversationId,
    spaces: SPACES,
    spaces_total: SPACES.length,
    current_space_id: DOC.id,
    ...body,
  });
}

/**
 * One model call making these tool calls in one step.
 * @param calls - Each call's id, tool and arguments.
 * @returns The call's parts.
 */
function calling(...calls: Array<{ id: string; tool: string; input: unknown }>): ModelStreamPart[] {
  return [
    ...calls.map(
      (call): ModelStreamPart => ({ type: "tool-call", toolCallId: call.id, toolName: call.tool, input: JSON.stringify(call.input) }),
    ),
    FINISHED_ASKING_FOR_A_TOOL,
  ];
}

/**
 * Every stored row of a conversation, oldest first.
 * @param conversationId - The conversation.
 * @returns The rows.
 */
async function storedRows(conversationId: string): Promise<StoredRow[]> {
  return sql<StoredRow[]>`
    SELECT role, parts, for_model
    FROM conversation_messages
    WHERE conversation_id = ${conversationId} AND deleted_at IS NULL
    ORDER BY turn_index ASC, seq ASC
  `;
}

/**
 * The stored tool part with this id.
 * @param rows - The conversation's rows.
 * @param toolCallId - The call.
 * @returns The part.
 * @throws {Error} When no row holds it.
 */
function partOf(rows: StoredRow[], toolCallId: string): Record<string, unknown> {
  for (const row of rows) {
    const part = row.parts.find((p) => p.type === "tool" && p.toolCallId === toolCallId);
    if (part) return part;
  }
  throw new Error(`no stored part for ${toolCallId}`);
}

/**
 * Every part of every message the model was handed on one call.
 * @param call - Which call, counting from the end.
 * @returns The parts, in order.
 */
function promptParts(call = -1): Array<Record<string, unknown>> {
  const prompt = (model.calls.at(call)?.prompt ?? []) as Array<{ role: string; content: unknown }>;
  return prompt.flatMap((m) =>
    Array.isArray(m.content)
      ? (m.content as Array<Record<string, unknown>>).map((part) => ({ ...part, role: m.role }))
      : [{ type: "text", text: m.content, role: m.role }],
  );
}

/**
 * The model asks to read Spaces in a fresh conversation, and the turn stops there.
 * @param id - The call id.
 * @param input - The request.
 * @returns The conversation.
 */
async function readRequestedIn(id: string, input: unknown = READ_SCRIPT): Promise<Chat> {
  const chat = await newChat();
  model.queue = [calling({ id, tool: "request_space_content", input })];
  model.calls = [];
  const first = await post(chat, { message: "tighten scene two" });
  expect(first.status).toBe(200);
  expect(first.chunks).toContainEqual(expect.objectContaining({ type: "data-ask-awaiting", data: { toolCallId: id } }));
  return chat;
}

/**
 * The page's answer to a read.
 * @param toolCallId - The call.
 * @param spaces - What the page read.
 * @returns The `shared_spaces` field.
 */
function readAnswer(toolCallId: string, spaces: unknown[] = [READ_DOC]): Record<string, unknown> {
  return { toolCallId, spaces };
}

/**
 * What `GET /chat/running` answers for A in the chat's project.
 * @param chat - Whose and which project.
 * @returns The answer's data.
 */
async function running(chat: Chat): Promise<{ conversation_ids: string[]; awaiting_conversation_ids?: string[] }> {
  const res = await app.request(`/api/v1/chat/running?project_id=${chat.projectId}`, { headers: { Cookie: chat.a.cookie } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { conversation_ids: string[]; awaiting_conversation_ids?: string[] } }).data;
}

describe("the conversations paused at a read", () => {
  it("are answered by GET /chat/running once the turn stopped at the read, and not as running", async () => {
    const chat = await readRequestedIn("await-1");
    await untilIdle(chat.conversationId);

    const answer = await running(chat);

    expect(answer.awaiting_conversation_ids).toEqual([chat.conversationId]);
    expect(answer.conversation_ids).not.toContain(chat.conversationId);
  });

  it("let go of a conversation once the page's answer resumes its turn", async () => {
    const chat = await readRequestedIn("await-2");
    const resumed = await post(chat, { message: "", shared_spaces: readAnswer("await-2") });
    expect(resumed.status).toBe(200);
    await untilIdle(chat.conversationId);

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
  });

  it("let go of a conversation once a new message closes the read", async () => {
    const chat = await readRequestedIn("await-3");
    const next = await post(chat, { message: "never mind, just guess" });
    expect(next.status).toBe(200);
    await untilIdle(chat.conversationId);

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
  });

  it("let go of a conversation once its answer is taken, though the resumed run is refused for credits", async () => {
    const chat = await readRequestedIn("await-credits");
    await untilIdle(chat.conversationId);
    expect((await running(chat)).awaiting_conversation_ids).toEqual([chat.conversationId]);
    credits.refuse = true;
    try {
      const resumed = await post(chat, { message: "", shared_spaces: readAnswer("await-credits") });
      expect(resumed.status).toBe(200);
      await untilIdle(chat.conversationId);
    } finally {
      credits.refuse = false;
    }

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
  });

  it("let go of a conversation deleted while its run settles awaiting a read", async () => {
    const chat = await readRequestedIn("await-deleted");
    await untilIdle(chat.conversationId);
    // Deleted while the run was still settling, so the run listed it after.
    await sql`UPDATE conversations SET deleted_at = now() WHERE id = ${chat.conversationId}`;
    const key = `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${chat.a.id}:${chat.projectId}`;
    expect(await getRedis().smembers(key)).toEqual([chat.conversationId]);

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
    expect(await getRedis().smembers(key)).toEqual([]);
  });

  it("let go of a conversation once it is deleted, when the list is next read", async () => {
    const chat = await readRequestedIn("await-4");
    await untilIdle(chat.conversationId);
    const res = await app.request(`/api/v1/chat/conversations/${chat.conversationId}`, {
      method: "DELETE",
      headers: { Cookie: chat.a.cookie },
    });
    expect(res.status).toBe(200);
    // The deletion itself leaves the list alone; reading it takes the conversation off.
    const key = `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${chat.a.id}:${chat.projectId}`;
    expect(await getRedis().smembers(key)).toEqual([chat.conversationId]);

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
    expect(await getRedis().smembers(key)).toEqual([]);
  });
});

describe("a read paused before the list of paused reads was kept", () => {
  /**
   * The list key of A's paused reads in the chat's project.
   * @param chat - Whose and which project.
   * @returns The Redis key.
   */
  const listKey = (chat: Chat): string => `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${chat.a.id}:${chat.projectId}`;

  it("is listed by GET /chat/running from the call its turn waits on, and kept on the list from then on", async () => {
    const chat = await readRequestedIn("old-read");
    await untilIdle(chat.conversationId);
    // Paused at the old card: the turn waits on the call, and no list holds it.
    await getRedis().srem(listKey(chat), chat.conversationId);

    expect((await running(chat)).awaiting_conversation_ids).toEqual([chat.conversationId]);
    expect(await getRedis().smembers(listKey(chat))).toEqual([chat.conversationId]);
  });

  it("is not listed when the call its turn waits on is a questionnaire", async () => {
    const chat = await newChat();
    const questions = { questions: [{ header: "Ratio", question: "Which ratio?", options: [{ label: "16:9" }, { label: "9:16" }] }] };
    model.queue = [calling({ id: "old-ask", tool: "ask_user", input: questions })];
    const first = await post(chat, { message: "make a poster" });
    expect(first.status).toBe(200);
    await untilIdle(chat.conversationId);
    expect(awaitingCallIdOf(await getRedis().get(keysOf(chat.conversationId).awaiting))).toBe("old-ask");

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
    expect(await getRedis().smembers(listKey(chat))).toEqual([]);
  });

  it("is not listed once its conversation is deleted", async () => {
    const chat = await readRequestedIn("old-deleted");
    await untilIdle(chat.conversationId);
    await getRedis().srem(listKey(chat), chat.conversationId);
    await sql`UPDATE conversations SET deleted_at = now() WHERE id = ${chat.conversationId}`;

    expect((await running(chat)).awaiting_conversation_ids).toEqual([]);
    expect(await getRedis().smembers(listKey(chat))).toEqual([]);
  });
});

describe("a turn paused at a read", () => {
  /** What was heard on the channel, and what the server held at that moment. */
  interface Heard {
    event: ChatAwaitingReadEvent;
    /** Whether a run still held the conversation. */
    held: boolean;
    /** Whether the conversation was listed as paused. */
    listed: boolean;
  }
  let heard: Heard[];
  let listener: ReturnType<typeof getStreamRedis> | undefined;
  /** Called on each message heard, once the server's state at that moment is read. */
  let onHeard: (event: ChatAwaitingReadEvent) => void = () => undefined;

  beforeAll(async () => {
    heard = [];
    listener = getStreamRedis().duplicate();
    listener.on("message", (_channel: string, raw: string) => {
      const event = chatAwaitingReadEventSchema.parse(JSON.parse(raw));
      const key = `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${event.userId}:${event.projectId}`;
      void Promise.all([getRedis().exists(keysOf(event.conversationId).active), getRedis().sismember(key, event.conversationId)]).then(
        ([held, listed]) => {
          heard.push({ event, held: held === 1, listed: listed === 1 });
          onHeard(event);
        },
      );
    });
    await listener.subscribe(chatAwaitingReadChannelName());
  });

  afterAll(async () => {
    await listener?.quit();
  });

  it("is announced to its user once the run let the conversation go and listed it, and an answer sent at once is taken", async () => {
    const chat = await newChat();
    let answered: Promise<SentAndRead> | undefined;
    onHeard = (event) => {
      if (event.conversationId === chat.conversationId) answered ??= post(chat, { message: "", shared_spaces: readAnswer("announce-1") });
    };
    model.queue = [calling({ id: "announce-1", tool: "request_space_content", input: READ_SCRIPT })];
    try {
      const first = await post(chat, { message: "tighten scene two" });
      expect(first.status).toBe(200);
      await until(() => answered !== undefined);
      expect((await answered!).status).toBe(200);
    } finally {
      onHeard = () => undefined;
    }

    const mine = heard.filter((h) => h.event.conversationId === chat.conversationId);
    expect(mine[0]).toEqual({
      event: { type: "chat:awaiting-read", userId: chat.a.id, projectId: chat.projectId, conversationId: chat.conversationId },
      held: false,
      listed: true,
    });
    expect(mine).toHaveLength(1);
    // Listed only once the run let the conversation go, so a resume is never told it is busy.
    expect(marks.filter((m) => m.conversationId === chat.conversationId && m.awaiting)).toEqual([
      { conversationId: chat.conversationId, awaiting: true, held: false },
    ]);
  });

  it("is not announced when the turn ends any other way", async () => {
    const chat = await newChat();
    model.queue = [];
    const sent = await post(chat, { message: "hello" });
    expect(sent.status).toBe(200);
    await untilIdle(chat.conversationId);
    await new Promise((r) => setTimeout(r, 200));

    expect(heard.filter((h) => h.event.conversationId === chat.conversationId)).toEqual([]);
    expect(marks.filter((m) => m.conversationId === chat.conversationId).map((m) => m.awaiting)).toEqual([false]);
  });
});

describe("the page's answer to a read", () => {
  it("cannot decline, and the read keeps waiting", async () => {
    const chat = await readRequestedIn("decline-1");
    model.calls = [];
    const res = await post(chat, { message: "", shared_spaces: { toolCallId: "decline-1", decision: "declined" } });

    expect(res.status).toBe(422);
    expect(model.calls).toHaveLength(0);
    expect(partOf(await storedRows(chat.conversationId), "decline-1")).toMatchObject({ status: "awaiting" });
  });

  it("is held to one total for everything one call read, each Space under it alone", async () => {
    const both = { reason: "To read both.", spaces: [{ id: DOC.id }, { id: CANVAS.id }] };
    const chat = await readRequestedIn("total-1", both);
    const max = (getAgentConfig() as unknown as { space_read_max_chars?: number }).space_read_max_chars ?? 100_000;
    const half = Math.floor(max / 2) + 1;
    const doc = { ...DOC, state: "read", content: "d".repeat(half), total_chars: half, blocks: [] };
    const canvas = { ...READ_CANVAS, content: "c".repeat(half), total_chars: half };
    const res = await post(chat, { message: "", shared_spaces: readAnswer("total-1", [doc, canvas]) });

    expect(res.status).toBe(422);
    expect(partOf(await storedRows(chat.conversationId), "total-1")).toMatchObject({ status: "awaiting" });
  });

  it("hands the model a read document's content without the blocks that rode beside it", async () => {
    const chat = await readRequestedIn("beside-1");
    model.calls = [];
    const resumed = await post(chat, { message: "", shared_spaces: readAnswer("beside-1") });
    expect(resumed.status).toBe(200);

    const { blocks: _blocks, ...forModel } = READ_DOC;
    const result = promptParts().find((p) => p.type === "tool-result" && p.toolCallId === "beside-1");
    expect(result).toMatchObject({ toolName: "request_space_content", output: { type: "json", value: { spaces: [forModel] } } });
    expect(JSON.stringify(result)).not.toContain("blk-2");
    // Kept in the reply row beside what the model is sent, the way the open
    // Space's snapshot is kept beside a user row's messages.
    const rows = await storedRows(chat.conversationId);
    expect(JSON.stringify(rows.map((r) => r.for_model?.messages ?? []))).not.toContain("blk-2");
    expect(JSON.stringify(rows.map((r) => ({ ...r.for_model, messages: undefined })))).toContain("blk-2");
  });
});

describe("a document proposal after a read", () => {
  /**
   * The stored proposal part's result, as one string, for the reason it carries.
   * @param part - The stored part.
   * @returns Its result or failure, as JSON.
   */
  const said = (part: Record<string, unknown>): string => JSON.stringify(part.output ?? part.failure ?? part);

  it("lands on the block read last of that document, named by its marker number", async () => {
    const chat = await readRequestedIn("read-then-propose");
    model.queue = [
      calling({
        id: "propose-1",
        tool: "propose_document_edit",
        input: { space_id: DOC.id, kind: "rewrite", block: 2, body: "SCENE TWO opens at dawn.", title: "Dawn" },
      }),
    ];
    const resumed = await post(chat, { message: "", shared_spaces: readAnswer("read-then-propose") });
    expect(resumed.status).toBe(200);

    const part = partOf(await storedRows(chat.conversationId), "propose-1");
    expect(part).toMatchObject({
      status: "success",
      output: { placed: true, spaceId: DOC.id, blockId: "blk-2", original: BLOCK_2.text },
    });
  });

  it("is refused for a document the conversation never read, saying to read it first", async () => {
    const chat = await newChat();
    model.queue = [
      calling({
        id: "propose-unread",
        tool: "propose_document_edit",
        input: { space_id: DOC.id, kind: "rewrite", block: 2, body: "x", title: "t" },
      }),
    ];
    const res = await post(chat, { message: "rewrite scene two" });
    expect(res.status).toBe(200);

    const part = partOf(await storedRows(chat.conversationId), "propose-unread");
    expect((part.output as { placed?: unknown } | undefined)?.placed).not.toBe(true);
    expect(said(part)).not.toMatch(/unrecognized|invalid input/i);
    expect(said(part)).toMatch(/read[^.]*first/i);
  });

  it("is refused for a block outside what was read of that document", async () => {
    const chat = await readRequestedIn("read-then-stray");
    model.queue = [
      calling({
        id: "propose-stray",
        tool: "propose_document_edit",
        input: { space_id: DOC.id, kind: "rewrite", block: 5, body: "x", title: "t" },
      }),
    ];
    await post(chat, { message: "", shared_spaces: readAnswer("read-then-stray") });

    const part = partOf(await storedRows(chat.conversationId), "propose-stray");
    expect((part.output as { placed?: unknown } | undefined)?.placed).not.toBe(true);
    expect(said(part)).not.toMatch(/unrecognized|invalid input/i);
    expect(said(part)).toContain("5");
  });

  it("after a whole read cut short, is turned away for a block past what it showed, saying to read that block first", async () => {
    const whole = { reason: "To read the script.", spaces: [{ id: DOC.id }] };
    const chat = await readRequestedIn("read-whole-cut", whole);
    const BLOCK_1 = { id: "blk-1", type: "paragraph", text: "SCENE ONE.", lossy: false, partial: false };
    const cut = { ...DOC, state: "read", content: `<!-- b:1 -->\n${BLOCK_1.text}`, total_chars: 400, blocks_total: 7, blocks: [BLOCK_1] };
    model.queue = [
      calling({ id: "propose-past-cut", tool: "propose_document_edit", input: { space_id: DOC.id, kind: "rewrite", block: 3, body: "x", title: "t" } }),
    ];
    await post(chat, { message: "", shared_spaces: readAnswer("read-whole-cut", [cut]) });

    const part = partOf(await storedRows(chat.conversationId), "propose-past-cut");
    expect((part.output as { placed?: unknown } | undefined)?.placed).not.toBe(true);
    expect(said(part)).toMatch(/block 3\b.*1 to 1.*read block 3 first/i);
  });

  it("is refused for a block past the end of the document, saying how many blocks it has", async () => {
    const chat = await readRequestedIn("read-then-past-end");
    model.queue = [
      calling({ id: "propose-past-end", tool: "propose_document_edit", input: { space_id: DOC.id, kind: "rewrite", block: 9, body: "x", title: "t" } }),
    ];
    await post(chat, { message: "", shared_spaces: readAnswer("read-then-past-end") });

    const part = partOf(await storedRows(chat.conversationId), "propose-past-end");
    expect((part.output as { placed?: unknown } | undefined)?.placed).not.toBe(true);
    expect(said(part)).toMatch(/no block 9\b.*7 blocks/i);
  });
});

describe("the nodes selected on the current canvas", () => {
  it("are refused past the configured number one message may name", async () => {
    const chat = await newChat();
    const cap = (getAgentConfig() as unknown as { selected_nodes_max_items?: number }).selected_nodes_max_items ?? 200;
    const selected = Array.from({ length: cap + 1 }, (_, i) => ({ id: `n${String(i)}`, name: `Node ${String(i)}`, type: "text" }));
    model.calls = [];
    const res = await post(chat, { message: "what are these", current_space_id: CANVAS.id, selected_nodes: selected });

    expect(res.status).toBe(422);
    expect(model.calls).toHaveLength(0);
  });
});
