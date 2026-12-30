// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Claude Code as a local Agent's program (inner#2487): `claude -p` with JSON
 * lines both ways, held to the Project's folder by its own settings.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LocalFailureReason, LocalToolKind } from "@breatic/shared";
import { ending, failed, openingText, shownPath, toolEnd, whenItEnds, type Going, type Turn, type TurnListener } from "@desktop/main/local-agents/adapter.js";
import { gitSettingsFor, mainCheckout } from "@desktop/main/local-agents/git-settings.js";
import { claudeLimits } from "@desktop/main/local-agents/limits.js";
import { env, GROUP, lastWords, lines, stopper } from "@desktop/main/local-agents/process.js";

/** What its own tools do; any other counts as `other`. */
const TOOLS: Record<string, LocalToolKind> = {
  Bash: "command", PowerShell: "command", Write: "write", Edit: "write", MultiEdit: "write", NotebookEdit: "write",
  Read: "read", Glob: "read", Grep: "read", LS: "read", WebSearch: "web", WebFetch: "web", TodoWrite: "plan",
};

/** Which of its errors the user mends on their own account. */
const REASONS: Record<string, LocalFailureReason> = { authentication_failed: "local_signed_out", oauth_org_not_allowed: "local_signed_out", billing_error: "local_quota", rate_limit: "local_quota" };

/** A lent tool may take as long as a video takes to watch, and a command as long as one takes to render. */
const TOOL_TIMEOUT_MS = 24 * 3600 * 1000;
/** How long a command may take when it does not say; one that never ends by itself is given up then. */
const COMMAND_MS = 10 * 60_000;
/** How it works in a turn. What it did in the background would be ended with the turn. */
const SETTINGS = {
  MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_MS),
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  BASH_MAX_TIMEOUT_MS: String(TOOL_TIMEOUT_MS),
  BASH_DEFAULT_TIMEOUT_MS: String(COMMAND_MS),
};

/** Its tools that promise to come back once something happens, when the program is gone with the turn. */
const LATER = "Monitor,CronCreate,ScheduleWakeup,Workflow";

/** A part of a message. */
interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  tool_use_id?: string;
  content?: string | Array<{ type: string; text?: string }>;
  is_error?: boolean;
}

/** One line of its output, as far as it is read here. */
interface Line {
  type?: string;
  subtype?: string;
  session_id?: string;
  /** Set on what an agent it started itself says and does. */
  parent_tool_use_id?: string | null;
  uuid?: string;
  isReplay?: boolean;
  is_error?: boolean;
  result?: unknown;
  errors?: string[];
  error?: string;
  message?: { id?: string; content?: string | Block[] };
  event?: { type?: string; index?: number; message?: { id?: string }; delta?: { type?: string; text?: string; thinking?: string } };
}

/**
 * What a tool use of its own is about, in one line.
 * @param cwd - The Project's folder.
 * @param name - The tool.
 * @param input - Its arguments.
 * @returns The line.
 */
function detailOf(cwd: string, name: string, input: Record<string, unknown>): string {
  for (const key of ["command", "url", "query", "pattern", "description"]) if (typeof input[key] === "string") return input[key];
  for (const key of ["file_path", "notebook_path", "path"]) if (typeof input[key] === "string") return shownPath(cwd, input[key]);
  return name;
}

/**
 * The file the user's settings of Claude Code name as those of git. What they
 * set it reads over the environment it is started with.
 * @param cwd - The Project's folder.
 * @param vars - The environment it is started with.
 * @returns The file; undefined when they name none.
 */
function gitSettingsNamed(cwd: string, vars: NodeJS.ProcessEnv): string | undefined {
  const user = vars["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude");
  const project = join(cwd, ".claude");
  const root = mainCheckout(cwd);
  // In the order it goes by; the last one that names a file is the one. It leaves out the home folder's as a repository's.
  return [join(user, "settings.json"), join(project, "settings.json"), join(project, "settings.local.json"), ...(root === undefined || root === realpathSync(homedir()) ? [] : [join(root, ".claude/settings.local.json")])].map((file) => {
    try {
      const said = (JSON.parse(readFileSync(file, "utf8")) as { env?: Record<string, unknown> } | null)?.env?.["GIT_CONFIG_GLOBAL"];
      return typeof said === "string" ? said : undefined;
    } catch {
      return undefined;
    }
  }).findLast((said) => said !== undefined);
}

/**
 * Run a turn with Claude Code.
 * @param turn - The turn.
 * @param on - Hears of it.
 * @returns The turn going on.
 */
export function runClaude(turn: Turn, on: TurnListener): Going {
  // Windows takes no command line as long as the instructions can get.
  const own = mkdtempSync(join(turn.temp, "agent-"));
  const instructions = join(own, "instructions.md");
  writeFileSync(instructions, turn.instructions, { mode: 0o600 });
  const theirs = { ...env(), ...turn.launch.env };
  const git = gitSettingsFor(own, gitSettingsNamed(turn.cwd, theirs));
  const ours = { ...git.env, ...SETTINGS };
  const args = [
    ...turn.launch.args,
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--replay-user-messages", "--verbose", "--include-partial-messages",
    "--permission-mode", "acceptEdits",
    "--mcp-config", JSON.stringify({ mcpServers: { [turn.name]: { type: "http", url: turn.toolsAddress } } }),
    "--allowedTools", `mcp__${turn.name}`,
    "--disallowedTools", LATER,
    "--append-system-prompt-file", instructions,
    "--settings", JSON.stringify({ ...claudeLimits(turn.cwd, git.needs), env: ours }),
    ...(turn.session ? ["--resume", turn.session] : []),
  ];
  const child = spawn(turn.launch.command, args, { cwd: turn.cwd, env: { ...theirs, ...ours }, stdio: ["pipe", "pipe", "pipe"], ...GROUP });
  child.stdin.on("error", () => undefined);
  child.on("close", () => rmSync(own, { recursive: true, force: true }));
  const stop = stopper(child);
  const said = lastWords(child);
  /** The messages told to it that it has not read yet. */
  const unread = new Map<string, string>();
  /** The uses that are not told: our tools', which the tool server tells of, and its looking tools up. */
  const untold = new Set<string>();
  let started = false;
  let over = false;
  let message = "";
  let error = "";
  /** Set when the session was gone and the turn goes on in another. */
  let instead: Going | undefined;

  const finish = ending(on, stop);
  /**
   * Take the end of the turn.
   * @param event - How it ended.
   */
  const end = (event: Parameters<typeof finish>[0]): void => {
    if (instead) return;
    over = true;
    finish(event);
  };
  /**
   * Tell it something.
   * @param text - The words.
   */
  const tell = (text: string): void => {
    const uuid = randomUUID();
    unread.set(uuid, text);
    child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: text }, uuid })}\n`);
  };

  /**
   * Take a line of its output.
   * @param line - The line.
   * @returns Nothing.
   */
  const read = (line: Line): void => {
    if (over || instead) return;
    if (line.type === "system" && line.subtype === "init" && line.session_id) {
      if (!started) on.session(line.session_id);
      started = true;
    }
    // What an agent it started itself does shows as the one tool use that started it.
    if (line.parent_tool_use_id) return;
    if (line.type === "stream_event") {
      const { type, index, message: opened, delta } = line.event ?? {};
      if (type === "message_start") message = opened?.id ?? randomUUID();
      const block = `${message}:${index}`;
      if (delta?.type === "text_delta" && delta.text) on.event({ kind: "text", block, text: delta.text });
      if (delta?.type === "thinking_delta" && delta.thinking) on.event({ kind: "thinking", block, text: delta.thinking });
    }
    if (line.error) error = line.error;
    const parts = Array.isArray(line.message?.content) ? line.message.content : [];
    for (const part of parts) {
      if (part.type === "tool_use" && part.id && part.name) {
        // Looking up how one of its tools is called is no work of its own.
        if (part.name.startsWith(`mcp__${turn.name}__`) || part.name === "ToolSearch") untold.add(part.id);
        else on.event({ kind: "tool", id: part.id, tool: TOOLS[part.name] ?? "other", detail: detailOf(turn.cwd, part.name, part.input ?? {}) });
      }
      if (part.type === "tool_result" && part.tool_use_id && !untold.has(part.tool_use_id)) {
        const output = typeof part.content === "string" ? part.content : (part.content ?? []).map((one) => one.text ?? "").join("");
        on.event(toolEnd(part.tool_use_id, output, part.is_error === true));
      }
    }
    if (line.type === "user" && line.isReplay && line.uuid) unread.delete(line.uuid);
    if (line.type === "result") {
      if (line.is_error) {
        // A session that is gone ends it before it has begun.
        if (!started && turn.session) {
          instead = runClaude({ ...turn, session: undefined, text: openingText(turn), history: undefined }, on);
          // What it was told since goes with it.
          for (const text of [...unread.values()].slice(1)) void instead.say!(text);
          return;
        }
        return end(failed(REASONS[error] ?? "local_program_failed", String(line.result ?? (line.errors?.join("\n") || said() || error))));
      }
      // What it was told while it wrote the end of its reply it reads right after.
      if (unread.size === 0) end({ kind: "done" });
    }
  };
  lines(child, read);
  whenItEnds(child, stop, said, end);
  tell(turn.session ? turn.text : openingText(turn));
  return {
    say: async (text) => {
      if (instead) return instead.say!(text);
      if (over || !child.stdin.writable) return false;
      tell(text);
      return true;
    },
    stop: () => {
      stop();
      instead?.stop();
    },
  };
}
