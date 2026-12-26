// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the local-Agent suites share (inner#2487): an Agent that runs on one of
 * the user's computers, and that computer's client as the server sees it --
 * the event stream it listens on, the runs it takes, the frames it sends and
 * how it ends them.
 */
import crypto from "node:crypto";
import type { Hono } from "hono";
import type { Seeded } from "./chat-run-harness.js";

/** One of the user's computers. */
export interface Computer {
  id: string;
  name: string;
}

/**
 * A computer no other case uses.
 * @param name - What it is called.
 * @returns The computer.
 */
export function newComputer(name = "Studio Mac"): Computer {
  return { id: crypto.randomUUID(), name };
}

/** An owner's local Agent: the conversation is the Agent's, and `computer` is where it runs. */
export type LocalAgent = Seeded & { computer: Computer };

/** Every field the routes these suites call answer with; each route fills its own. */
interface Answer {
  id: string;
  status: string;
  runId: string;
  /** The batch a client is to send next. */
  next: number;
  stop: boolean;
  answers: Array<{ askId: string; option: string }>;
  /** How many messages wait for the run. */
  waiting: number;
  messages: Array<{ id: string; text: string }>;
  history: string;
  output: unknown;
  error: string;
  conversations: Array<{ id: string }>;
}

/** A status with its parsed body: `data` when the server did it, `error` when it did not. */
export interface Answered {
  status: number;
  json: { data: Answer; error: { reason?: string } };
}

/**
 * Send JSON to the server.
 * @param app - The server app.
 * @param cookie - Who asks.
 * @param method - The HTTP method.
 * @param path - The path under `/api/v1`.
 * @param payload - The body.
 * @returns The status and the parsed body.
 */
export async function ask(
  app: Hono,
  cookie: string,
  method: string,
  path: string,
  payload?: unknown,
): Promise<Answered> {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie, "Idempotency-Key": crypto.randomUUID() },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const text = await res.text();
  const isJson = res.headers.get("content-type")?.includes("application/json") === true;
  return { status: res.status, json: (isJson ? JSON.parse(text) : {}) as Answered["json"] };
}

/**
 * Create a local Agent for an owner.
 * @param app - The server app.
 * @param who - The owner.
 * @param computer - Where it runs.
 * @param extra - More of the create dialog's fields.
 * @returns The owner, speaking in the new Agent's conversation.
 * @throws {Error} When the server refuses to create it.
 */
export async function createLocalAgent(
  app: Hono,
  who: Seeded,
  computer: Computer = newComputer(),
  extra: Record<string, unknown> = {},
): Promise<LocalAgent> {
  const res = await ask(app, who.cookie, "POST", "/chat/conversations", {
    project_id: who.projectId,
    runs_on: "local",
    computer,
    ...extra,
  });
  if (res.status !== 200) throw new Error(`create answered ${res.status}: ${JSON.stringify(res.json)}`);
  return { ...who, conversationId: res.json.data.id, computer };
}

/** One event the client hears. */
export interface ClientEvent {
  type: "ready" | "work" | "signal";
  conversationId?: string;
  projectId?: string;
  runId?: string;
}

/** A client listening for work. */
export interface Listening {
  /** Every event heard so far. */
  heard: ClientEvent[];
  /** The id the client gave this connection. */
  connection: string;
  /** Wait for an event already heard or still to come; it is taken off `heard`. */
  next(type: ClientEvent["type"], ms?: number): Promise<ClientEvent>;
  /** Quit the client: its connection drops. */
  quit(): Promise<void>;
}

/**
 * Open a computer's event stream and wait until the server has taken it in.
 * @param app - The server app.
 * @param cookie - The signed-in user.
 * @param computer - The computer.
 * @param runs - The runs its programs are still working on.
 * @param mended - Whether the user changed what may have stopped an Agent.
 * @returns The open stream.
 * @throws {Error} When the server refuses the stream.
 */
export async function listen(app: Hono, cookie: string, computer: Computer, runs: readonly string[] = [], mended = false): Promise<Listening> {
  const connection = crypto.randomUUID();
  const query = new URLSearchParams({ computer_id: computer.id, computer_name: computer.name, connection });
  for (const run of runs) query.append("run", run);
  if (mended) query.set("mended", "1");
  const gone = new AbortController();
  const res = await app.request(`/api/v1/local-agent/events?${query}`, { headers: { Cookie: cookie }, signal: gone.signal });
  if (res.status !== 200 || res.body === null) throw new Error(`events answered ${res.status}: ${await res.text()}`);
  const heard: ClientEvent[] = [];
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const blocks = (rest + value).split("\n\n");
      rest = blocks.pop()!;
      for (const block of blocks) if (block.startsWith("data: ")) heard.push(JSON.parse(block.slice("data: ".length)) as ClientEvent);
    }
  })().catch(() => undefined);
  const listening: Listening = {
    heard,
    connection,
    async next(type, ms = 5_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const at = heard.findIndex((e) => e.type === type);
        if (at >= 0) return heard.splice(at, 1)[0]!;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`the client never heard "${type}"`);
    },
    async quit() {
      gone.abort();
      await reader.cancel().catch(() => undefined);
    },
  };
  await listening.next("ready");
  return listening;
}

/**
 * Say a computer's client is there, as it does while it listens.
 * @param app - The server app.
 * @param cookie - The signed-in user.
 * @param computer - The computer.
 * @param connection - The connection it listens on.
 * @returns The answer.
 */
export async function present(app: Hono, cookie: string, computer: Computer, connection: string): Promise<Answered> {
  return ask(app, cookie, "POST", "/local-agent/presence", { computer_id: computer.id, connection });
}

/** What the server hands a client that takes a run. */
export interface TakenRun {
  status: "start" | "running" | "idle";
  runId: string;
  turnIndex: number;
  messages: Array<{ id: string; text: string; files: Array<{ name: string; url: string }> }>;
  instructions: string;
  history?: string;
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
}

/**
 * Take the Agent's waiting work, as its computer.
 * @param app - The server app.
 * @param who - The Agent.
 * @param extra - More of the request.
 * @returns The answer.
 */
export async function take(app: Hono, who: LocalAgent, extra: Record<string, unknown> = {}): Promise<Answered> {
  return ask(app, who.cookie, "POST", "/local-agent/runs", {
    conversation_id: who.conversationId,
    computer_id: who.computer.id,
    ...extra,
  });
}

/**
 * Take the Agent's waiting work, which must be there.
 * @param app - The server app.
 * @param who - The Agent.
 * @returns The run.
 * @throws {Error} When no run started.
 */
export async function started(app: Hono, who: LocalAgent): Promise<TakenRun> {
  const res = await take(app, who);
  if (res.json.data?.status !== "start") throw new Error(`take answered ${res.status}: ${JSON.stringify(res.json)}`);
  return res.json.data as unknown as TakenRun;
}

/**
 * Send a run's next batch of frames.
 * @param app - The server app.
 * @param cookie - The signed-in user.
 * @param runId - The run.
 * @param seq - The batch's number, from 1.
 * @param chunks - The frames.
 * @param handled - The answers the client has handed to its program.
 * @returns The answer: `{ next, stop, answers, waiting }`.
 */
export async function frames(
  app: Hono,
  cookie: string,
  runId: string,
  seq: number,
  chunks: unknown[],
  handled: string[] = [],
): Promise<Answered> {
  return ask(app, cookie, "POST", `/local-agent/runs/${runId}/frames`, { seq, chunks, handled });
}

/**
 * End a run.
 * @param app - The server app.
 * @param cookie - The signed-in user.
 * @param runId - The run.
 * @param ending - How it ended.
 * @returns The answer.
 */
export async function finish(app: Hono, cookie: string, runId: string, ending: Record<string, unknown> = { exit: "completed" }): Promise<Answered> {
  return ask(app, cookie, "POST", `/local-agent/runs/${runId}/finish`, ending);
}

/**
 * The frames of one stretch of prose.
 * @param id - The stretch.
 * @param pieces - Its deltas.
 * @returns The frames.
 */
export function prose(id: string, ...pieces: string[]): Array<Record<string, unknown>> {
  return [{ type: "text-start", id }, ...pieces.map((delta) => ({ type: "text-delta", id, delta })), { type: "text-end", id }];
}
