// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Codex as a local Agent's program (inner#2487): its app server, JSON-RPC over
 * stdio, held to the Project's folder by a permission profile.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { LocalFailureReason, LocalToolKind } from "@breatic/shared";
import { ending, failed, openingText, shownPath, toolEnd, whenItEnds, type Going, type Turn, type TurnListener } from "@desktop/main/local-agents/adapter.js";
import { copyGitSettings, gitSettingsFor, gitWithOpenssl } from "@desktop/main/local-agents/git-settings.js";
import { codexLimits, codexPaths } from "@desktop/main/local-agents/limits.js";
import { env, GROUP, lastWords, rpc, stopper } from "@desktop/main/local-agents/process.js";

/** What its own items do; an item not listed is not shown. */
const ITEMS: Record<string, LocalToolKind> = { commandExecution: "command", fileChange: "write", webSearch: "web", imageView: "read", mcpToolCall: "other", dynamicToolCall: "other", collabAgentToolCall: "other", imageGeneration: "other" };

/** A lent tool may take as long as a video takes to watch. */
const TOOL_TIMEOUT_S = 24 * 3600;

/** Something it did, as far as it is read here. */
interface Item {
  type: string;
  id: string;
  command?: string;
  changes?: Array<{ path: string }>;
  query?: string;
  action?: { url?: string; queries?: string[] } | null;
  path?: string;
  server?: string;
  tool?: string;
  status?: string;
  aggregatedOutput?: string | null;
  error?: { message?: string } | null;
}

/** What the user says its commands see of the environment, as far as it is read here. */
interface EnvironmentPolicy {
  set?: Record<string, string> | null;
  include_only?: string[] | null;
  filters?: Record<string, string> | null;
}

/** An error, as it reports one. */
interface CodexError {
  message?: string;
  codexErrorInfo?: string | Record<string, { httpStatusCode?: number | null } | undefined> | null;
}

/**
 * Why it could not go on.
 * @param error - The error it reports.
 * @returns What the user can do about it.
 */
export function reasonOf(error: CodexError | null | undefined): LocalFailureReason {
  const info = error?.codexErrorInfo;
  const status = typeof info === "object" && info ? Object.values(info)[0]?.httpStatusCode : undefined;
  if (info === "unauthorized" || status === 401) return "local_signed_out";
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded" || info === "sessionBudgetExceeded" || status === 402 || status === 429) return "local_quota";
  return "local_program_failed";
}

/**
 * A command without the shell it is run through.
 * @param command - The command, such as `/bin/zsh -lc 'ls'`.
 * @returns What the user would type.
 */
function bareCommand(command: string): string {
  const inner = /^\S+ -l?c (?:'([\s\S]*)'|"([\s\S]*)")$/.exec(command);
  return inner ? (inner[1]?.replaceAll(`'\\''`, "'") ?? inner[2]?.replaceAll(/\\(["\\$`])/g, "$1") ?? command) : command;
}

/**
 * What it did is about, in a line or a file a line.
 * @param cwd - The Project's folder.
 * @param item - What it did.
 * @returns The lines.
 */
function detailOf(cwd: string, item: Item): string {
  if (item.command) return bareCommand(item.command);
  if (item.changes) return item.changes.map(({ path }) => shownPath(cwd, path)).join("\n");
  const looked = item.query || item.action?.queries?.join(", ") || item.action?.url;
  if (looked) return looked;
  if (item.path) return shownPath(cwd, item.path);
  return [item.server, item.tool].filter(Boolean).join(" ") || item.type;
}

/**
 * Run a turn with Codex.
 * @param turn - The turn.
 * @param on - Hears of it.
 * @returns The turn going on.
 */
export function runCodex(turn: Turn, on: TurnListener): Going {
  // Its limits name real paths.
  const cwd = realpathSync(turn.cwd);
  const own = mkdtempSync(join(turn.temp, "agent-"));
  const git = process.platform === "win32" ? { needs: [], env: gitWithOpenssl() } : gitSettingsFor(own);
  const runs = turn.launch.lies ?? [turn.launch.command];
  const args = [
    ...turn.launch.args,
    "app-server",
    "-c", `mcp_servers.${turn.name}.url="${turn.toolsAddress}"`,
    "-c", `mcp_servers.${turn.name}.tool_timeout_sec=${TOOL_TIMEOUT_S}`,
    "-c", `mcp_servers.${turn.name}.default_tools_approval_mode="approve"`,
    ...codexLimits(turn.name, cwd, runs, git.needs),
  ];
  const child = spawn(turn.launch.command, args, { cwd, env: { ...env(), ...turn.launch.env, ...git.env }, stdio: ["pipe", "pipe", "pipe"], ...GROUP });
  child.on("close", () => rmSync(own, { recursive: true, force: true }));
  const stop = stopper(child);
  const end = ending(on, stop);
  let threadId = "";
  let turnId = "";

  /**
   * Take something it did.
   * @param item - What it did.
   * @param completed - Whether it is over.
   */
  const did = (item: Item, completed: boolean): void => {
    const tool = ITEMS[item.type];
    // Our own tools the tool server tells of.
    if (!tool || (item.type === "mcpToolCall" && item.server === turn.name)) return;
    // What it looks for on the web it says only once it has.
    if (!completed && item.type === "webSearch") return;
    if (!completed || item.type === "webSearch") on.event({ kind: "tool", id: item.id, tool, detail: detailOf(cwd, item) });
    if (completed) on.event(toolEnd(item.id, item.aggregatedOutput ?? item.error?.message ?? "", item.status === "failed" || item.status === "declined"));
  };

  const io = rpc(child, {
    notification: (method, params) => {
      // An agent it started itself works in a thread of its own, and shows as the one tool use that started it.
      if (typeof params["threadId"] === "string" && params["threadId"] !== threadId) return;
      const item = params["item"] as Item | undefined;
      const delta = typeof params["delta"] === "string" ? params["delta"] : "";
      const error = params["error"] as CodexError | undefined;
      const now = params["turn"] as { id?: string; status?: string; error?: CodexError | null } | undefined;
      if (method === "turn/started") turnId = now?.id ?? "";
      if (method === "item/agentMessage/delta" && delta) on.event({ kind: "text", block: String(params["itemId"]), text: delta });
      if (method === "item/reasoning/summaryTextDelta" && delta) on.event({ kind: "thinking", block: `${String(params["itemId"])}:${String(params["summaryIndex"])}`, text: delta });
      if (method === "item/started" && item) did(item, false);
      if (method === "item/completed" && item) did(item, true);
      // An error it goes on to try again is not the end of the turn.
      if (method === "error" && params["willRetry"] !== true) end(failed(reasonOf(error), error?.message ?? "error"));
      if (method === "turn/completed") end(now?.status === "completed" ? { kind: "done" } : failed(reasonOf(now?.error), now?.error?.message ?? `the turn was ${now?.status}`));
    },
  });
  whenItEnds(child, stop, lastWords(child), end);

  /**
   * Its words for a message.
   * @param text - The message.
   * @returns The input.
   */
  const input = (text: string): object[] => [{ type: "text", text, text_elements: [] }];
  void (async () => {
    await io.request("initialize", { clientInfo: { name: turn.name, title: turn.title, version: turn.version }, capabilities: null });
    io.notify("initialized");
    // The user may have its commands see only some of the environment, in either of two ways. Codex takes an empty list for all of it.
    const policy = await io.request("config/read", { cwd }).then((read) => (read["config"] as { shell_environment_policy?: EnvironmentPolicy | null }).shell_environment_policy ?? {}).catch((): EnvironmentPolicy => ({}));
    const ours = Object.keys(git.env);
    // Git settings the user names here come before those of the environment.
    const named = policy.set?.["GIT_CONFIG_GLOBAL"];
    const theirs = git.env["GIT_CONFIG_GLOBAL"] && named !== undefined ? copyGitSettings(mkdtempSync(join(dirname(git.env["GIT_CONFIG_GLOBAL"]), "named-")), homedir(), named) : undefined;
    const config = {
      ...Object.fromEntries(Object.entries(theirs ? { GIT_CONFIG_GLOBAL: theirs.main } : git.env).map(([name, value]) => [`shell_environment_policy.set.${name}`, value])),
      // It takes these in place of all it was started with.
      ...(theirs && { [`permissions.${turn.name}.filesystem`]: codexPaths(cwd, homedir(), runs, [...git.needs, ...theirs.needs]) }),
      ...(policy.include_only?.length && { "shell_environment_policy.include_only": [...policy.include_only, ...ours] }),
      ...(Object.values(policy.filters ?? {}).includes("include") && Object.fromEntries(ours.map((name) => [`shell_environment_policy.filters.${name}`, "include"]))),
    };
    const options = { cwd, approvalPolicy: "never", developerInstructions: turn.instructions, config };
    const resumed = turn.session ? await io.request("thread/resume", { threadId: turn.session, ...options }).catch(() => null) : null;
    const thread = (resumed ?? (await io.request("thread/start", options)))["thread"] as { id: string };
    threadId = thread.id;
    on.session(threadId);
    await io.request("turn/start", { threadId, input: input(resumed ? turn.text : openingText(turn)) });
  })().catch((error: unknown) => end(failed("local_program_failed", error instanceof Error ? error.message : String(error))));

  return {
    say: (text) => io.request("turn/steer", { threadId, expectedTurnId: turnId, input: input(text) }).then(() => true, () => false),
    stop,
  };
}
