// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A program of the Agent Client Protocol as a local Agent's (inner#2487). It
 * keeps to the Project's folder by asking: what lies in the folder and our own
 * tools are allowed at once, the rest the user is asked.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { z } from "zod";
import type { LocalAskOption, LocalToolKind } from "@breatic/shared";
import { ending, failed, openingText, shownPath, toolEnd, whenItEnds, type Going, type Launch, type Turn, type TurnListener } from "@desktop/main/local-agents/adapter.js";
import { isInside } from "@desktop/main/local-agents/folders.js";
import { TOOLS_BRIDGE } from "@desktop/main/local-agents/mcp.js";
import { env, GROUP, lastWords, rpc, RpcError, stopper, type Rpc, type RpcListener } from "@desktop/main/local-agents/process.js";

/** What its tools do, by the protocol's kinds. */
const KINDS: Record<string, LocalToolKind> = { execute: "command", edit: "write", delete: "write", move: "write", read: "read", search: "read", fetch: "web" };
/** The protocol's code for a program that is not signed in. */
const AUTH_REQUIRED = -32000;
/** How long a program may take to say hello. */
const HELLO_MS = 60_000;

/** A way to sign in a program offers. */
const MethodSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().default("agent"),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});
export type AcpMethod = z.infer<typeof MethodSchema>;

/** What a program can do, as far as it matters here. */
interface Capabilities {
  loadSession?: boolean;
  sessionCapabilities?: { resume?: unknown; systemPrompt?: unknown };
}

/** A program that has said hello. */
export interface AcpConnection {
  child: ChildProcess;
  io: Rpc;
  capabilities: Capabilities;
  methods: AcpMethod[];
  stop(): void;
}

/**
 * Whether a program refused because nobody is signed in to it.
 * @param error - The refusal.
 * @returns True when so.
 */
export function needsSignIn(error: unknown): boolean {
  return error instanceof RpcError && error.code === AUTH_REQUIRED;
}

/**
 * Start a program and say hello.
 * @param launch - How it is started.
 * @param cwd - The folder it works in.
 * @param who - How the app introduces itself.
 * @param who.name - Its id.
 * @param who.title - Its name.
 * @param who.version - Its version.
 * @param on - Hears what the program says of its own accord.
 * @returns The program, starting, and the connection once it has answered.
 */
export function connect(launch: Launch, cwd: string, who: { name: string; title: string; version: string }, on: RpcListener): { child: ChildProcess; stop(): void; ready: Promise<AcpConnection> } {
  const child = spawn(launch.command, launch.args, { cwd, env: { ...env(), ...launch.env }, stdio: ["pipe", "pipe", "pipe"], ...GROUP });
  const stop = stopper(child);
  const io = rpc(child, on);
  // A sign-in in a terminal window is opened on macOS only.
  const terminal = process.platform === "darwin";
  /**
   * Say hello.
   * @returns The connection.
   * @throws {Error} when the program speaks another version of the protocol.
   */
  const hello = async (): Promise<AcpConnection> => {
    const late = setTimeout(stop, HELLO_MS);
    try {
      const answer = await io.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal } },
        clientInfo: { name: who.name, title: who.title, version: who.version },
      });
      if (answer["protocolVersion"] !== 1) throw new Error(`the program speaks version ${String(answer["protocolVersion"])} of the Agent Client Protocol, and ${who.title} version 1`);
      const methods = z.array(z.unknown()).catch([]).parse(answer["authMethods"]).flatMap((one) => MethodSchema.safeParse(one).data ?? []);
      return { child, io, capabilities: (answer["agentCapabilities"] ?? {}), methods: methods.filter(({ type }) => type === "agent" || (type === "terminal" && terminal)), stop };
    } catch (error) {
      stop();
      throw error;
    } finally {
      clearTimeout(late);
    }
  };
  return { child, stop, ready: hello() };
}

/** A tool use, as far as it is read here. */
interface ToolCall {
  toolCallId?: string;
  name?: string;
  title?: string;
  kind?: string | null;
  status?: string;
  locations?: Array<{ path: string }> | null;
  rawInput?: unknown;
  content?: Array<{ type: string; content?: { type?: string; text?: string } }> | null;
}

/** One thing it says of a session. */
type Update = Omit<ToolCall, "content"> & { sessionUpdate: string; messageId?: string; content?: unknown };

/**
 * Run a turn with a program of the Agent Client Protocol.
 * @param turn - The turn.
 * @param on - Hears of it.
 * @returns The turn going on.
 */
export function runAcp(turn: Turn, on: TurnListener): Going {
  // What a program plays back of a session it takes up is not part of this turn.
  let listening = false;
  let block = 0;
  let speaking: string | null = null;
  const calls = new Map<string, ToolCall>();
  const told = new Set<string>();

  /**
   * Whether a tool use is of ours, which programs show under names of their own
   * making. Ours work on no files: one that does goes by where they lie.
   * @param call - The tool use.
   * @returns True when so.
   */
  const isOwn = (call: ToolCall): boolean => call.kind !== "execute" && !call.locations?.length && turn.toolNames.some((name) => new RegExp(`(^|[^a-z])${name}([^a-z]|$)`).test(call.title ?? ""));

  /**
   * What a tool use works on: its files, or what the program calls it.
   * @param call - The tool use.
   * @returns The words; none when the program says no more than the tool's name.
   */
  const detailOf = (call: ToolCall): string => {
    const tool = KINDS[call.kind ?? ""];
    if ((tool === "read" || tool === "write") && call.locations?.length) return call.locations.map(({ path }) => shownPath(turn.cwd, resolve(turn.cwd, path))).join("\n");
    return call.title === undefined || call.title === call.name ? "" : call.title;
  };

  /**
   * Answer its asking to do something.
   * @param call - What it wants to do.
   * @param options - What it takes for an answer.
   * @returns The answer.
   */
  const permit = async (call: ToolCall, options: Array<{ optionId: string; kind: string }>): Promise<unknown> => {
    /**
     * The first of some kinds of answer that it takes.
     * @param kinds - The kinds.
     * @returns The answer.
     */
    const pick = (...kinds: string[]): unknown => {
      const option = kinds.map((kind) => options.find((one) => one.kind === kind)).find(Boolean);
      return { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } };
    };
    const places = (call.locations ?? []).map(({ path }) => resolve(turn.cwd, path));
    const inside = places.length > 0 && places.every((path) => isInside(turn.cwd, path));
    if (isOwn(call) || (call.kind !== "execute" && inside)) return pick("allow_once", "allow_always");
    const command = (call.rawInput as { command?: unknown } | undefined)?.command;
    const words = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : "";
    const about = [call.title ?? "", ...(call.kind === "execute" ? [] : places), words];
    const title = [...new Set(about.filter(Boolean))].join("\n").slice(0, 4000) || "?";
    const offered: LocalAskOption[] = ["once", ...(options.some(({ kind }) => kind === "allow_always") ? (["always"] as const) : []), "deny"];
    const answer = await on.ask(title, offered);
    if (answer === "once") return pick("allow_once", "allow_always");
    return answer === "always" ? pick("allow_always") : pick("reject_once", "reject_always");
  };

  const agent = connect(turn.launch, turn.cwd, turn, {
    notification: (method, params) => {
      if (method !== "session/update" || !listening) return;
      const update = params["update"] as Update;
      const part = update.content as { type?: string; text?: string } | undefined;
      const said = part?.type === "text" ? part.text : undefined;
      if ((update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") && said) {
        const kind = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
        // Each message is a piece of its own, as is what it says after using a tool.
        const now = `${kind}:${update.messageId ?? ""}`;
        if (speaking !== now) block += 1;
        speaking = now;
        on.event({ kind, block: String(block), text: said });
      }
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
      speaking = null;
      const id = update.toolCallId ?? "";
      const call = { ...calls.get(id), ...update } as ToolCall;
      calls.set(id, call);
      if (isOwn(call)) return;
      // What it works on may come only once it runs.
      if (call.status === "pending") return;
      if (!told.has(id)) on.event({ kind: "tool", id, tool: KINDS[call.kind ?? ""] ?? "other", detail: detailOf(call) });
      told.add(id);
      if (update.status === "completed" || update.status === "failed") {
        const output = (call.content ?? []).map((one) => one.content?.text ?? "").filter(Boolean).join("\n");
        on.event(toolEnd(id, output, update.status === "failed"));
      }
    },
    request: (method, params) => {
      if (method !== "session/request_permission") return Promise.reject(new RpcError(`unknown method ${method}`, -32601));
      const call = params["toolCall"] as ToolCall;
      return permit({ ...calls.get(call.toolCallId ?? ""), ...call }, params["options"] as Array<{ optionId: string; kind: string }>);
    },
  });
  const end = ending(on, agent.stop);
  whenItEnds(agent.child, agent.stop, lastWords(agent.child), end);

  void (async () => {
    const { io, capabilities } = await agent.ready;
    const can = capabilities.sessionCapabilities ?? {};
    const options = {
      cwd: turn.cwd,
      mcpServers: [{ name: turn.name, command: process.execPath, args: ["-e", TOOLS_BRIDGE], env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }, { name: "TOOLS_ADDRESS", value: turn.toolsAddress }] }],
      ...(can.systemPrompt ? { systemPrompt: { mode: "append", content: [{ type: "text", text: turn.instructions }] } } : {}),
    };
    const again = can.resume ? "session/resume" : capabilities.loadSession ? "session/load" : null;
    const resumed = turn.session && again ? await io.request(again, { ...options, sessionId: turn.session }).then(() => true, () => false) : false;
    const sessionId = resumed ? turn.session! : ((await io.request("session/new", options))["sessionId"] as string);
    on.session(sessionId);
    listening = true;
    // A program that takes no system prompt gets the role with every turn.
    const role = can.systemPrompt ? [] : [{ type: "text", text: `<instructions>\n${turn.instructions}\n</instructions>` }];
    const { stopReason } = await io.request("session/prompt", { sessionId, prompt: [...role, { type: "text", text: resumed ? turn.text : openingText(turn) }] });
    // Some end the turn as cancelled when the user does not allow something.
    end(stopReason === "end_turn" || stopReason === "cancelled" ? { kind: "done" } : failed("local_program_failed", String(stopReason)));
  })().catch((error: unknown) => end(failed(needsSignIn(error) ? "local_signed_out" : "local_program_failed", error instanceof Error ? error.message : String(error))));

  return { stop: agent.stop };
}
