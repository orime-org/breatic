// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Who a local Agent works for, where it runs, and what it costs (inner#2487
 * design 4.2, 4.3 and 6.2).
 *
 * An Agent belongs to one user, and only the computer it is on may take its
 * work. The program thinks on the user's own account, so nothing is checked
 * or charged when it runs; payments are on here with nothing in the balance.
 */
import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, loadLocales } from "@breatic/core";
import { initProvider } from "@breatic/domain";
import type { Hono } from "hono";
import { seedOwner, send, sync, type Seeded } from "./chat-run-harness.js";
import { addMember, seedUser } from "./agent-rail-harness.js";
import { ask, createLocalAgent, finish, frames, listen, newComputer, prose, started, take } from "./local-agent-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  // Placeholders satisfy the config's check; nothing here reaches Stripe.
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

/**
 * Another member of an owner's project.
 * @param who - The owner.
 * @param role - The member's role.
 * @returns The member.
 */
async function member(who: Seeded, role: "editor" | "viewer"): Promise<{ userId: string; cookie: string }> {
  const user = await seedUser(sql);
  const [project] = await sql<{ studio_id: string }[]>`SELECT studio_id FROM projects WHERE id = ${who.projectId}`;
  await addMember(sql, { ...who, studioId: project!.studio_id }, user.userId, role);
  return user;
}

describe("creating an Agent", () => {
  it("runs online unless told otherwise", async () => {
    const who = await seedOwner(sql, app);
    const res = await ask(app, who.cookie, "POST", "/chat/conversations", { project_id: who.projectId });
    expect(res.json.data).toMatchObject({ runsOn: "online", computerId: null, computerName: null });
  });

  it("keeps the computer a local one runs on, with its role", async () => {
    const who = await seedOwner(sql, app);
    const computer = newComputer("Edit bay");
    const agent = await createLocalAgent(app, who, computer, { title: "Shot lister", role: { template: "director", prompt: "You direct." } });
    const list = await ask(app, who.cookie, "GET", `/chat/conversations?project_id=${who.projectId}&limit=10`);
    expect(list.json.data.conversations.find((c) => c.id === agent.conversationId)).toMatchObject({
      title: "Shot lister",
      role: { template: "director", prompt: "You direct." },
      runsOn: "local",
      computerId: computer.id,
      computerName: "Edit bay",
    });
  });

  it("refuses a local one with no computer, and an online one with one", async () => {
    const who = await seedOwner(sql, app);
    const create = async (body: Record<string, unknown>): Promise<number> =>
      (await ask(app, who.cookie, "POST", "/chat/conversations", { project_id: who.projectId, ...body })).status;
    expect(await create({ runs_on: "local" })).toBe(422);
    expect(await create({ runs_on: "online", computer: newComputer() })).toBe(422);
    expect(await create({ runs_on: "elsewhere" })).toBe(422);
  });

  it("is never stored local without a computer, or online with one", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await expect(sql`UPDATE conversations SET computer_id = NULL WHERE id = ${who.conversationId}`).rejects.toThrow(/check constraint/);
    await expect(sql`UPDATE conversations SET runs_on = 'online' WHERE id = ${who.conversationId}`).rejects.toThrow(/check constraint/);
  });

  it("cannot change where it runs afterwards", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await ask(app, who.cookie, "PATCH", `/chat/conversations/${who.conversationId}`, { title: "Renamed", runs_on: "online" });
    const [row] = await sql<{ runs_on: string }[]>`SELECT runs_on FROM conversations WHERE id = ${who.conversationId}`;
    expect(row!.runs_on).toBe("local");
  });
});

describe("whose work a computer may take", () => {
  it("is only its own user's", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const editor = await member(who, "editor");
    const client = await listen(app, editor.cookie, who.computer);
    await send(app, who);
    expect((await take(app, { ...who, cookie: editor.cookie })).status).toBe(404);
    expect(client.heard).toEqual([]);
    const run = await started(app, who);
    for (const reach of [
      frames(app, editor.cookie, run.runId, 1, prose("a", "x")),
      finish(app, editor.cookie, run.runId),
      ask(app, editor.cookie, "POST", `/local-agent/runs/${run.runId}/messages`, { have: [] }),
      ask(app, editor.cookie, "POST", `/local-agent/runs/${run.runId}/answers`, { ask_id: "q", option: "once" }),
      ask(app, editor.cookie, "POST", `/local-agent/runs/${run.runId}/tools/get_canvas_capabilities`, { input: {} }),
    ]) expect((await reach).status).toBe(404);
    expect((await frames(app, who.cookie, run.runId, 1, prose("a", "x"))).status).toBe(200);
    await client.quit();
  });

  it("is only the Agents on it, and never an online Agent's", async () => {
    const owner = await seedOwner(sql, app);
    const who = await createLocalAgent(app, owner);
    await send(app, who);
    expect((await take(app, { ...who, computer: newComputer() })).status).toBe(409);
    expect((await take(app, { ...owner, computer: who.computer })).status).toBe(409);
  });

  it("ends with the user's right to edit the Project", async () => {
    const owner = await seedOwner(sql, app);
    const editor = await member(owner, "editor");
    const who = await createLocalAgent(app, { ...owner, ...editor });
    await send(app, who);
    await sql`UPDATE project_members SET role = 'viewer' WHERE project_id = ${owner.projectId} AND user_id = ${editor.userId}`;
    expect((await take(app, who)).status).toBe(403);
  });

  it("ends its tools with that right too, while a run goes on", async () => {
    const owner = await seedOwner(sql, app);
    const editor = await member(owner, "editor");
    const who = await createLocalAgent(app, { ...owner, ...editor });
    await send(app, who);
    const { runId } = await started(app, who);
    const call = (): ReturnType<typeof ask> => ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/get_canvas_capabilities`, { input: {} });
    expect((await call()).json.data.output).toBeDefined();
    await sql`UPDATE project_members SET role = 'viewer' WHERE project_id = ${owner.projectId} AND user_id = ${editor.userId}`;
    const refused = (await call()).json.data;
    expect(refused.output).toBeUndefined();
    expect(refused.error).toBeTruthy();
  });

  it("needs a signed-in user", async () => {
    const res = await app.request(`/api/v1/local-agent/events?computer_id=${crypto.randomUUID()}&computer_name=x&connection=${crypto.randomUUID()}`);
    expect(res.status).toBe(401);
  });
});

describe("moving an Agent to the computer in front of the user", () => {
  it("lets that computer take its work, and gives it what was said before", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who, { message: "the hero is called Mei" });
    const run = await started(app, who);
    await frames(app, who.cookie, run.runId, 1, prose("a", "Noted: Mei."));
    await finish(app, who.cookie, run.runId);
    const laptop = newComputer("Laptop");
    const moved = await ask(app, who.cookie, "PUT", `/local-agent/conversations/${who.conversationId}/computer`, { computer: laptop });
    expect(moved.status).toBe(200);
    await send(app, who, { message: "what is she called?" });
    expect((await take(app, who)).status).toBe(409);
    const taken = await take(app, { ...who, computer: laptop });
    const [project] = await sql<{ name: string }[]>`SELECT name FROM projects WHERE id = ${who.projectId}`;
    expect(taken.json.data).toMatchObject({ status: "start", projectName: project!.name });
    expect(taken.json.data.history).toContain("the hero is called Mei");
    expect(taken.json.data.history).toContain("Noted: Mei.");
    expect(taken.json.data.history).not.toContain("what is she called?");
  });

  it("gives it what was asked and how the reply ended when the reply is longer than there is room for", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who, { message: "tell me everything" });
    const run = await started(app, who);
    const steps = Array.from({ length: 4 }, (_, i) => prose(`p${i}`, `Step ${i}. ${"She walks on. ".repeat(700)}`)).flat();
    await frames(app, who.cookie, run.runId, 1, [...steps, ...prose("last", "Plan A, plan B or plan C?")]);
    await finish(app, who.cookie, run.runId);
    await send(app, who, { message: "plan B" });
    const { history } = await started(app, who);
    expect(history).toMatch(/^user: tell me everything\n\nassistant: \[\d+ characters before this cut\]/);
    expect(history).toMatch(/Plan A, plan B or plan C\?$/);
    expect(history!.length).toBeLessThan(16_100);
  });

  it("gives it what the user asked for while the Agent worked, however long the reply grew after", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who, { message: "make a poster" });
    const run = await started(app, who);
    const added = crypto.randomUUID();
    await frames(app, who.cookie, run.runId, 1, prose("a", "On it."));
    await send(app, who, { id: added, message: "no, make it a red video" });
    await ask(app, who.cookie, "POST", `/local-agent/runs/${run.runId}/messages`, { have: run.messages.map((m) => m.id) });
    // One text longer than the chat records show whole.
    await frames(app, who.cookie, run.runId, 2, prose("b", `${"\u5b57".repeat(30_000)} Plan A, B or C?`));
    await finish(app, who.cookie, run.runId);
    await send(app, who, { message: "plan B" });
    const { history } = await started(app, who);
    expect(history).toMatch(/^user: make a poster\n\nassistant: On it\.\n\nuser: no, make it a red video\n\nassistant: \[\d+ characters before this cut\]/);
    expect(history).toMatch(/Plan A, B or C\?$/);
    expect(history!.length).toBeLessThan(16_100);
  });

  it.each([
    ["one very long message", [14_000]],
    ["several long messages", [4_900, 4_900, 4_900]],
  ])("gives it %s of the user's whole when everything fits", async (_what, lengths) => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    for (const length of lengths) {
      await send(app, who, { message: "x".repeat(length) });
      const run = await started(app, who);
      await frames(app, who.cookie, run.runId, 1, prose("a", "Read."));
      await finish(app, who.cookie, run.runId);
    }
    await send(app, who, { message: "go on" });
    const { history } = await started(app, who);
    expect(history).toBe(lengths.map((length) => `user: ${"x".repeat(length)}\n\nassistant: Read.`).join("\n\n"));
  });

  it("gives it what was asked before a very long message too, and says what is left out between", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const turns = [["the hero is Mei", "Noted."], ["look at this", "Read. ".repeat(3500)], [`the script: ${"She walks on. ".repeat(900)}`, "I read it all."]] as const;
    for (const [message, reply] of turns) {
      await send(app, who, { message });
      const run = await started(app, who);
      await frames(app, who.cookie, run.runId, 1, prose("a", reply));
      await finish(app, who.cookie, run.runId);
    }
    await send(app, who, { message: "go on" });
    const { history } = await started(app, who);
    expect(history).toContain("user: the script: She walks on.");
    expect(history).toMatch(/I read it all\.$/);
    expect(history).toMatch(/assistant: \[\d+ characters before this cut\]/);
    expect(history!.length).toBeLessThan(16_100);
  });

  it("is refused while the Agent works", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    await started(app, who);
    const moved = await ask(app, who.cookie, "PUT", `/local-agent/conversations/${who.conversationId}/computer`, { computer: newComputer() });
    expect([moved.status, moved.json.error.reason]).toEqual([409, "turn_busy"]);
  });

  it("is refused for an online Agent and for another user's", async () => {
    const owner = await seedOwner(sql, app);
    const who = await createLocalAgent(app, owner);
    const editor = await member(owner, "editor");
    const move = async (cookie: string, id: string): Promise<number> =>
      (await ask(app, cookie, "PUT", `/local-agent/conversations/${id}/computer`, { computer: newComputer() })).status;
    expect(await move(owner.cookie, owner.conversationId)).toBe(409);
    expect(await move(editor.cookie, who.conversationId)).toBe(404);
  });

  it("follows a computer that was renamed", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    const client = await listen(app, who.cookie, { ...who.computer, name: "New name" });
    const state = (await (await sync(app, who)).json()) as { data: { computer: unknown } };
    expect(state.data.computer).toEqual({ id: who.computer.id, name: "New name", online: true });
    await client.quit();
  });
});

describe("what a local Agent costs", () => {
  it("runs with nothing in the balance and charges nothing", async () => {
    const owner = await seedOwner(sql, app);
    expect((await send(app, owner)).status).toBe(402);
    const who = await createLocalAgent(app, owner);
    expect((await send(app, who)).status).toBe(200);
    const run = await started(app, who);
    await frames(app, who.cookie, run.runId, 1, prose("a", "Free."));
    expect((await finish(app, who.cookie, run.runId)).status).toBe(200);
    const [usage] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_usage_records WHERE actor_user_id = ${who.userId}`;
    expect(usage!.n).toBe(0);
  });
});

describe("the tools a local Agent is lent", () => {
  it("answers a lookup with what an online Agent is told", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    const { runId } = await started(app, who);
    const res = await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/get_canvas_capabilities`, { input: {} });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.json.data.output)).toContain("image");
  });

  it("refuses arguments the tool does not take, in words the program can act on", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    const { runId } = await started(app, who);
    const res = await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/get_skill`, { input: { name: 7 } });
    expect(res.status).toBe(200);
    expect(res.json.data.error).toContain("name");
  });

  it.each(["web_search", "web_fetch", "search_images", "save_image", "ask_user", "no_such_tool"])("does not lend %s", async (name) => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    const { runId } = await started(app, who);
    expect((await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/${name}`, { input: {} })).status).toBe(404);
  });

  it("lends nothing once the run is over", async () => {
    const who = await createLocalAgent(app, await seedOwner(sql, app));
    await send(app, who);
    const { runId } = await started(app, who);
    await finish(app, who.cookie, runId);
    expect((await ask(app, who.cookie, "POST", `/local-agent/runs/${runId}/tools/get_canvas_capabilities`, { input: {} })).status).toBe(409);
  });
});
