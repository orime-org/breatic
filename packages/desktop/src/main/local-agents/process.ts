// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Starting, reading and stopping the programs of local Agents (inner#2487),
 * and JSON-RPC over their stdin and stdout, as Codex's app server and the
 * Agent Client Protocol speak it.
 */

import { execFile, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";

/** Where the programs' installers put them; added to the PATH the user's shell gives. */
const EXTRA_PATH = [
  join(homedir(), ".local", "bin"),
  ...(process.platform === "win32" ? [join(homedir(), "AppData", "Local", "Programs", "OpenAI", "Codex", "bin")] : ["/opt/homebrew/bin", "/usr/local/bin"]),
];
/** How long the user's shell may take to say what its environment is. */
const SHELL_MS = 10_000;
/** How long a question to a program, such as its version, may take. */
const RUN_MS = 15_000;

let shellEnv: NodeJS.ProcessEnv | undefined;

/**
 * Read the environment of the user's login shell, once, before any program
 * starts. An app opened from the Dock or a launcher has a short PATH of its
 * own, so the user's programs and what those run would not be found; a shell
 * that fails or takes too long leaves the app's environment in use.
 */
export async function readShellEnv(): Promise<void> {
  if (process.platform === "win32") return;
  const mark = randomUUID();
  const script = `printf ${mark}; '${process.execPath}' -p 'JSON.stringify(process.env)'; printf ${mark}`;
  const { ok, out } = await run(process.env["SHELL"] || "/bin/sh", ["-ilc", script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: SHELL_MS });
  if (!ok) return;
  try {
    const read = z.record(z.string(), z.string()).parse(JSON.parse(out.split(mark)[1] ?? ""));
    delete read["ELECTRON_RUN_AS_NODE"];
    shellEnv = read;
  } catch {
    shellEnv = undefined;
  }
}

/**
 * The folder a folder of the PATH really is. Some version managers put a link
 * there, and where it lies is closed to the commands of local Agents.
 * @param dir - The folder.
 * @returns It, links followed; as it is when it is not there, or is counted from where a command runs.
 */
function reallyAt(dir: string): string {
  try {
    return isAbsolute(dir) ? realpathSync(dir) : dir;
  } catch {
    return dir;
  }
}

/**
 * The environment the programs run in: the user's login shell's.
 * @returns The variables.
 */
export function env(): NodeJS.ProcessEnv {
  const base = shellEnv ?? process.env;
  const path = [...(base["PATH"] ?? "").split(delimiter), ...EXTRA_PATH].filter(Boolean);
  return { ...process.env, ...base, PATH: (process.platform === "win32" ? path : path.map(reallyAt)).join(delimiter) };
}

/**
 * The environment what installs a program runs in. On Windows the system's own
 * tools come first there: Git can put its own before them, and its tar takes
 * the C: of a path for the name of another computer.
 * @param platform - The system.
 * @returns The variables.
 */
export function installEnv(platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const base = env();
  const root = process.env["SystemRoot"];
  return platform === "win32" && root ? { ...base, PATH: [join(root, "System32"), base["PATH"]].join(delimiter) } : base;
}

/**
 * Run a command to its end. It gets no input to wait for, and past its time it
 * is ended outright: an interactive shell takes no notice of being asked to.
 * @param command - The command.
 * @param args - Its arguments.
 * @param options - What differs from the usual.
 * @param options.cwd - The folder it runs in.
 * @param options.env - Its environment.
 * @param options.timeout - The longest it may take, in milliseconds.
 * @returns Whether it ended well, and what it printed.
 */
export function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(command, args, { env: env(), timeout: RUN_MS, killSignal: "SIGKILL", ...options }, (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}${stderr}` }));
    child.stdin?.on("error", () => undefined).end();
  });
}

/**
 * Programs start with a process group of their own, so that stopping one stops
 * what it started too: any of those left holds its output open, and its run
 * would not end.
 */
export const GROUP = { detached: process.platform !== "win32" };

/**
 * What stops a program and everything it started, also what is left of that
 * once the program has ended itself.
 * @param child - The program, started with `GROUP`.
 * @returns The stop.
 */
export function stopper(child: ChildProcess): () => void {
  let last = false;
  return () => {
    if (!child.pid || last) return;
    // Its number may go to another program after this.
    last = child.exitCode !== null || child.signalCode !== null;
    if (process.platform === "win32") {
      if (last) return;
      execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => undefined);
      return;
    }
    try {
      process.kill(-child.pid);
    } catch (error) {
      // It ended by itself just now: macOS answers EPERM while a group is only waiting to be cleared away, ESRCH after.
      if (!["EPERM", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  };
}

/**
 * The files a program runs from on Linux: its own and those of all it started.
 * A command may only be a script that starts the program, wherever that is.
 * @param pid - The program's process.
 * @returns The files, links followed.
 */
export function filesRunning(pid: number): string[] {
  try {
    const started = readdirSync(`/proc/${pid}/task`).flatMap((task) => readFileSync(`/proc/${pid}/task/${task}/children`, "utf8").split(" ").filter(Boolean));
    return [readlinkSync(`/proc/${pid}/exe`), ...started.flatMap((child) => filesRunning(Number(child)))];
  } catch {
    // It ended meanwhile.
    return [];
  }
}

/**
 * Wait for a program to end well.
 * @param child - The program, started with `GROUP`.
 * @param signal - Stops it.
 * @returns Once it has.
 */
export function ended(child: ChildProcess, signal: AbortSignal): Promise<void> {
  const stop = stopper(child);
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop);
  return new Promise((resolve, reject) => {
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => (said = (said + chunk.toString("utf8")).slice(-600)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(said.trim() || `it ended with ${code}`))));
  });
}

/**
 * Read a program's output, one JSON object a line; other lines are its own log.
 * An object that is not what it should be counts as an error of the program's.
 * @param child - The program.
 * @param onLine - Hears each object.
 */
export function lines(child: ChildProcess, onLine: (value: Record<string, unknown>) => void): void {
  let buffer = "";
  // Decoded as a stream, so that a character cut in two between chunks stays whole.
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const line of parts) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      try {
        onLine(value as Record<string, unknown>);
      } catch (error) {
        child.emit("error", error);
      }
    }
  });
}

/**
 * Keep the last words a program writes to its error output.
 * @param child - The program.
 * @returns Reads them.
 */
export function lastWords(child: ChildProcess): () => string {
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => (said = (said + chunk).slice(-2000)));
  return () => said.trim();
}

/** A request the other side refused. */
export class RpcError extends Error {
  /**
   * Keep the refusal's code beside its words.
   * @param message - The words.
   * @param code - The JSON-RPC error code.
   */
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

/** The JSON-RPC connection to a program. */
export interface Rpc {
  request(method: string, params: unknown): Promise<Record<string, unknown>>;
  notify(method: string, params?: unknown): void;
}

/** What a program says of its own accord. */
export interface RpcListener {
  notification(method: string, params: Record<string, unknown>): void;
  request?(method: string, params: Record<string, unknown>): Promise<unknown>;
}

/**
 * The words of a refusal, with the detail some programs put beside them.
 * @param error - The JSON-RPC error.
 * @param error.message - Its words.
 * @param error.data - Its detail.
 * @returns The words.
 */
function refusal(error: { message?: string; data?: unknown }): string {
  const data = error.data as string | { details?: unknown; message?: unknown } | undefined;
  const detail = typeof data === "string" ? data : (data?.details ?? data?.message);
  return [error.message ?? "error", typeof detail === "string" ? detail : ""].filter(Boolean).join(": ");
}

/**
 * Speak JSON-RPC with a program over its stdin and stdout.
 * @param child - The program.
 * @param on - Hears what it says of its own accord.
 * @returns The connection.
 */
export function rpc(child: ChildProcess, on: RpcListener): Rpc {
  let nextId = 0;
  let over: Error | undefined;
  const pending = new Map<number, { resolve(result: Record<string, unknown>): void; reject(error: Error): void }>();
  const said = lastWords(child);
  /**
   * Write a message.
   * @param message - The message.
   */
  const send = (message: object): void => {
    if (child.stdin?.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  /**
   * Fail everything that waits, now and later.
   * @param error - Why.
   */
  const fail = (error: Error): void => {
    over ??= error;
    for (const { reject } of pending.values()) reject(over);
    pending.clear();
  };
  child.stdin?.on("error", () => undefined);
  child.on("error", fail);
  child.on("close", (code) => fail(new Error(said() || `the program ended with ${code}`)));
  lines(child, (message) => {
    const { id, method } = message;
    if (typeof method === "string") {
      const params = (message["params"] ?? {}) as Record<string, unknown>;
      if (id === undefined) return on.notification(method, params);
      const answer = on.request?.(method, params) ?? Promise.reject(new RpcError(`unknown method ${method}`, -32601));
      answer.then(
        (result) => send({ id, result }),
        (error: unknown) => send({ id, error: { code: (error instanceof RpcError ? error.code : undefined) ?? -32603, message: error instanceof Error ? error.message : String(error) } }),
      );
      return;
    }
    const waiting = typeof id === "number" ? pending.get(id) : undefined;
    if (!waiting) return;
    pending.delete(id as number);
    const error = message["error"] as { message?: string; code?: number; data?: unknown } | undefined;
    if (error) waiting.reject(new RpcError(refusal(error), error.code));
    else waiting.resolve((message["result"] as Record<string, unknown> | null) ?? {});
  });
  return {
    request: (method, params) =>
      new Promise((resolve, reject) => {
        if (over) return reject(over);
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      }),
    notify: (method, params) => send({ method, ...(params === undefined ? {} : { params }) }),
  };
}
