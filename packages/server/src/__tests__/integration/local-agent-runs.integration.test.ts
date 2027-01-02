// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A local Agent's runs through the routes, on a real Redis and database
 * (inner#2487 design 4.1 and 6.1, one case for each row of the state table).
 *
 * The program that does the work is on the user's computer. The server queues
 * what the user sends, hands it to that computer's client, keeps the frames
 * the client sends so any page can read them, and writes the reply down. It
 * never waits for the program: a client that is gone is found out when it
 * reconnects without the run, or when the run's lease ends.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, inject, vi } from "vitest";

/** Times a case shortens. */
const lease = vi.hoisted(() => ({ ms: undefined as number | undefined, presence: undefined as number | undefined }));
/** Whether the storage, which lending the tools needs, cannot be had. */
const storage = vi.hoisted(() => ({ down: false }));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    getStorageAdapter: () => (storage.down ? Promise.reject(new Error("no storage")) : actual.getStorageAdapter()),
    getAgentConfig: () => ({
      ...actual.getAgentConfig(),
      ...(lease.ms === undefined ? {} : { local_run_lease_ms: lease.ms }),
      ...(lease.presence === undefined ? {} : { local_computer_presence_ms: lease.presence }),
    }),
  };
});

import type * as CoreModule from "@breatic/core";
import crypto from "node:crypto";
import postgres from "postgres";
import { env, getAgentConfig, getRedis, initCore, loadLocales } from "@breatic/core";
import { initProvider } from "@breatic/domain";
import type { Hono } from "hono";
import { attach, keysOf, listIds, seedOwner, send, stop, sync, takeBack, turnFrames, until } from "./chat-run-harness.js";
import { ask, createLocalAgent, finish, frames, listen, newComputer, present, prose, started, take, type Answered, type Listening, type LocalAgent } from "./local-agent-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
const open: Listening[] = [];

beforeAll(async () => {
  // The key is a placeholder: what a run is told of the models needs one, and nothing here calls them.
  initCore({ ...process.env, WAVESPEED_API_KEY: "unused" });
  initProvider();
  loadLocales();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

afterEach(async () => {
  lease.ms = undefined;
  lease.presence = undefined;
  storage.down = false;
  await Promise.all(open.splice(0).map((client) => client.quit()));
});

/**
 * Open an Agent's computer; it is closed after the case.
 * @param who - The Agent.
 * @param runs - The runs its programs still work on.
 * @returns The client.
 */
async function online(who: LocalAgent, runs: string[] = []): Promise<Listening> {
  const client = await listen(app, who.cookie, who.computer, runs);
  open.push(client);
  return client;
}

/**
 * The stored rows of a conversation.
 * @param c - The conversation.
 * @returns Each row's role, turn and parts, in order.
 */
async function rowsOf(c: string): Promise<Array<{ role: string; turn_index: number; parts: Array<Record<string, unknown>> }>> {
  const rows = await sql<Array<{ role: string; turn_index: number; parts: Array<Record<string, unknown>> }>>`
    SELECT role, turn_index, parts FROM conversation_messages
    WHERE conversation_id = ${c} AND deleted_at IS NULL ORDER BY turn_index, seq
  `;
  return [...rows];
}

/**
 * The ids of the stored messages of a conversation.
 * @param c - The conversation.
 * @returns The ids, in order.
 */
async function rowIds(c: string): Promise<string[]> {
  return (await sql<{ id: string }[]>`SELECT id FROM conversation_messages WHERE conversation_id = ${c} ORDER BY turn_index, seq`).map((row) => row.id);
}

/**
 * An Agent whose computer is online and works on the user's first message.
 * @returns The Agent, its client and its run.
 */
async function working(): Promise<{ who: LocalAgent; client: Listening; runId: string }> {
  const who = await createLocalAgent(app, await seedOwner(sql, app));
  const client = await online(who);
  await send(app, who, { message: "draw a storyboard" });
  await client.next("work");
  const { runId } = await started(app, who);
  return { who, client, runId };
}

describe("sending to a local Agent", () => {
  it("queues the message for its computer and tells that computer only", async () => {
    const owner = await seedOwner(sql, app);
    const who = await createLocalAgent(app, owner);
    const other = await createLocalAgent(app, owner, newComputer("Laptop"));
    const [mine, theirs] = [await online(who), await online(other)];
    const id = crypto.randomUUID();
    const res = await send(app, who, { id, message: "draw a storyboard" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { status: string; running: boolean } }).data).toMatchObject({ status: "queued", running: false });
    expect(await mine.next("work")).toEqual({ type: "work", conversationId: who.conversationId, projectId: who.projectId });
    expect(theirs.heard).toEqual([]);
    expect(await listIds(keysOf(who.conversationId).queue)).toEqual([id]);
    expect(await rowsOf(who.conversationId)).toEqual([]);
  });

  it("waits for a computer that is offline, says so, and is handed over when it comes online", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const id = crypto.randomUUID();
    await send(app, who, { id, message: "later" });
    const waiting = (await (await sync(app, who)).json()) as { data: Record<string, unknown> };
    expect(waiting.data).toMatchObject({ running: false, computer: { name: who.computer.name, online: false } });
    expect((waiting.data.pending as Array<{ id: string }>).map((p) => p.id)).toEqual([id]);
    const client = await online(who);
    expect(await client.next("work")).toMatchObject({ conversationId: who.conversationId });
    expect((await started(app, who)).messages.map((m) => m.text)).toEqual(["later"]);
  });

  it("lets the user take back a message its computer has not started", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const id = crypto.randomUUID();
    await send(app, who, { id });
    expect(await (await takeBack(app, who, id)).json()).toEqual({ data: { status: "removed" } });
    await online(who);
    expect((await take(app, who)).json.data).toEqual({ status: "idle" });
    expect(await rowsOf(who.conversationId)).toEqual([]);
  });

  it("says the computer is offline once its client has gone", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const client = await online(who);
    const state = async (): Promise<unknown> => ((await (await sync(app, who)).json()) as { data: { computer: unknown } }).data.computer;
    expect(await state()).toEqual({ ...who.computer, online: true });
    await client.quit();
    await until(async () => ((await state()) as { online: boolean }).online === false);
  });

  it("goes by what the client says, not by a connection that only looks open", async () => {
    lease.presence = 600;
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const { connection } = await online(who);
    const isOnline = async (): Promise<boolean> => ((await (await sync(app, who)).json()) as { data: { computer: { online: boolean } } }).data.computer.online;
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 250));
      expect((await present(app, who.cookie, who.computer, connection)).status).toBe(200);
      expect(await isOnline()).toBe(true);
    }
    // A lid was closed: nothing is said any more, and the connection is not closed either.
    await until(async () => !(await isOnline()));
  });
});

describe("a run", () => {
  it("writes the user's message down and gives the program its words and the Agent's role", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app), newComputer(), {
      role: { template: "screenwriter", prompt: "You write scripts with a twist." },
    });
    await online(who);
    await send(app, who, { message: "draw a storyboard" });
    const run = await started(app, who);
    expect(run.turnIndex).toBe(1);
    expect(run.messages.map((m) => m.text)).toEqual(["draw a storyboard"]);
    expect(run.instructions).toContain("You write scripts with a twist.");
    expect(run).not.toHaveProperty("history");
    expect(await rowsOf(who.conversationId)).toEqual([
      { role: "user", turn_index: 1, parts: [{ type: "text", text: "draw a storyboard" }] },
    ]);
  });

  it("is told of the tools it is lent, with what each takes, and of none that spends credits on what a program does itself", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    const { tools } = await started(app, who);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["get_canvas_capabilities", "propose_canvas_action", "propose_document_edit", "read_conversation"]));
    for (const name of ["web_search", "web_fetch", "save_image", "ask_user"]) expect(names).not.toContain(name);
    expect(tools.every((tool) => tool.description !== "")).toBe(true);
    const propose = tools.find((tool) => tool.name === "propose_canvas_action")!;
    expect((propose.inputSchema as { required: string[] }).required).toEqual(expect.arrayContaining(["space_id", "generate"]));
  });

  it("is given the role as it stands when the run starts", async () => {
    const { who, runId } = await working();
    await finish(app, who.cookie, runId);
    await ask(app, who.cookie, "PATCH", `/chat/conversations/${who.conversationId}`, { project_id: who.projectId, role: { template: "director", prompt: "You direct." } });
    await send(app, who, { message: "again" });
    expect((await started(app, who)).instructions).toContain("You direct.");
  });

  it("is handed over again when it could not be opened on our side, and does not say that the client went away", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who, { message: "draw a storyboard" });
    storage.down = true;
    expect((await take(app, who)).status).toBe(500);
    storage.down = false;
    await (await online(who)).next("work");
    expect((await started(app, who)).messages.map((m) => m.text)).toEqual(["draw a storyboard"]);
    expect((await rowsOf(who.conversationId)).map((row) => row.role)).toEqual(["user"]);
  });

  it("starts once however many times the computer asks", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await online(who);
    await send(app, who);
    const answers = await Promise.all([take(app, who), take(app, who), take(app, who)]);
    expect(answers.map((a) => a.json.data.status).sort()).toEqual(["running", "running", "start"]);
  });

  it("shows every page its frames from the first, whenever the page opens", async () => {
    const { who, runId } = await working();
    await frames(app, who.cookie, runId, 1, prose("a", "Hello", " there"));
    const early = attach(app, who);
    await frames(app, who.cookie, runId, 2, prose("b", "Done."));
    const late = attach(app, who);
    await finish(app, who.cookie, runId);
    const [first, second] = await Promise.all([early, late]);
    const said = [...prose("a", "Hello", " there"), ...prose("b", "Done.")];
    for (const page of [first, second]) {
      expect(page.status).toBe(200);
      expect(page.frames.find((f) => f.type === "data-run")).toMatchObject({ data: { runId } });
      expect(turnFrames(page.frames)).toEqual([{ type: "start", messageId: expect.any(String) }, ...said, { type: "finish" }]);
    }
    expect(turnFrames(first.frames)).toEqual(turnFrames(second.frames));
  });

  it("keeps one copy of a batch sent twice and asks for the one it is missing", async () => {
    const { who, runId } = await working();
    expect((await frames(app, who.cookie, runId, 1, prose("a", "one"))).json.data.next).toBe(2);
    expect((await frames(app, who.cookie, runId, 1, prose("a", "one"))).json.data.next).toBe(2);
    expect((await frames(app, who.cookie, runId, 3, prose("c", "three"))).json.data.next).toBe(2);
    expect((await frames(app, who.cookie, runId, 2, prose("b", "two"))).json.data.next).toBe(3);
    await finish(app, who.cookie, runId);
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "one" }, { type: "text", text: "two" }]);
  });

  it("refuses frames that are not the reply's own", async () => {
    const { who, runId } = await working();
    for (const chunk of [{ type: "start", messageId: "x" }, { type: "finish" }, { type: "data-next-run", data: {} }, { type: "nonsense" }, { type: "text-delta", id: "a" }]) {
      expect((await frames(app, who.cookie, runId, 1, [chunk])).status, JSON.stringify(chunk)).toBe(422);
    }
    expect((await frames(app, who.cookie, runId, 1, prose("a", "fine"))).status).toBe(200);
  });

  it("stores the reply when it ends and lets the conversation go", async () => {
    const { who, runId } = await working();
    await frames(app, who.cookie, runId, 1, [
      { type: "reasoning-start", id: "r" },
      { type: "reasoning-delta", id: "r", delta: "thinking" },
      { type: "reasoning-end", id: "r" },
      { type: "tool-input-available", toolCallId: "t1", toolName: "shell", input: { command: "ls" }, dynamic: true },
      { type: "tool-output-available", toolCallId: "t1", output: "a.png", dynamic: true },
      ...prose("a", "All drawn."),
    ]);
    expect((await finish(app, who.cookie, runId)).status).toBe(200);
    const [, reply] = await rowsOf(who.conversationId);
    expect(reply).toMatchObject({
      role: "assistant",
      turn_index: 1,
      parts: [
        { type: "reasoning", text: "thinking" },
        { type: "tool", toolCallId: "t1", toolName: "shell", input: { command: "ls" }, status: "success", output: "a.png" },
        { type: "text", text: "All drawn." },
      ],
    });
    expect(await getRedis().exists(keysOf(who.conversationId).active)).toBe(0);
    expect((await finish(app, who.cookie, runId)).status).toBe(409);
    expect(await rowsOf(who.conversationId)).toHaveLength(2);
  });

  it("starts the next waiting message once it ends", async () => {
    const { who, client, runId } = await working();
    const id = crypto.randomUUID();
    await send(app, who, { id, message: "and colour it" });
    await finish(app, who.cookie, runId);
    await client.next("work");
    expect((await started(app, who)).messages.map((m) => m.id)).toEqual([id]);
  });

  it("hands its program a message sent while it works", async () => {
    const { who, client, runId } = await working();
    const id = crypto.randomUUID();
    await send(app, who, { id, message: "make it blue" });
    expect(await client.next("signal")).toMatchObject({ runId });
    expect((await frames(app, who.cookie, runId, 1, prose("a", "Drawing."))).json.data.waiting).toBe(1);
    const got = await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/messages`, { have: await rowIds(who.conversationId) });
    expect(got.json.data.messages).toMatchObject([{ id, text: "make it blue" }]);
    await frames(app, who.cookie, runId, 2, prose("b", "Blue now."));
    await finish(app, who.cookie, runId);
    expect((await rowsOf(who.conversationId))[1]!.parts).toMatchObject([
      { type: "text", text: "Drawing." },
      { type: "user-message", id, parts: [{ type: "text", text: "make it blue" }] },
      { type: "text", text: "Blue now." },
    ]);
    expect((await take(app, who)).json.data).toEqual({ status: "idle" });
  });

  it("hands over again a message whose answer never reached the client", async () => {
    const { who, runId } = await working();
    const opening = (await rowIds(who.conversationId))[0]!;
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const fetchMessages = async (have: string[]): Promise<string[]> =>
      (await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/messages`, { have })).json.data.messages.map((m) => m.id);
    await send(app, who, { id: first, message: "make it blue" });
    expect(await fetchMessages([opening])).toEqual([first]);
    // That answer is lost; the client asks again, and another message came meanwhile.
    await send(app, who, { id: second, message: "and bigger" });
    expect(await fetchMessages([opening])).toEqual([first, second]);
    expect(await fetchMessages([opening, first, second])).toEqual([]);
    await finish(app, who.cookie, runId);
    expect((await rowsOf(who.conversationId))[1]!.parts.map((p) => p.id)).toEqual([first, second]);
  });
});

describe("what the rail shows of a local Agent", () => {
  /**
   * Ask for the statuses of a user's Agents.
   * @param who - An Agent of theirs.
   * @returns The answer.
   */
  const statuses = async (who: LocalAgent): Promise<Record<string, string[]>> =>
    (await ask(app, who.cookie, "GET", `/chat/agent-status?project_id=${who.projectId}`)).json.data as unknown as Record<string, string[]>;

  it("is that it waits for the user while its program asks, and works again once answered", async () => {
    const { who, runId } = await working();
    expect(await statuses(who)).toMatchObject({ running_ids: [who.conversationId], awaiting_ids: [], offline_ids: [] });
    await frames(app, who.cookie, runId, 1, [{ type: "data-local-ask", id: "q1", data: { title: "Read ~/ref.png", options: ["once", "deny"] } }]);
    expect(await statuses(who)).toMatchObject({ running_ids: [], awaiting_ids: [who.conversationId] });
    await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/answers`, { ask_id: "q1", option: "once" });
    expect(await statuses(who)).toMatchObject({ running_ids: [who.conversationId], awaiting_ids: [] });
  });

  it("is that its computer is not connected", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    expect((await statuses(who)).offline_ids).toEqual([who.conversationId]);
    await online(who);
    expect((await statuses(who)).offline_ids).toEqual([]);
  });
});

describe("asking the user before touching a file outside the folder", () => {
  const ASK = { type: "data-local-ask", id: "q1", data: { title: "Read ~/Pictures/ref.png", options: ["once", "always", "deny"] } };

  it("reaches the program from any page, and stays until the program has it", async () => {
    const { who, client, runId } = await working();
    await frames(app, who.cookie, runId, 1, [ASK]);
    const answered = await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/answers`, { ask_id: "q1", option: "once" });
    expect(answered.status).toBe(200);
    expect(await client.next("signal")).toMatchObject({ runId });
    const waiting = [{ askId: "q1", option: "once" }];
    expect((await frames(app, who.cookie, runId, 2, [])).json.data.answers).toEqual(waiting);
    expect((await frames(app, who.cookie, runId, 3, [])).json.data.answers).toEqual(waiting);
    expect((await frames(app, who.cookie, runId, 4, [], ["q1"])).json.data.answers).toEqual([]);
  });

  it("is told an answer given while its computer was away", async () => {
    const { who, client, runId } = await working();
    await frames(app, who.cookie, runId, 1, [ASK]);
    await client.quit();
    await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/answers`, { ask_id: "q1", option: "deny" });
    const back = await online(who, [runId]);
    expect(await back.next("signal")).toMatchObject({ runId });
    expect((await frames(app, who.cookie, runId, 2, [])).json.data.answers).toEqual([{ askId: "q1", option: "deny" }]);
  });

  it("takes the first answer and shows it on every page", async () => {
    const { who, runId } = await working();
    await frames(app, who.cookie, runId, 1, [ASK]);
    const page = attach(app, who);
    const answer = (option: string): Promise<Answered> =>
      ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/answers`, { ask_id: "q1", option });
    expect((await answer("once")).status).toBe(200);
    expect((await answer("deny")).status).toBe(409);
    expect((await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/answers`, { ask_id: "nope", option: "once" })).status).toBe(404);
    await finish(app, who.cookie, runId);
    expect((await page).frames.filter((f) => f.type === "data-local-answer")).toMatchObject([{ data: { askId: "q1", option: "once" } }]);
  });
});

describe("stopping", () => {
  it("tells the program, which ends the run as stopped", async () => {
    const { who, client, runId } = await working();
    expect(await (await stop(app, who)).json()).toEqual({ data: { stopped: true } });
    expect(await client.next("signal")).toMatchObject({ runId });
    expect((await frames(app, who.cookie, runId, 1, prose("a", "Half"))).json.data.stop).toBe(true);
    await finish(app, who.cookie, runId, { exit: "stopped" });
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "Half" }, { type: "interrupted" }]);
  });

  it("ends the run by itself when the computer is offline, and refuses what comes later", async () => {
    const { who, client, runId } = await working();
    await frames(app, who.cookie, runId, 1, prose("a", "Half"));
    const next = crypto.randomUUID();
    await send(app, who, { id: next });
    await client.quit();
    await until(async () => ((await (await sync(app, who)).json()) as { data: { computer: { online: boolean } } }).data.computer.online === false);
    await stop(app, who);
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "Half" }, { type: "interrupted" }]);
    expect(await getRedis().exists(keysOf(who.conversationId).active)).toBe(0);
    expect(await listIds(keysOf(who.conversationId).queue)).toEqual([next]);
    const late = await frames(app, who.cookie, runId, 2, prose("b", "more"));
    expect([late.status, late.json.error.reason]).toEqual([409, "run_over"]);
    expect(await rowsOf(who.conversationId)).toHaveLength(2);
  });

  it("ends the run by itself when the computer went offline without acting on it", async () => {
    lease.presence = 300;
    const { who, runId } = await working();
    await frames(app, who.cookie, runId, 1, prose("a", "Half"));
    await stop(app, who);
    await until(async () => {
      await sync(app, who);
      return (await getRedis().exists(keysOf(who.conversationId).active)) === 0;
    });
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "Half" }, { type: "interrupted" }]);
  });

  it("is stopped, not cut off, when the client never came back to end it", async () => {
    const { who, runId } = await working();
    expect((await frames(app, who.cookie, runId, 1, prose("a", "Half"))).status).toBe(200);
    await stop(app, who);
    // Its lease ends.
    await getRedis().del(keysOf(who.conversationId).active);
    await sync(app, who);
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "Half" }, { type: "interrupted" }]);
  });
});

describe("a run whose program misbehaves", () => {
  it("keeps what came before frames that do not follow each other, and lets the conversation go", async () => {
    const { who, runId } = await working();
    await frames(app, who.cookie, runId, 1, [...prose("a", "Fine."), { type: "text-delta", id: "never-opened", delta: "?" }]);
    expect((await finish(app, who.cookie, runId)).status).toBe(200);
    expect((await rowsOf(who.conversationId))[1]!.parts[0]).toEqual({ type: "text", text: "Fine." });
    expect(await getRedis().exists(keysOf(who.conversationId).active)).toBe(0);
  });
});

describe("deleting an Agent that works", () => {
  it("ends its run: the program is told by its next batch, and nothing of it is left waiting", async () => {
    const { who, runId } = await working();
    await send(app, who);
    expect((await ask(app, who.cookie, "DELETE", `/chat/conversations/${who.conversationId}`)).status).toBe(200);
    const late = await frames(app, who.cookie, runId, 1, prose("a", "late"));
    expect([late.status, late.json.error.reason]).toEqual([409, "run_over"]);
    expect(await getRedis().exists(keysOf(who.conversationId).active, keysOf(who.conversationId).queue)).toBe(0);
  });
});

describe("a run that cannot go on", () => {
  it.each(["local_quota", "local_signed_out", "local_folder_missing", "local_no_program", "local_program_failed"])(
    "ends for %s with the reason in the reply, and keeps what waits",
    async (reason) => {
      const { who, runId } = await working();
      const waiting = crypto.randomUUID();
      await send(app, who, { id: waiting });
      await frames(app, who.cookie, runId, 1, prose("a", "Half"));
      expect((await finish(app, who.cookie, runId, { exit: "failed", reason, said: "the program's words", program: "Codex" })).status).toBe(200);
      expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([
        { type: "text", text: "Half" },
        { type: "failed", reason, said: "the program's words", program: "Codex" },
      ]);
      expect(await listIds(keysOf(who.conversationId).queue)).toEqual([waiting]);
      // It would fail the same way: it waits until the user sends again.
      expect((await take(app, who)).json.data).toEqual({ status: "idle" });
      await send(app, who);
      expect((await started(app, who)).messages.map((m) => m.id)[0]).toBe(waiting);
    },
  );

  /** The key that holds back what waits in an Agent. */
  const haltedKey = (conversationId: string): string => `${env.REDIS_KEY_PREFIX}:server:local-run-halted:${conversationId}`;

  /** An Agent whose run failed while another message waits, its client gone. */
  async function failedWithOneWaiting(): Promise<LocalAgent> {
    const { who, client, runId } = await working();
    await send(app, who);
    await finish(app, who.cookie, runId, { exit: "failed", reason: "local_quota" });
    await client.quit();
    return who;
  }

  it("keeps what waits after a failure until the user sends again, whatever they change and however long it takes", async () => {
    const who = await failedWithOneWaiting();
    await online(who);
    expect((await take(app, who)).json.data).toEqual({ status: "idle" });
    const laptop = newComputer("Laptop");
    await ask(app, who.cookie, "PUT", `/local-agent/conversations/${who.conversationId}/computer`, { computer: laptop });
    const moved = { ...who, computer: laptop };
    await online(moved);
    expect((await take(app, moved)).json.data).toEqual({ status: "idle" });
    expect(await getRedis().pttl(haltedKey(who.conversationId))).toBe(-1);
    await send(app, moved);
    expect((await started(app, moved)).messages).toHaveLength(1);
  });

  it("goes on after a failure once the user sends again while its computer is away", async () => {
    const who = await failedWithOneWaiting();
    await send(app, who);
    expect((await online(who)).heard).toMatchObject([{ type: "work", conversationId: who.conversationId }]);
    expect((await started(app, who)).messages).toHaveLength(1);
  });

  it("goes on after a failure once the user sends again, though the waiting area is full and turns that message away", async () => {
    const who = await failedWithOneWaiting();
    const { chat_queue_max } = getAgentConfig();
    const waiting = await getRedis().lrange(keysOf(who.conversationId).queue, 0, -1);
    const more = Array.from({ length: chat_queue_max - waiting.length }, () => JSON.stringify({ ...(JSON.parse(waiting[0]!) as object), id: crypto.randomUUID() }));
    await getRedis().rpush(keysOf(who.conversationId).queue, ...more);
    const client = await online(who);
    const refused = await ask(app, who.cookie, "POST", "/chat/message", { id: crypto.randomUUID(), project_id: who.projectId, conversation_id: who.conversationId, message: "go on" });
    expect(refused).toMatchObject({ status: 409, json: { error: { reason: "queue_full" } } });
    await client.next("work");
    expect((await started(app, who)).messages.length).toBeGreaterThan(0);
  });

  it("holds nothing back in an Agent nothing waits for, nor for one that is deleted", async () => {
    const { who, runId } = await working();
    await finish(app, who.cookie, runId, { exit: "failed", reason: "local_quota" });
    expect(await getRedis().exists(haltedKey(who.conversationId))).toBe(0);
    const other = await failedWithOneWaiting();
    expect(await getRedis().exists(haltedKey(other.conversationId))).toBe(1);
    await ask(app, other.cookie, "DELETE", `/chat/conversations/${other.conversationId}`);
    expect(await getRedis().exists(haltedKey(other.conversationId))).toBe(0);
  });
});

describe("a client that went away", () => {
  const CUT_OFF = [{ type: "text", text: "Half" }, { type: "interrupted", reason: "client_gone" }];

  it("goes on with a run it still has when it reconnects", async () => {
    const { who, client, runId } = await working();
    await frames(app, who.cookie, runId, 1, prose("a", "Half"));
    await client.quit();
    const back = await online(who, [runId]);
    expect((await frames(app, who.cookie, runId, 2, prose("b", "whole"))).status).toBe(200);
    await finish(app, who.cookie, runId);
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual([{ type: "text", text: "Half" }, { type: "text", text: "whole" }]);
    expect(back.heard.filter((e) => e.type === "work")).toEqual([]);
  });

  it("is told of a run that ended while it was away, so its program is stopped at once", async () => {
    const { who, client, runId } = await working();
    await client.quit();
    await until(async () => !((await (await sync(app, who)).json()) as { data: { computer: { online: boolean } } }).data.computer.online);
    await stop(app, who);
    expect((await online(who, [runId])).heard).toEqual([{ type: "signal", runId }]);
  });

  it("ends a run it no longer has as soon as it reconnects, then is handed what waits", async () => {
    const { who, client, runId } = await working();
    await frames(app, who.cookie, runId, 1, prose("a", "Half"));
    const waiting = crypto.randomUUID();
    await send(app, who, { id: waiting });
    await client.quit();
    const back = await online(who);
    expect((await rowsOf(who.conversationId))[1]!.parts).toEqual(CUT_OFF);
    await back.next("work");
    expect((await started(app, who)).messages.map((m) => m.id)).toEqual([waiting]);
  });

  it("does not end the runs of the user's other computer", async () => {
    const { who, runId } = await working();
    const other = await createLocalAgent(app, who, newComputer("Laptop"));
    await online(other);
    expect((await frames(app, who.cookie, runId, 1, prose("a", "still here"))).status).toBe(200);
  });

  it("is over when its lease ends, stored once for whoever looks next, and not run again", async () => {
    const { who, runId } = await working();
    expect((await frames(app, who.cookie, runId, 1, prose("a", "Half"))).status).toBe(200);
    // Renewed for this long only, now that the words are in.
    lease.ms = 300;
    expect((await frames(app, who.cookie, runId, 2, [])).status).toBe(200);
    await until(async () => (await getRedis().exists(keysOf(who.conversationId).active)) === 0);
    await Promise.all([sync(app, who), sync(app, who)]);
    const rows = await rowsOf(who.conversationId);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.parts).toEqual(CUT_OFF);
    expect((await frames(app, who.cookie, runId, 3, prose("b", "late"))).status).toBe(409);
    expect((await take(app, who)).json.data).toEqual({ status: "idle" });
  });

  it("keeps the lease for as long as frames come", async () => {
    lease.ms = 600;
    const { who, runId } = await working();
    for (let seq = 1; seq <= 5; seq++) {
      await new Promise((r) => setTimeout(r, 250));
      expect((await frames(app, who.cookie, runId, seq, [])).status).toBe(200);
    }
  });
});
