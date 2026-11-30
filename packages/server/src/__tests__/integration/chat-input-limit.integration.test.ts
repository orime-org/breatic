// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hard edge on what one turn may say (#148, G2).
 *
 * Two lines, each drawn where a client cannot skip it: one on what the user
 * typed (the browser stops at ten thousand characters and says so), one on
 * the attached items as the model is sent them. The attachments do not eat
 * into what the user may type, and a long question does not shrink what
 * may be attached.
 *
 * The refusal is an error rather than a trim. A silently shortened message
 * leaves the user unable to see what went missing, reading an answer to
 * something they did not ask.
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

// `ai`'s model calls are stubbed with a double that reaches no network, so
// this suite needs no API key.
vi.mock("ai", async (importOriginal) => ({
  // The run builds its stream with the SDK's own `createUIMessageStream`, so
  // only the model calls are replaced (inner#1717).
  ...(await importOriginal<Record<string, unknown>>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    toUIMessageStream: () => new ReadableStream({ start: (c) => c.close() }),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
    totalUsage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
  getAgentConfig,
} from "@breatic/core";
import type { Hono } from "hono";
import { attachmentMarker, attachmentSection } from "@breatic/shared";
import { sendAndRead, type SentAndRead } from "./chat-run-harness.js";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();
initConfiguredProvider();

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 4,
    prepare: false,
    connection: { application_name: "chat-input-limit-test-driver" },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** A signed-in owner with a project and a conversation in it. */
interface Seeded {
  projectId: string;
  cookie: string;
  conversationId: string;
}

/**
 * Seed an owner with a project, signed in, holding a conversation there.
 * @returns What a well-formed request needs.
 */
async function seedOwner(): Promise<Seeded> {
  const tag = `chat-limit-${seq++}-${Date.now().toString(36)}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${user!.id}, ${`${tag}-studio`}, 'personal', ${tag}) RETURNING id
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
  const [conversation] = await sql<{ id: string }[]>`
    INSERT INTO conversations (user_id, title, project_id, role_preset, role_prompt)
    VALUES (${user!.id}, 'seeded', ${project!.id}, 'general', '') RETURNING id
  `;
  return {
    projectId: project!.id,
    cookie: `${sessionCookieName()}=${token}`,
    conversationId: conversation!.id,
  };
}

/**
 * Post to the chat entrance and read the run it opens to its end.
 * @param _path - The entrance.
 * @param body - The request body.
 * @param cookie - The session cookie.
 * @returns The status, the JSON answer and the run's frames.
 */
async function post(
  _path: "/api/v1/chat/message",
  body: Record<string, unknown>,
  cookie: string,
): Promise<SentAndRead> {
  return sendAndRead(app, cookie, body);
}

/**
 * A canvas chip carrying a given weight of text.
 * @param n - Distinguishes it from the others.
 * @param size - How many characters its snapshot holds.
 * @returns The chip, in the shape the wire declares.
 */
function chip(n: number, size: number) {
  return {
    id: `node-${n}`,
    type: "text" as const,
    name: `note ${n}`,
    data_snapshot: { text: "x".repeat(size) },
  };
}

/**
 * A text chip whose laid-out attachment section is exactly a given length.
 * @param length - How long the section should be.
 * @returns The chip.
 */
function chipWithSection(length: number) {
  const bare = attachmentSection([chip(1, 0)]).length;
  return chip(1, length - bare);
}

describe("what one turn may send", () => {
  it("refuses a message past the limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "y".repeat(20_000),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [],
      },
      cookie,
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("admits a message that lands exactly on the limit", async () => {
    // The rule is "past the limit", so the line itself goes through. Without
    // this, an off-by-one refuses a message the browser had just told the
    // user was fine.
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "y".repeat(getAgentConfig().user_message_max_chars),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [],
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("counts each reference to an attachment as one character", async () => {
    // The box counts a reference as the one block the user sees, so the
    // server has to as well: the marker it is written as is longer.
    const { projectId, conversationId, cookie } = await seedOwner();
    const attached = chip(1, 10);
    const references = attachmentMarker(attached.id).repeat(5);

    const res = await post(
      "/api/v1/chat/message",
      {
        message: references + "y".repeat(getAgentConfig().user_message_max_chars - 5),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [attached],
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("refuses more references than one message may carry", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();
    const attached = chip(1, 10);
    const limit = getAgentConfig().user_message_max_references;

    const res = await post(
      "/api/v1/chat/message",
      {
        message: attachmentMarker(attached.id).repeat(limit + 1),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [attached],
      },
      cookie,
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("admits a message that lands exactly on the reference limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();
    const attached = chip(1, 10);

    const res = await post(
      "/api/v1/chat/message",
      {
        message: attachmentMarker(attached.id).repeat(getAgentConfig().user_message_max_references),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [attached],
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("measures the attachments apart from the words", async () => {
    // Each half is under its own limit, and together they are past the limit
    // on the words: the attachments do not eat into what the user may type.
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "y".repeat(getAgentConfig().user_message_max_chars),
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [chip(1, 20_000)],
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("admits attachments that land exactly on their limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "have a look at this",
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [chipWithSection(getAgentConfig().attachment_max_chars)],
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("refuses more attached items than one message may carry", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();
    const max = getAgentConfig().attachment_max_items;

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "have a look at these",
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: Array.from({ length: max + 1 }, (_, i) => chip(i, 1)),
      },
      cookie,
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("refuses attachments past their limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "have a look at this",
        project_id: projectId,
        conversation_id: conversationId,
        attached_chips: [chipWithSection(getAgentConfig().attachment_max_chars + 1)],
      },
      cookie,
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe("what one turn may carry of the user's Spaces (inner#1413)", () => {
  /** A loaded canvas carries what was done to fit it; these requests are over the limit by length alone. */
  const NO_REDUCTION = {
    selected_total: 0,
    selected_attached: 0,
    selected_whole: 0,
    slim: false,
    texts_cut: 0,
    names_only: 0,
    edges_not_listed: 0,
    nodes_not_listed: 0,
    groups_not_listed: 0,
  };

  /**
   * The Spaces a message carries, with the open one holding a given length.
   * @param listed - How many Spaces the list holds.
   * @param contentLength - How long the open Space's content is.
   * @returns The fields to put on the request.
   */
  function spaceFields(listed: number, contentLength: number) {
    const spaces = Array.from({ length: listed }, (_, i) => ({ id: `s${i}`, name: `Space ${i}`, kind: "canvas" }));
    return {
      spaces,
      spaces_total: listed,
      current_space: {
        ...spaces[0],
        state: "loaded",
        content: "x".repeat(contentLength),
        total_chars: contentLength + 1,
        detail: NO_REDUCTION,
      },
    };
  }

  it("admits an open Space whose content lands exactly on its limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "summarise this",
        project_id: projectId,
        conversation_id: conversationId,
        ...spaceFields(1, getAgentConfig().current_space_max_chars),
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("refuses an open Space whose content is past its limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "summarise this",
        project_id: projectId,
        conversation_id: conversationId,
        ...spaceFields(1, getAgentConfig().current_space_max_chars + 1),
      },
      cookie,
    );

    // Named by its length, so this is the limit refusing it and not the
    // request's shape.
    expect(res.status).toBe(422);
    const body = res.json as { error: { message: string } };
    expect(body.error.message).toContain(new Intl.NumberFormat("en").format(getAgentConfig().current_space_max_chars + 1));
  });

  it("admits a Space list that lands exactly on its limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "which Spaces are there?",
        project_id: projectId,
        conversation_id: conversationId,
        ...spaceFields(getAgentConfig().space_list_max_items, 10),
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("refuses a Space list longer than its limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "which Spaces are there?",
        project_id: projectId,
        conversation_id: conversationId,
        ...spaceFields(getAgentConfig().space_list_max_items + 1, 10),
      },
      cookie,
    );

    expect(res.status).toBe(422);
    const body = res.json as { error: { message: string } };
    expect(body.error.message).toContain(String(getAgentConfig().space_list_max_items + 1));
  });
});

describe("what one turn may carry of an open document's blocks (inner#1509)", () => {
  /**
   * An open document whose blocks hold a given length of plain text.
   * @param textLength - How long the blocks' text is, all told.
   * @returns The fields to put on the request.
   */
  function documentFields(textLength: number) {
    const space = { id: "d0", name: "Storyboard", kind: "document" };
    return {
      spaces: [space],
      spaces_total: 1,
      current_space: {
        ...space,
        state: "loaded",
        content: "<!-- b:1 -->\nx",
        total_chars: 14,
        blocks: [{ id: "b1", type: "paragraph", text: "x".repeat(textLength), lossy: false, partial: false }],
      },
    };
  }

  it("admits blocks whose text lands exactly on the open Space's limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "comment on this",
        project_id: projectId,
        conversation_id: conversationId,
        ...documentFields(getAgentConfig().current_space_max_chars),
      },
      cookie,
    );

    expect(res.status).toBe(200);
  });

  it("refuses blocks whose text is past the open Space's limit", async () => {
    const { projectId, conversationId, cookie } = await seedOwner();

    const res = await post(
      "/api/v1/chat/message",
      {
        message: "comment on this",
        project_id: projectId,
        conversation_id: conversationId,
        ...documentFields(getAgentConfig().current_space_max_chars + 1),
      },
      cookie,
    );

    expect(res.status).toBe(422);
    const body = res.json as { error: { message: string } };
    expect(body.error.message).toContain(new Intl.NumberFormat("en").format(getAgentConfig().current_space_max_chars + 1));
  });
});
