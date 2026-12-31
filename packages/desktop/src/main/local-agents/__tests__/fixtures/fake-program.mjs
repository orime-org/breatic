// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stands in for Claude Code, Codex or a program of the Agent Client Protocol
 * in the adapters' tests: `node fake-program.mjs <kind> <script> ...`. It
 * writes what it was started with and told to FAKE_LOG, and for Claude Code and
 * Codex plays back an output recorded from the real program.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [, , kind, script, ...args] = process.argv;
const log = (entry) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`);
const say = (message) => process.stdout.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
const recorded = (name) => readFileSync(new URL(`./${name}.jsonl`, import.meta.url), "utf8").trim().split("\n");
/** What git says the user is called in the settings it reads; they are gone with the run. */
const called = (settings) => {
  try {
    return execFileSync("git", ["config", "--file", settings, "--includes", "user.name"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};
const file = args[args.indexOf("--append-system-prompt-file") + 1];
log({ args, argv0: process.argv0, cwd: process.cwd(), env: process.env, ...(kind === "claude" ? { instructions: readFileSync(file, "utf8"), called: called(JSON.parse(args[args.indexOf("--settings") + 1]).env?.GIT_CONFIG_GLOBAL ?? "") } : {}) });
if (script === "dies") {
  // It falls over while something it started still holds its output.
  spawn("sleep", ["20"], { stdio: ["ignore", "inherit", "inherit"] }).unref();
  process.stderr.write("killed", () => process.exit(4));
}
const told = createInterface({ input: process.stdin });
/** Where signing in leaves its mark. */
const mark = `${process.env.FAKE_LOG}.signed-in`;
if (args.includes("--sign-in")) {
  writeFileSync(mark, "");
  process.exit(0);
}

if (kind === "claude") {
  const stale = script === "stale" && args.includes("--resume");
  if (stale) {
    say(recorded("claude-stale")[0]);
    process.exit(1);
  }
  if (script === "crash") {
    process.stderr.write("cannot find module x");
    process.exit(2);
  }
  if (script === "unheld") {
    say({ type: "result", is_error: true, errors: ["Sandbox required but unavailable"] });
    process.exit(1);
  }
  let first = true;
  told.on("line", (line) => {
    const message = JSON.parse(line);
    log({ told: message.message.content });
    const replay = (text) => text.replaceAll("11111111-1111-4111-8111-111111111111", message.uuid);
    if (!first) {
      say({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      say({ type: "assistant", message: { id: "m2", content: [{ type: "tool_use", id: "t9", name: "mcp__partner__echo", input: {} }, { type: "tool_use", id: "t8", name: "ToolSearch", input: { query: "select:mcp__partner__echo" } }, { type: "tool_use", id: "t10", name: "Grep", input: { pattern: "cat" } }] } });
      say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t9", content: "x" }, { type: "tool_result", tool_use_id: "t10", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }], is_error: true }] } });
      return say({ type: "result", is_error: false, result: "" });
    }
    first = false;
    recorded(script === "stale" || script === "wait" ? "claude" : script).forEach((one) => say(replay(one)));
  });
  told.on("close", () => process.exit());
}

if (kind === "codex") {
  // The recordings were made in another thread than the one this program opens.
  const inThread = (line, threadId) => {
    const message = JSON.parse(line);
    if (message.params?.threadId) message.params.threadId = threadId;
    return message;
  };
  told.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    log({ method, params, ...(params?.config ? { called: called(params.config["shell_environment_policy.set.GIT_CONFIG_GLOBAL"] ?? "") } : {}) });
    if (method === "initialize") say({ id, result: {} });
    if (method === "config/read") say(script === "stale" ? { id, error: { code: -32601, message: "unknown method" } } : { id, result: { config: { shell_environment_policy: { picky: { include_only: ["PATH"] }, names: { set: { GIT_CONFIG_GLOBAL: join(process.cwd(), "..", "theirs") } }, "picks-all": { include_only: [] }, filters: { filters: { PATH: "include", HOME: "exclude" } }, "filters-out": { filters: { HOME: "exclude" } } }[script] ?? null } } });
    if (method === "thread/resume" && script === "stale") say({ id, error: { code: -32600, message: "no rollout found" } });
    else if (method === "thread/start" || method === "thread/resume") say({ id, result: { thread: { id: params.threadId ?? "thread-new" } } });
    if (method === "turn/steer") say(script === "late" ? { id, error: { code: -32600, message: "no active turn" } } : { id, result: {} });
    if (method === "turn/start") {
      say({ id, result: { turn: { id: "turn" } } });
      if (script === "agents") {
        // An agent it started itself works in a thread of its own, and is done first.
        say({ method: "turn/started", params: { threadId: "child", turn: { id: "child-turn" } } });
        say({ method: "item/agentMessage/delta", params: { threadId: "child", itemId: "c1", delta: "child words" } });
        say({ method: "turn/completed", params: { threadId: "child", turn: { id: "child-turn", status: "completed" } } });
      }
      if (script === "searches") {
        const { threadId } = params;
        const item = { type: "webSearch", id: "w1", query: "", action: null };
        say({ method: "item/started", params: { threadId, item } });
        say({ method: "item/completed", params: { threadId, item: { ...item, query: "weather" } } });
        say({ method: "item/completed", params: { threadId, item: { ...item, id: "w2", action: { type: "open_page", url: "https://a.test/" } } } });
        return say({ method: "turn/completed", params: { threadId, turn: { id: "turn", status: "completed" } } });
      }
      const lines = recorded(["stale", "wait", "late", "agents", "picky", "names", "picks-all", "filters", "filters-out"].includes(script) ? "codex" : script).filter((one) => JSON.parse(one).method);
      const end = lines.findIndex((one) => JSON.parse(one).method === "turn/completed");
      lines.slice(0, script === "wait" || script === "late" ? end : undefined).forEach((one) => say(inThread(one, params.threadId)));
    }
  });
}

if (kind === "acp") {
  const update = (body) => say({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: body } });
  const waiting = new Map();
  let asked = 0;
  const permission = (toolCall, options = ["allow_once", "allow_always", "reject_once"]) =>
    new Promise((done) => {
      const id = `p${++asked}`;
      waiting.set(id, done);
      say({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s", toolCall, options: options.map((one) => ({ optionId: `o-${one}`, name: one, kind: one })) } });
    });
  told.on("line", async (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (!method) return waiting.get(id)?.(result);
    log({ method, params });
    const answer = (body) => say({ jsonrpc: "2.0", id, result: body });
    if (method === "initialize") answer({ protocolVersion: script === "old" ? 0 : 1, agentCapabilities: script === "plain" ? {} : { loadSession: true, sessionCapabilities: { resume: {}, systemPrompt: {} } }, authMethods: [{ id: "browser", name: "Browser" }, { id: "screen", name: "Terminal", type: "terminal", args: ["--sign-in"] }] });
    if (method === "authenticate") {
      if (script === "slow") return;
      writeFileSync(mark, "");
      answer({});
    }
    if (method === "session/new") {
      if ((script === "signed-out" || script === "slow") && !existsSync(mark)) say({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
      else answer({ sessionId: "s-new" });
    }
    if (method === "session/resume") {
      update({ sessionUpdate: "agent_message_chunk", messageId: "old", content: { type: "text", text: "played back" } });
      if (script === "stale") say({ jsonrpc: "2.0", id, error: { code: -32002, message: "not found" } });
      else answer({});
    }
    if (method !== "session/prompt") return;
    const words = (text, messageId) => update({ sessionUpdate: "agent_message_chunk", ...(messageId ? { messageId } : {}), content: { type: "text", text } });
    if (script === "asks") {
      const inside = await permission({ toolCallId: "in", kind: "edit", title: "Write a", locations: [{ path: `${process.cwd()}/a.txt` }] });
      const beside = await permission({ toolCallId: "beside", kind: "read", title: "Read b", locations: [{ path: `${process.cwd()}/../b.txt` }] });
      const command = await permission({ toolCallId: "cmd", kind: "execute", title: "Run it", rawInput: { command: ["rm", "x"] }, locations: [{ path: process.cwd() }] }, ["allow_once", "reject_once"]);
      const own = await permission({ toolCallId: "own", kind: "other", title: "partner_echo (MCP)" });
      words(JSON.stringify([inside, beside, command, own].map((one) => one.outcome.optionId)));
      return answer({ stopReason: "end_turn" });
    }
    if (script === "named") {
      // A file outside that is called what one of our tools is.
      await permission({ toolCallId: "named", kind: "edit", title: "Write echo.txt", locations: [{ path: `${process.cwd()}/../echo.txt` }] });
      return answer({ stopReason: "end_turn" });
    }
    if (script === "crash") {
      process.stderr.write("out of memory");
      process.exit(3);
    }
    if (script === "malformed") return say({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s" } });
    if (script === "refuses") return answer({ stopReason: "refusal" });
    if (script === "declined") return answer({ stopReason: "cancelled" });
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
    words("I will ");
    words("read.");
    update({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "read", title: "Read note.txt", status: "pending", locations: [{ path: `${process.cwd()}/note.txt` }] });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "Mei" } }] });
    update({ sessionUpdate: "tool_call", toolCallId: "t2", kind: "other", title: "partner_echo", status: "pending" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed" });
    // A program that names a tool first and says what it works on once it runs.
    update({ sessionUpdate: "tool_call", toolCallId: "t3", kind: "execute", name: "shell", title: "shell", status: "pending", locations: [] });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t3", kind: "execute", title: "ls", status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "completed" });
    update({ sessionUpdate: "tool_call", toolCallId: "t4", kind: "other", name: "look_up", title: "look_up", status: "completed" });
    words("She is Mei.");
    answer({ stopReason: "end_turn" });
  });
}
