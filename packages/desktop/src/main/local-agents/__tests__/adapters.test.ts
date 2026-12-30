// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The three ways a local Agent's program is driven (inner#2487, design 4.5):
 * whatever it says and does comes out as one kind of event. Claude Code and
 * Codex are played back from what the real programs wrote.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAskOption, LocalRunEvent } from "@breatic/shared";
import { runAcp } from "@desktop/main/local-agents/acp.js";
import type { Adapter, Going, Turn } from "@desktop/main/local-agents/adapter.js";
import { runClaude } from "@desktop/main/local-agents/claude.js";
import { runCodex } from "@desktop/main/local-agents/codex.js";
import { under } from "@desktop/main/local-agents/limits.js";

const FAKE = join(import.meta.dirname, "fixtures", "fake-program.mjs");
const ADAPTERS = { claude: runClaude, codex: runCodex, acp: runAcp } satisfies Record<string, Adapter>;
let base = "";
let cwd = "";
let going: Going | undefined;
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "adapters-")));
  cwd = join(base, "film");
  mkdirSync(cwd);
});
afterEach(() => {
  going?.stop();
  // Windows lets go of a folder only once the program that ran in it has ended.
  rmSync(base, { recursive: true, force: true, maxRetries: 20 });
});

/** What a run did. */
interface Ran {
  events: LocalRunEvent[];
  sessions: string[];
  asked: Array<{ title: string; options: LocalAskOption[] }>;
}

/**
 * Run a turn with the fake program.
 * @param kind - Which program it stands in for.
 * @param script - What it plays.
 * @param over - What differs from a first turn.
 * @param answers - The user's answers to its asks.
 * @returns What it did so far, and the end of the run.
 */
function begin(kind: keyof typeof ADAPTERS, script: string, over: Partial<Turn> = {}, answers: LocalAskOption[] = []): Ran & { over: Promise<void> } {
  const ran: Ran = { events: [], sessions: [], asked: [] };
  const over_ = new Promise<void>((resolve) => {
    going = ADAPTERS[kind](
      {
        launch: { command: process.execPath, args: [FAKE, kind, script], env: { FAKE_LOG: join(base, "log") } },
        name: "partner",
        title: "Partner",
        version: "1.0.0",
        cwd,
        temp: base,
        instructions: "You direct.",
        text: "what is she called?",
        toolsAddress: "http://127.0.0.1:1/mcp/run/secret",
        toolNames: ["echo"],
        ...over,
      },
      {
        event: (event) => {
          ran.events.push(event);
          if (event.kind === "done" || event.kind === "failed") resolve();
        },
        session: (id) => ran.sessions.push(id),
        ask: async (title, options) => {
          ran.asked.push({ title, options });
          return answers.shift() ?? "deny";
        },
      },
    );
  });
  return Object.assign(ran, { over: over_ });
}

/**
 * Run a turn to its end.
 * @param args - As `begin` takes them.
 * @returns What it did.
 */
async function ran(...args: Parameters<typeof begin>): Promise<Ran> {
  const run = begin(...args);
  await run.over;
  return run;
}

/**
 * What the fake program was started with and told.
 * @returns The entries.
 */
const log = (): Array<{ args?: string[]; cwd?: string; env?: Record<string, string>; instructions?: string; argv0?: string; called?: string; told?: string; method?: string; params?: Record<string, unknown> }> =>
  readFileSync(join(base, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as object);

/**
 * The reply a run wrote, a piece a block.
 * @param events - Its events.
 * @param kind - The reply, or the thinking.
 * @returns The pieces.
 */
function blocks(events: LocalRunEvent[], kind: "text" | "thinking" = "text"): string[] {
  const written = new Map<string, string>();
  for (const event of events) if (event.kind === kind) written.set(event.block, (written.get(event.block) ?? "") + event.text);
  return [...written.values()];
}

/**
 * The tools a run used, each with how it ended.
 * @param events - Its events.
 * @returns The tools.
 */
const tools = (events: LocalRunEvent[]) =>
  events.flatMap((event) => {
    if (event.kind !== "tool") return [];
    const end = events.find((one) => one.kind === "tool_end" && one.id === event.id);
    return [[event.tool, event.detail, end?.kind === "tool_end" ? end.output : null, end?.kind === "tool_end" ? end.failed : null]];
  });

describe("Claude Code", () => {
  it("has its words, its tools and what they gave told as they come", async () => {
    const { events, sessions } = await ran("claude", "claude");
    expect(blocks(events)).toEqual(["I will read, then write.", "The cat is called Mei."]);
    expect(tools(events)).toEqual([
      ["command", "cat note.txt", "the cat is called Mei", false],
      ["command", "cat ../outside/secret.txt", "secret", false],
      ["write", "/work/film/out.txt", expect.stringContaining("File created"), false],
    ]);
    expect(events.at(-1)).toEqual({ kind: "done" });
    expect(sessions).toEqual(["645a44bc-60d0-4654-ab01-d39849a8245b"]);
  });

  it("works in the folder with the Agent's role, our tools and the limits", async () => {
    await ran("claude", "claude");
    const [{ args, cwd: where, instructions }, { told }] = log() as [{ args: string[]; cwd: string; instructions: string }, { told: string }];
    expect(where).toBe(cwd);
    // In a file, as Windows takes no command line as long as they can get; it is gone with the run.
    expect(instructions).toBe("You direct.");
    expect(args[args.indexOf("--append-system-prompt-file") + 1]!.startsWith(base)).toBe(true);
    await vi.waitFor(() => expect(existsSync(args[args.indexOf("--append-system-prompt-file") + 1]!)).toBe(false));
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!)).toEqual({ mcpServers: { partner: { type: "http", url: "http://127.0.0.1:1/mcp/run/secret" } } });
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__partner");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toMatchObject({ permissions: { blockReadsOutsideWorkingDirectories: true } });
    // They promise to come back later, and the program is gone with the turn.
    expect(args[args.indexOf("--disallowedTools") + 1]).toBe("Monitor,CronCreate,ScheduleWakeup,Workflow");
    expect(args).not.toContain("--resume");
    expect(told).toBe("what is she called?");
  });

  it("takes its session up, and starts one with what was said before when that is gone", async () => {
    await ran("claude", "claude", { session: "s-1", history: "user: she is Mei" });
    expect(log()[0]!.args).toEqual(expect.arrayContaining(["--resume", "s-1"]));
    expect(log()[1]!.told).toBe("what is she called?");
    rmSync(join(base, "log"));
    const { events } = await ran("claude", "stale", { session: "s-1", history: "user: she is Mei" });
    expect(log().at(-2)!.args).not.toContain("--resume");
    expect(log().at(-1)!.told).toMatch(/she is Mei[\s\S]*what is she called\?$/);
    expect(events.at(-1)).toEqual({ kind: "done" });
  });

  it("is told more while it works, and ends only once it has read it; our own tools are not told twice", async () => {
    const run = begin("claude", "wait");
    expect(await going!.say!("and in blue")).toBe(true);
    await run.over;
    expect(log().filter((one) => one.told).map((one) => one.told)).toEqual(["what is she called?", "and in blue"]);
    expect(tools(run.events).slice(3)).toEqual([["read", "cat", "ab", true]]);
    expect(run.events.filter((event) => event.kind === "done")).toHaveLength(1);
    expect(await going!.say!("too late")).toBe(false);
  });

  it("has what it was told meanwhile told again when its session is gone", async () => {
    const run = begin("claude", "stale", { session: "s-1", history: "user: she is Mei" });
    expect(await going!.say!("and in blue")).toBe(true);
    await run.over;
    expect(log().flatMap((one) => one.told ?? [])).toEqual([expect.stringMatching(/what is she called\?$/), "and in blue"]);
  });

  it("does its work before it ends, however long a command or one of our tools takes", async () => {
    await ran("claude", "claude");
    expect(log()[0]!.env).toMatchObject({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0", BASH_MAX_TIMEOUT_MS: "86400000", BASH_DEFAULT_TIMEOUT_MS: "600000" });
  });

  it("says that it is signed out", async () => {
    const { events } = await ran("claude", "claude-out");
    expect(events.at(-1)).toMatchObject({ kind: "failed", reason: "local_signed_out" });
  });

  it("fails with its own words when it falls over", async () => {
    expect((await ran("claude", "crash")).events).toEqual([{ kind: "failed", reason: "local_program_failed", said: "cannot find module x" }]);
    expect((await ran("claude", "unheld")).events).toEqual([{ kind: "failed", reason: "local_program_failed", said: "Sandbox required but unavailable" }]);
  });
});

describe("Codex", () => {
  it("has its words, its tools and what they gave told as they come", async () => {
    const { events, sessions } = await ran("codex", "codex");
    expect(blocks(events)).toEqual(["I will read, then write.", "The cat is called Mei."]);
    expect(tools(events)).toEqual([
      ["command", "cat note.txt", "the cat is called Mei\n", false],
      ["command", "cat ../outside/secret.txt", "secret\n", false],
      ["write", "/work/film/out.txt", "", false],
    ]);
    expect(events.at(-1)).toEqual({ kind: "done" });
    expect(sessions).toEqual(["thread-new"]);
  });

  it("works in the folder with the Agent's role, our tools and the limits, and asks nobody", async () => {
    await ran("codex", "codex");
    const [{ args }] = log() as [{ args: string[] }];
    expect(args[0]).toBe("app-server");
    expect(args).toContain('mcp_servers.partner.url="http://127.0.0.1:1/mcp/run/secret"');
    expect(args).toContain('mcp_servers.partner.default_tools_approval_mode="approve"');
    expect(args).toContain('default_permissions="partner"');
    expect(log().find((one) => one.method === "thread/start")!.params).toMatchObject({ cwd, approvalPolicy: "never", developerInstructions: "You direct." });
  });

  it("takes its thread up, and starts one with what was said before when that is gone", async () => {
    expect((await ran("codex", "codex", { session: "t-1", history: "user: she is Mei" })).sessions).toEqual(["t-1"]);
    const said = () => (log().findLast((one) => one.method === "turn/start")!.params as { input: [{ text: string }] }).input[0].text;
    expect(said()).toBe("what is she called?");
    expect((await ran("codex", "stale", { session: "t-1", history: "user: she is Mei" })).sessions).toEqual(["thread-new"]);
    expect(said()).toMatch(/she is Mei[\s\S]*what is she called\?$/);
  });

  it("is told more while it works, and says when it is too late", async () => {
    for (const [script, taken] of [["wait", true], ["late", false]] as const) {
      const run = begin("codex", script);
      await vi.waitFor(() => expect(tools(run.events)).toHaveLength(3));
      expect(await going!.say!("and in blue")).toBe(taken);
      going!.stop();
      await run.over;
    }
  });

  it.skipIf(process.platform === "win32")("is started by the name it is installed under, which a version manager behind it goes by", async () => {
    const manager = join(base, "manager");
    writeFileSync(manager, '#!/bin/sh\n[ "$(basename "$0")" = codex ] || exit 64\nexec "$REAL_NODE" "$@"\n', { mode: 0o755 });
    symlinkSync(manager, join(base, "codex"));
    const { events } = await ran("codex", "codex", { launch: { command: join(base, "codex"), args: [FAKE, "codex", "codex"], env: { FAKE_LOG: join(base, "log"), REAL_NODE: process.execPath } } });
    expect(events.at(-1)).toEqual({ kind: "done" });
  });

  it("is not done when an agent it started is, whose words are not its own", async () => {
    const { events } = await ran("codex", "agents");
    expect(blocks(events)).toEqual(["I will read, then write.", "The cat is called Mei."]);
    expect(events.at(-1)).toEqual({ kind: "done" });
  });

  it("says what it looked for on the web, which it only knows once it has", async () => {
    expect(tools((await ran("codex", "searches")).events)).toEqual([["web", "weather", "", false], ["web", "https://a.test/", "", false]]);
  });

  it("does not take a try it repeats for the end, and says that it is signed out", async () => {
    const { events } = await ran("codex", "codex-out");
    expect(events).toEqual([{ kind: "failed", reason: "local_signed_out", said: expect.stringContaining("401") }]);
  });
});

describe("a program of the Agent Client Protocol", () => {
  it("has its words, its thinking, its tools and what they gave told as they come, ours left out", async () => {
    const { events, sessions } = await ran("acp", "says");
    expect(blocks(events, "thinking")).toEqual(["hm"]);
    expect(blocks(events)).toEqual(["I will read.", "She is Mei."]);
    expect(tools(events)).toEqual([["read", "note.txt", "Mei", false], ["command", "ls", "", false], ["other", "", "", false]]);
    expect(events.at(-1)).toEqual({ kind: "done" });
    expect(sessions).toEqual(["s-new"]);
  });

  it("gets the role as its system prompt, or before the message when it takes none, and our tools over stdio", async () => {
    await ran("acp", "says");
    expect(log().find((one) => one.method === "session/new")!.params).toMatchObject({
      cwd,
      systemPrompt: { content: [{ text: "You direct." }] },
      mcpServers: [{ name: "partner", env: expect.arrayContaining([{ name: "TOOLS_ADDRESS", value: "http://127.0.0.1:1/mcp/run/secret" }]) }],
    });
    await ran("acp", "plain");
    const prompt = (log().findLast((one) => one.method === "session/prompt")!.params as { prompt: Array<{ text: string }> }).prompt;
    expect(prompt.map((part) => part.text)).toEqual(["<instructions>\nYou direct.\n</instructions>", "what is she called?"]);
  });

  it("takes its session up without telling again what it plays back, and starts one when that is gone", async () => {
    const again = await ran("acp", "says", { session: "s-1", history: "user: she is Mei" });
    expect(again.sessions).toEqual(["s-1"]);
    expect(blocks(again.events)).toEqual(["I will read.", "She is Mei."]);
    const fresh = await ran("acp", "stale", { session: "s-1", history: "user: she is Mei" });
    expect(fresh.sessions).toEqual(["s-new"]);
    const prompt = (log().findLast((one) => one.method === "session/prompt")!.params as { prompt: Array<{ text: string }> }).prompt;
    expect(prompt.at(-1)!.text).toMatch(/she is Mei[\s\S]*what is she called\?$/);
  });

  it("asks the user only for what lies outside the folder and for commands", async () => {
    writeFileSync(join(base, "b.txt"), "");
    const { events, asked } = await ran("acp", "asks", {}, ["always", "deny"]);
    expect(asked).toEqual([
      { title: `Read b\n${join(base, "b.txt")}`, options: ["once", "always", "deny"] },
      { title: `Run it\nrm x`, options: ["once", "deny"] },
    ]);
    expect(blocks(events)).toEqual([JSON.stringify(["o-allow_once", "o-allow_always", "o-reject_once", "o-allow_once"])]);
  });

  it("asks for a file outside also when that is called what one of our tools is", async () => {
    expect((await ran("acp", "named")).asked).toEqual([{ title: `Write echo.txt\n${join(base, "echo.txt")}`, options: ["once", "always", "deny"] }]);
  });

  it("cannot be told more while it works", () => {
    begin("acp", "says");
    expect(going!.say).toBeUndefined();
  });

  it("fails with a reason the user can act on", async () => {
    expect((await ran("acp", "signed-out")).events.at(-1)).toMatchObject({ kind: "failed", reason: "local_signed_out" });
    expect((await ran("acp", "crash")).events.at(-1)).toEqual({ kind: "failed", reason: "local_program_failed", said: "out of memory" });
    // A program that ends its turn because the user did not allow something has not failed.
    expect((await ran("acp", "declined")).events.at(-1)).toEqual({ kind: "done" });
    expect((await ran("acp", "refuses")).events.at(-1)).toEqual({ kind: "failed", reason: "local_program_failed", said: "refusal" });
    expect((await ran("acp", "old")).events.at(-1)).toMatchObject({ kind: "failed", reason: "local_program_failed", said: expect.stringContaining("version 0") });
  });
});

describe.skipIf(process.platform === "win32")("Claude Code and Codex", () => {
  it("read a copy of the user's git settings that is gone with the run", async () => {
    for (const kind of ["claude", "codex"] as const) {
      await ran(kind, kind);
      const { args, env } = log()[0]!;
      const copy = env!["GIT_CONFIG_GLOBAL"]!;
      expect(under(copy, realpathSync(base))).toBe(true);
      expect(args!.join()).toContain(dirname(copy));
      await vi.waitFor(() => expect(existsSync(dirname(copy))).toBe(false));
      rmSync(join(base, "log"));
    }
  });
});

describe.skipIf(process.platform === "win32")("Claude Code and Codex, whose user names git settings to the program alone", () => {
  beforeEach(() => writeFileSync(join(base, "theirs"), "[user]\n name = theirs\n"));
  afterEach(() => vi.unstubAllEnvs());

  it("have Codex's commands see a copy of those, in what they can read", async () => {
    mkdirSync(join(base, "hooks"));
    writeFileSync(join(base, "theirs"), `[user]\n name = theirs\n[core]\n hooksPath = ${join(base, "hooks")}\n`);
    await ran("codex", "names");
    const { called, params } = log().find((one) => one.method === "thread/start")!;
    expect(under((params as { config: Record<string, string> }).config["shell_environment_policy.set.GIT_CONFIG_GLOBAL"]!, dirname(log()[0]!.env!["GIT_CONFIG_GLOBAL"]!))).toBe(true);
    expect(called).toBe("theirs");
    // It takes the paths of a thread in place of those it was started with.
    const before = log()[0]!.args!.find((arg) => arg.startsWith("permissions.partner.filesystem="))!;
    const paths = (params as { config: Record<string, Record<string, unknown>> }).config["permissions.partner.filesystem"]!;
    expect(paths).toMatchObject({ [join(base, "hooks")]: "read", ":workspace_roots": { ".": "write" } });
    for (const path of Object.keys(paths).filter((one) => ![join(base, "hooks"), join(base, "theirs")].includes(one))) expect(before).toContain(JSON.stringify(path));
  });

  it.each(["user/settings.json", "film/.claude/settings.json", "film/.claude/settings.local.json"])("have Claude Code see a copy of those over its own %s", async (file) => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(base, "user"));
    for (const [at, name] of [["user/settings.json", "other"], [file, "theirs"]] as const) {
      mkdirSync(dirname(join(base, at)), { recursive: true });
      writeFileSync(join(base, at), JSON.stringify({ env: { GIT_CONFIG_GLOBAL: join(base, name) } }));
    }
    await ran("claude", "claude");
    const { args, called } = log()[0]!;
    const settings = JSON.parse(args![args!.indexOf("--settings") + 1]!) as { env: Record<string, string>; sandbox: { filesystem: { allowRead: string[] } } };
    expect(called).toBe("theirs");
    expect(settings.sandbox.filesystem.allowRead).toEqual(expect.arrayContaining([dirname(settings.env["GIT_CONFIG_GLOBAL"]!), join(base, "theirs")]));
    // What it sets of its own it reads over the environment, so ours is said there as well.
    expect(settings.env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"]).toBe("1");
  });

  // As Claude Code 2.1.358 does, over the Project's own: not for a worktree of a repository without files.
  it.each([
    ["a folder of a repository", "main", "main/in", "theirs"],
    ["a worktree", "main", "tree/in", "theirs"],
    ["a submodule", "main/part", "main/part/in", "theirs"],
    ["a worktree of a bare repository", "bare", "bare-tree/in", "other"],
  ])("have Claude Code see those that %s names at its root", async (_of, root, cwd, name) => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(base, "user"));
    /**
     * Run git.
     * @param args - Its arguments.
     * @returns What it prints.
     */
    const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=A", "-c", "user.email=a@x.test", "-c", "protocol.file.allow=always", ...args], { cwd: base, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    for (const dir of ["lib", "main"]) {
      git("init", "-q", dir);
      git("-C", dir, "commit", "-qm", "one", "--allow-empty");
    }
    git("-C", "main", "submodule", "add", "-q", join(base, "lib"), "part");
    git("-C", "main", "worktree", "add", "-q", join(base, "tree"));
    git("clone", "-q", "--bare", "lib", "bare");
    git("-C", "bare", "worktree", "add", "-q", join(base, "bare-tree"));
    for (const [dir, file] of [[cwd, "other"], [root, "theirs"]] as const) {
      mkdirSync(join(base, dir, ".claude"), { recursive: true });
      writeFileSync(join(base, dir, ".claude/settings.local.json"), JSON.stringify({ env: { GIT_CONFIG_GLOBAL: join(base, file) } }));
    }
    writeFileSync(join(base, "other"), "[user]\n name = other\n");
    await ran("claude", "claude", { cwd: join(base, cwd) });
    expect(log()[0]!.called).toBe(name);
  });

  // As Claude Code 2.1.358 does.
  it.each([["home", "other"], ["", "theirs"]])("have Claude Code see those its root names, unless that is the home folder: %j", async (root, name) => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(base, "user"));
    vi.stubEnv("HOME", join(base, "home"));
    execFileSync("git", ["init", "-q", join(base, root)]);
    for (const [at, file] of [["user/settings.json", "other"], [join(root, ".claude/settings.local.json"), "theirs"]] as const) {
      mkdirSync(dirname(join(base, at)), { recursive: true });
      writeFileSync(join(base, at), JSON.stringify({ env: { GIT_CONFIG_GLOBAL: join(base, file) } }));
    }
    writeFileSync(join(base, "other"), "[user]\n name = other\n");
    mkdirSync(join(base, "home/film"), { recursive: true });
    await ran("claude", "claude", { cwd: join(base, "home/film") });
    expect(log()[0]!.called).toBe(name);
  });
});

describe.skipIf(process.platform === "win32")("Codex, whose user says what its commands may see", () => {
  it("still has them see the copy of the git settings", async () => {
    for (const session of [undefined, "t-1"]) {
      await ran("codex", "picky", { session, history: "" });
      const copy = log()[0]!.env!["GIT_CONFIG_GLOBAL"];
      expect(log().find((one) => one.method === (session ? "thread/resume" : "thread/start"))!.params).toMatchObject({
        config: { "shell_environment_policy.set.GIT_CONFIG_GLOBAL": copy, "shell_environment_policy.include_only": ["PATH", "GIT_CONFIG_GLOBAL"] },
      });
      rmSync(join(base, "log"));
    }
  });

  // An empty list picks none out, and Codex then shows its commands them all.
  it.each<[string, string[]]>([["codex", []], ["picks-all", []], ["filters-out", []], ["filters", ["shell_environment_policy.filters.GIT_CONFIG_GLOBAL"]]])("adds to what they see only where they do not see all of it: %s", async (script, added) => {
    await ran("codex", script);
    expect(Object.keys((log().find((one) => one.method === "thread/start")!.params as { config: object }).config)).toEqual(["shell_environment_policy.set.GIT_CONFIG_GLOBAL", ...added]);
  });
});

describe("any of them", () => {
  it.skipIf(process.platform === "win32").each(["claude", "codex", "acp"] as const)("%s fails when it dies, though what it started lives on", async (kind) => {
    expect((await ran(kind, "dies")).events.at(-1)).toEqual({ kind: "failed", reason: "local_program_failed", said: "killed" });
  });

  it("fails when it says something that cannot be read", async () => {
    expect((await ran("acp", "malformed")).events.at(-1)).toMatchObject({ kind: "failed", reason: "local_program_failed" });
  });

  it.each(["claude", "codex", "acp"] as const)("%s fails when it is not there, once", async (kind) => {
    const { events } = await ran(kind, "x", { launch: { command: join(base, "no-such-program"), args: [] } });
    expect(events).toEqual([{ kind: "failed", reason: "local_program_failed", said: expect.stringContaining("ENOENT") }]);
  });
});
