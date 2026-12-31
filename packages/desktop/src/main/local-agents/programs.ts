// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The programs local Agents can run with (inner#2487, design 4.5 and 6.3).
 * One the user already has is used as it is; another is installed from its
 * maker. Whose account it works on is between the user and the program.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { z } from "zod";
import type { DesktopAgentProgram, DesktopProgramState } from "@breatic/shared";
import { connect, needsSignIn, type AcpConnection } from "@desktop/main/local-agents/acp.js";
import type { Launch } from "@desktop/main/local-agents/adapter.js";
import { install, type Get, type Going } from "@desktop/main/local-agents/install.js";
import { readJson, writeJson } from "@desktop/main/local-agents/json-file.js";
import { codexLimits } from "@desktop/main/local-agents/limits.js";
import { ended, env, filesRunning, GROUP, installEnv, rpc, run, stopper, type Rpc } from "@desktop/main/local-agents/process.js";
import { readRegistry, REGISTRY_URL, type RegistryProgram } from "@desktop/main/local-agents/registry.js";

/** A step of getting a program ready. */
type Step = "install" | "sign_in";

/**
 * The two programs driven directly, each installed and signed in to in its
 * maker's own way. `since` is the first version that keeps to all the limits
 * asked of it (Claude Code), or that they were tried with (Codex): an older one
 * takes no notice of them. `needs` are the commands and packages those limits
 * take on Linux.
 */
const MAKERS = {
  claude: { name: "Claude Code", icon: new URL("claude-acp.svg", REGISTRY_URL).href, since: "2.1.314", needs: { bwrap: "bubblewrap", socat: "socat" }, signIn: ["auth", "login"], sh: "https://claude.ai/install.sh", ps1: "https://claude.ai/install.ps1" },
  codex: { name: "Codex", icon: new URL("codex-acp.svg", REGISTRY_URL).href, since: "0.169.0", needs: {}, signIn: ["login"], sh: "https://chatgpt.com/codex/install.sh", ps1: "https://chatgpt.com/codex/install.ps1" },
} as const;
type Maker = keyof typeof MAKERS;

/** What programs published on npm or as Python packages call their own command, when it is not their id. */
const COMMANDS: Record<string, string> = {
  "codebuddy-code": "codebuddy", deepagents: "deepagents-acp", "factory-droid": "droid", "github-copilot-cli": "copilot", "grok-build": "grok",
  "kimi-code": "kimi", "minimax-code": "code-acp", qoder: "qodercli", "qwen-code": "qwen", "fast-agent": "fast-agent-acp",
};
/** What makes a program ask before it leaves the folder or runs a command, for one that by itself asks for nothing. */
const ASKING: Record<string, Record<string, string>> = {
  opencode: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { external_directory: "ask", bash: "ask" } }) },
};
/** How Linux installs a package, by the tool it has. */
const PACKAGE_TOOLS = { "apt-get": "apt-get install -y", dnf: "dnf install -y", zypper: "zypper install -y", pacman: "pacman -S" };

/** What Ubuntu has bubblewrap say when it does not let it work, and what lets it, by Claude Code's documentation. */
const BWRAP_STOPPED = /uid map: Permission denied|RTM_NEWADDR/;
const BWRAP_PROFILE = ["abi <abi/4.0>,", "include <tunables/global>", "", "profile bwrap /usr/bin/bwrap flags=(unconfined) {", "  userns,", "  include if exists <local/bwrap>", "}"];
const LET_BWRAP = `printf '%s\\n' ${BWRAP_PROFILE.map((line) => `'${line}'`).join(" ")} | sudo tee /etc/apparmor.d/bwrap > /dev/null && sudo systemctl reload apparmor`;

/**
 * The command that installs packages on this Linux.
 * @param packages - Their names.
 * @returns The command.
 */
function installs(packages: string[]): string {
  const [, tool] = Object.entries(PACKAGE_TOOLS).find(([name]) => onPath(name)) ?? ["", PACKAGE_TOOLS["apt-get"]];
  return `sudo ${tool} ${packages.join(" ")}`;
}

/** A sign-in nobody finishes in the browser would wait for ever. */
const SIGN_IN_MS = 10 * 60_000;
/** How long a program may take to answer how it stands. */
const LOOK_MS = 60_000;
/** How long the list may take to come before the one read last is used. */
const LIST_MS = 10_000;

const LaunchSchema = z.object({ command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()), path: z.string().optional() });

/** What the programs need of the client. */
export interface ProgramsDeps {
  /** The folder they are kept in. */
  home: string;
  platform: NodeJS.Platform;
  /** How the client introduces itself to them. */
  who: { name: string; title: string; version: string };
  get: Get;
  /** Opens a file with the system's own app; answers with what went wrong. */
  openPath(path: string): Promise<string>;
  /**
   * Hears that how a program stands changed.
   * @param id - The program.
   */
  changed(id: string): void;
  log(err: unknown, what: string): void;
}

/** The programs on this computer. */
export interface Programs {
  list(): Promise<DesktopAgentProgram[]>;
  state(id: string): Promise<DesktopProgramState>;
  /** Install a program or sign in to it; ends when that does, and how it went is read with `state`. */
  prepare(id: string, step: Step, method?: string): Promise<void>;
  cancel(id: string): void;
  /** How a program is started; null when it is not here. */
  launch(id: string): Promise<Launch | null>;
  /** What a run found: nobody signed in, whatever the program says of itself, or that it works. */
  signedOut(id: string, is: boolean): void;
  /** End every installation and sign-in. */
  close(): void;
}

/**
 * Whether a program is one of the two driven directly.
 * @param id - The program.
 * @returns True when so.
 */
export function isMaker(id: string): id is Maker {
  return Object.hasOwn(MAKERS, id);
}

/**
 * Find a command where the user's shell would.
 * @param command - The command.
 * @returns The paths of all there are, the shell's own first.
 */
function allOnPath(command: string): string[] {
  return (env()["PATH"] ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, process.platform === "win32" ? `${command}.exe` : command)).filter((path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * The command the user's shell would run.
 * @param command - The command.
 * @returns Its path; null when it is not there.
 */
function onPath(command: string): string | null {
  return allOnPath(command)[0] ?? null;
}

/**
 * Claude Code or Codex as it can be used here. The user may have an old one of
 * another installer's before the one the maker's installer keeps up to date.
 * @param id - The program.
 * @returns The path of the first that is new enough; null when none is.
 */
async function makerOnPath(id: Maker): Promise<string | null> {
  for (const path of allOnPath(id)) {
    const version = /\d+\.\d+\.\d+/.exec((await run(path, ["--version"])).out)?.[0];
    if (version && version.localeCompare(MAKERS[id].since, "en", { numeric: true }) >= 0) return path;
  }
  return null;
}

/**
 * The maker's own installer, which puts the program in the user's home folder
 * and needs no administrator.
 * @param id - The program.
 * @param platform - The system.
 * @returns The command that runs it.
 */
export function makerInstaller(id: Maker, platform: NodeJS.Platform): { command: string; args: string[] } {
  const { sh, ps1 } = MAKERS[id];
  if (platform === "win32") return { command: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "ByPass", "-Command", `$ErrorActionPreference = 'Stop'; irm ${ps1} | iex`] };
  return { command: "bash", args: ["-c", `set -o pipefail; curl -fsSL ${sh} | bash`] };
}

/**
 * A word as a shell takes it literally.
 * @param word - The word.
 * @returns The word, quoted.
 */
function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The programs on this computer.
 * @param deps - What they need of the client.
 * @returns The programs.
 */
export function createPrograms(deps: ProgramsDeps): Programs {
  const platform = `${deps.platform === "win32" ? "windows" : deps.platform}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
  const preparing = new Map<string, { step: Step; percent: number | null; stop: AbortController; done: Promise<void> }>();
  const failures = new Map<string, { said: string; step: Step; method?: string }>();
  // The programs whose sign-in a run found used up: Claude Code and Codex go on saying they are signed in.
  const lapsed = new Set<string>();
  const looks = new Map<string, Promise<DesktopProgramState>>();
  let registry: Promise<RegistryProgram[]> | undefined;
  /**
   * A path in the programs' folder.
   * @param path - The path from there.
   * @returns The path in full.
   */
  const home = (...path: string[]): string => join(deps.home, ...path);

  /**
   * The list read last.
   * @returns The programs that can run here; null when none was read yet.
   */
  const lastList = (): RegistryProgram[] | null => {
    const raw = readJson(home("registry.json"));
    return raw === null ? null : readRegistry(raw, platform);
  };
  /**
   * Read the list as published now; when that does not come, the one read last.
   * @returns The programs that can run here.
   * @throws {Error} when neither can be read.
   */
  const readList = async (): Promise<RegistryProgram[]> => {
    try {
      const raw: unknown = await (await deps.get(REGISTRY_URL, AbortSignal.timeout(LIST_MS))).json();
      const list = readRegistry(raw, platform);
      writeJson(home("registry.json"), raw);
      return list;
    } catch (error) {
      const last = lastList();
      if (last) return last;
      registry = undefined;
      throw error;
    }
  };
  /**
   * The list, read once.
   * @returns The programs that can run here.
   */
  const listed = (): Promise<RegistryProgram[]> => (registry ??= readList());
  /**
   * A program of the list.
   * @param id - Its id.
   * @returns The program.
   * @throws {Error} when the list has no such program.
   */
  const programOf = async (id: string): Promise<RegistryProgram> => {
    const program = (await listed()).find((one) => one.id === id);
    if (!program) throw new Error(`${id} is not in the list of programs`);
    return program;
  };

  /**
   * How a program of the list is started: the one installed here, or the user's own.
   * @param program - The program.
   * @returns The start; null when it is not here.
   */
  const launchOf = (program: RegistryProgram): Launch | null => {
    const installed = LaunchSchema.safeParse(readJson(home(program.id, "installed.json"))).data;
    const asking = ASKING[program.id];
    if (installed && existsSync(installed.command)) {
      const { command, args, path } = installed;
      return { command, args, env: { ...installed.env, ...(path ? { PATH: [path, env()["PATH"]].join(delimiter) } : {}), ...asking } };
    }
    const { npx, uvx } = program.distribution;
    const binary = program.distribution.binary?.[platform];
    const how = binary ?? npx ?? uvx;
    const own = onPath(binary ? basename(binary.cmd).replace(/\.exe$/, "") : (COMMANDS[program.id] ?? program.id));
    return own && how ? { command: own, args: how.args, env: { ...how.env, ...asking } } : null;
  };

  /**
   * How a program is started. One of the list that is here does not wait for
   * the list as published now.
   * @param id - The program.
   * @returns The start; null when it is not here, or too old.
   */
  const launch = async (id: string): Promise<Launch | null> => {
    if (!isMaker(id)) return launchOf(lastList()?.find((one) => one.id === id) ?? (await programOf(id)));
    const command = await makerOnPath(id);
    if (!command) return null;
    return { command, args: [], ...(id === "codex" && deps.platform === "linux" ? { lies: await askCodex(command, liesIn).catch(() => []) } : {}) };
  };

  /**
   * Start a program of the list and have it say hello, in an empty folder.
   * @param how - How it is started.
   * @returns The program, starting.
   */
  const greet = (how: Launch): ReturnType<typeof connect> => {
    mkdirSync(home(".empty"), { recursive: true });
    return connect(how, home(".empty"), deps.who, { notification: () => undefined });
  };
  /**
   * Where it is noted that a program opened a session. Asking for one leaves an
   * empty session with some programs, so it is asked once.
   * @param id - The program.
   * @returns The file.
   */
  const readyFile = (id: string): string => home(id, "ready.json");

  /**
   * Ask a program of the list how it stands, by asking it for a session.
   * @param id - The program.
   * @param how - How it is started.
   * @returns How it stands.
   */
  const askAcp = async (id: string, how: Launch): Promise<DesktopProgramState> => {
    if (existsSync(readyFile(id))) return { state: "ready" };
    const { stop, ready } = greet(how);
    const late = setTimeout(stop, LOOK_MS);
    let agent: AcpConnection | undefined;
    try {
      agent = await ready;
      await agent.io.request("session/new", { cwd: home(".empty"), mcpServers: [] });
      writeJson(readyFile(id), {});
      return { state: "ready" };
    } catch (error) {
      if (agent && needsSignIn(error)) return { state: "signed_out", methods: agent.methods.map(({ id: method, name }) => ({ id: method, name })) };
      return { state: "failed", said: error instanceof Error ? error.message : String(error), step: "install" };
    } finally {
      clearTimeout(late);
      stop();
    }
  };

  /**
   * Start Codex and ask it something.
   * @param command - Codex.
   * @param ask - Asks it, once it answers.
   * @returns What came of it.
   * @throws {Error} when it does not answer.
   */
  const askCodex = async <T>(command: string, ask: (io: Rpc, pid: number) => T | Promise<T>): Promise<T> => {
    // Stopped while it fetches its plugins it leaves half of them behind, each time.
    const child = spawn(command, ["app-server", "-c", "features.plugins=false"], { cwd: homedir(), env: env(), stdio: ["pipe", "pipe", "pipe"], ...GROUP });
    const stop = stopper(child);
    const late = setTimeout(stop, LOOK_MS);
    try {
      const io = rpc(child, { notification: () => undefined });
      await io.request("initialize", { clientInfo: deps.who, capabilities: null });
      io.notify("initialized");
      return await ask(io, child.pid!);
    } finally {
      clearTimeout(late);
      stop();
    }
  };

  /**
   * The files Codex runs from, which only the running program tells however it was installed.
   * @param _io - The connection to it.
   * @param pid - Its process.
   * @returns The files.
   */
  const liesIn = (_io: Rpc, pid: number): string[] => filesRunning(pid);

  /**
   * Whether Codex can work: it is signed in, or its own configuration points it
   * at a provider with a key of the user's.
   * @param io - The connection to it.
   * @returns True when so.
   * @throws {Error} when it does not say.
   */
  const codexReady = async (io: Rpc): Promise<boolean> => {
    const account = await io.request("account/read", {});
    return account["account"] != null || account["requiresOpenaiAuth"] === false;
  };

  /**
   * Have Codex on Linux run a command within the limits of a run.
   * @param command - Codex.
   * @returns Whether it could, and what it said.
   * @throws {Error} when Codex does not answer.
   */
  const trySandbox = async (command: string): Promise<{ ok: boolean; out: string }> => {
    mkdirSync(home(".empty"), { recursive: true });
    const cwd = realpathSync(home(".empty"));
    return run(command, ["sandbox", ...codexLimits(deps.who.name, cwd, await askCodex(command, liesIn)), "--", "true"], { cwd });
  };

  /**
   * What Claude Code or Codex lacks on Linux: what installs it, or what holds it to the folder.
   * @param id - The program.
   * @param command - The program itself; null when it is not here.
   * @returns What there is to do about it; null when nothing.
   */
  const lacking = async (id: Maker, command: string | null): Promise<DesktopProgramState | null> => {
    if (deps.platform !== "linux") return null;
    const needs: Record<string, string> = command ? MAKERS[id].needs : { curl: "curl" };
    const packages = Object.keys(needs).filter((name) => !onPath(name)).map((name) => needs[name]!);
    if (packages.length > 0) return { state: "needs_packages", command: installs(packages) };
    if (!command) return null;
    // It can be there and not be let work. Codex uses the system's, or its own where there is none, and is tried with the limits of a run.
    const { ok, out } = id === "codex" ? await trySandbox(command) : await run(onPath("bwrap")!, ["--ro-bind", "/", "/", "--unshare-user", "--unshare-net", "true"]);
    if (ok) return null;
    if (!BWRAP_STOPPED.test(out)) return { state: "failed", said: out.trim(), step: "install" };
    // What lets it work names the system's.
    return { state: "needs_packages", command: onPath("bwrap") ? LET_BWRAP : installs(["bubblewrap"]) };
  };

  /**
   * Ask Claude Code or Codex how it stands.
   * @param id - The program.
   * @returns How it stands.
   */
  const askMaker = async (id: Maker): Promise<DesktopProgramState> => {
    const command = await makerOnPath(id);
    try {
      const lacks = await lacking(id, command);
      if (lacks) return lacks;
      if (!command) return { state: onPath(id) ? "outdated" : "missing" };
      const signedIn = id === "codex" ? await askCodex(command, codexReady) : /"loggedIn":\s*true/.test((await run(command, ["auth", "status"])).out);
      return signedIn ? { state: "ready" } : { state: "signed_out", methods: [] };
    } catch (error) {
      return { state: "failed", said: error instanceof Error ? error.message : String(error), step: "install" };
    }
  };

  /**
   * Ask a program how it stands.
   * @param id - The program.
   * @returns How it stands.
   */
  const look = async (id: string): Promise<DesktopProgramState> => {
    if (isMaker(id)) return askMaker(id);
    const how = await launch(id);
    return how ? askAcp(id, how) : { state: "missing" };
  };

  /**
   * Sign in to a program of the list the way the user picked: it opens the
   * browser itself, or asks its questions in a terminal window.
   * @param id - The program.
   * @param methodId - The way.
   * @param signal - Stops it.
   * @throws {Error} when it offers no way or the sign-in fails.
   */
  const signIn = async (id: string, methodId: string | undefined, signal: AbortSignal): Promise<void> => {
    const how = await launch(id);
    if (!how) throw new Error(`${id} is not installed`);
    const { stop, ready } = greet(how);
    signal.addEventListener("abort", stop);
    try {
      const agent = await ready;
      const method = agent.methods.find((one) => one.id === methodId) ?? agent.methods[0];
      if (!method) throw new Error("the program offers no way to sign in from here; sign in to it in a terminal");
      if (method.type === "terminal") await inTerminal({ command: how.command, args: [...how.args, ...method.args], env: { ...how.env, ...method.env } }, signal);
      else await agent.io.request("authenticate", { methodId: method.id });
    } finally {
      stop();
    }
  };

  /**
   * Run a program in a terminal window until it ends (macOS).
   * @param how - How it is started.
   * @param signal - Stops waiting for it.
   * @throws {Error} when the window cannot be opened or the program fails.
   */
  const inTerminal = async (how: Launch, signal: AbortSignal): Promise<void> => {
    const script = home(`.sign-in-${randomUUID()}.command`);
    const result = `${script}.exit`;
    const words = [...Object.entries(how.env ?? {}).map(([name, value]) => `${name}=${value}`), how.command, ...how.args].map(quoted).join(" ");
    writeFileSync(script, `#!/bin/zsh -il\ncd ~\nenv ${words}\necho $? > ${quoted(result)}\nexit\n`, { mode: 0o700 });
    try {
      const why = await deps.openPath(script);
      if (why) throw new Error(why);
      while (!existsSync(result) || !readFileSync(result, "utf8").trim()) {
        signal.throwIfAborted();
        await new Promise((next) => setTimeout(next, 500));
      }
      const code = readFileSync(result, "utf8").trim();
      if (code !== "0") throw new Error(`the sign-in in the terminal ended with ${code}`);
    } finally {
      rmSync(script, { force: true });
      rmSync(result, { force: true });
    }
  };

  /**
   * Take a step of getting a program ready.
   * @param id - The program.
   * @param step - The step.
   * @param method - The way to sign in.
   * @param by - The step going on.
   * @returns Once it is taken.
   */
  const take = async (id: string, step: Step, method: string | undefined, by: Going): Promise<void> => {
    if (isMaker(id)) {
      const { command, args } = step === "install" ? makerInstaller(id, deps.platform) : { command: (await makerOnPath(id)) ?? id, args: [...MAKERS[id].signIn] };
      return ended(spawn(command, args, { cwd: homedir(), env: { ...installEnv(), CODEX_NON_INTERACTIVE: "1" }, stdio: ["ignore", "pipe", "pipe"], ...GROUP }), by.signal);
    }
    if (step === "install") writeJson(home(id, "installed.json"), await install({ home: deps.home, platform, get: deps.get }, await programOf(id), by));
    else await signIn(id, method, by.signal);
    rmSync(readyFile(id), { force: true });
  };

  return {
    list: async () => {
      const others = await listed().catch((err: unknown) => {
        deps.log(err, "local_agent_registry_unread");
        return [];
      });
      return [
        ...(Object.keys(MAKERS) as Maker[]).map((id) => ({ id, name: MAKERS[id].name, icon: MAKERS[id].icon, found: onPath(id) !== null })),
        ...others.map((one) => ({ id: one.id, name: one.name, ...(one.icon ? { icon: one.icon } : {}), found: launchOf(one) !== null })).sort((a, b) => a.name.localeCompare(b.name, "en")),
      ];
    },
    state: async (id) => {
      const now = preparing.get(id);
      if (now) return now.step === "install" ? { state: "installing", percent: now.percent } : { state: "signing_in" };
      let going = looks.get(id);
      if (!going) looks.set(id, (going = look(id).finally(() => looks.delete(id))));
      const found = await going;
      const state: DesktopProgramState = found.state === "ready" && lapsed.has(id) ? { state: "signed_out", methods: [] } : found;
      const failure = failures.get(id);
      // What failed before matters no more once the user got it ready another way.
      if (state.state === "ready") failures.delete(id);
      else if (failure) return { state: "failed", ...failure };
      return state;
    },
    prepare: (id, step, method) => {
      const already = preparing.get(id);
      if (already) return already.done;
      const stop = new AbortController();
      const limit = step === "sign_in" ? setTimeout(() => stop.abort(new Error("nobody finished the sign-in")), SIGN_IN_MS) : undefined;
      failures.delete(id);
      const now = { step, percent: null as number | null, stop, done: Promise.resolve() };
      preparing.set(id, now);
      now.done = take(id, step, method, {
        signal: stop.signal,
        percent: (value) => {
          if (value === now.percent) return;
          now.percent = value;
          deps.changed(id);
        },
      })
        .then(() => {
          if (step === "sign_in") lapsed.delete(id);
        })
        .catch((err: unknown) => {
          // The user leaving it is no failure.
          if (stop.signal.aborted && stop.signal.reason === "canceled") return;
          const why: unknown = stop.signal.aborted ? stop.signal.reason : err;
          deps.log(why, `local_agent_program_${step}_failed`);
          failures.set(id, { said: why instanceof Error ? why.message : String(why), step, ...(method === undefined ? {} : { method }) });
        })
        .finally(() => {
          clearTimeout(limit);
          preparing.delete(id);
          deps.changed(id);
        });
      deps.changed(id);
      return now.done;
    },
    cancel: (id) => preparing.get(id)?.stop.abort("canceled"),
    launch,
    signedOut: (id, is) => {
      if (lapsed.has(id) === is) return;
      if (is) lapsed.add(id);
      else lapsed.delete(id);
      if (is) rmSync(readyFile(id), { force: true });
      deps.changed(id);
    },
    close: () => {
      for (const { stop } of preparing.values()) stop.abort("canceled");
    },
  };
}
