// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Installing the programs of the registry (inner#2487): each from where its
 * maker publishes it, into the client's own data folder, with the Node.js or
 * uv it needs, so nothing on the user's computer has to be there before but,
 * on Linux, `unzip` for the ones that come as a zip file.
 */

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, createWriteStream, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import type { Launch } from "@desktop/main/local-agents/adapter.js";
import { readJson, writeJson } from "@desktop/main/local-agents/json-file.js";
import { under } from "@desktop/main/local-agents/limits.js";
import { ended, env, GROUP, installEnv } from "@desktop/main/local-agents/process.js";
import { binOf, type RegistryProgram } from "@desktop/main/local-agents/registry.js";

/** The Node.js line that programs published on npm run on. */
const NODE_URL = "https://nodejs.org/dist/latest-v24.x";
const UV_URL = "https://github.com/astral-sh/uv/releases/latest/download";

/** Fetches a file. */
export type Get = (url: string, signal?: AbortSignal) => Promise<Response>;

/** An installation or a sign-in going on. */
export interface Going {
  signal: AbortSignal;
  /** How much of the present download is there; null when that is not known. */
  percent(value: number | null): void;
}

/** How an installed program is started; `path` is the folder its Node.js is in, for one that runs on it. */
export type Installed = Launch & { path?: string };

/** What an installation needs. */
export interface InstallDeps {
  /** The folder the programs are kept in. */
  home: string;
  /** The system and processor, as the registry names them. */
  platform: string;
  get: Get;
}

/**
 * Run a tool that installs.
 * @param command - The tool.
 * @param args - Its arguments.
 * @param signal - Stops it.
 * @param extra - Variables on top of the user's.
 * @returns Once it is done.
 */
function sh(command: string, args: string[], signal: AbortSignal, extra: NodeJS.ProcessEnv = {}): Promise<void> {
  return ended(spawn(command, args, { env: { ...installEnv(), ...extra }, stdio: ["ignore", "pipe", "pipe"], ...GROUP }), signal);
}

/**
 * A path the registry or a package names, which has to stay in the program's own folder.
 * @param dir - The folder.
 * @param path - The path.
 * @returns The path in full.
 * @throws {Error} when it leaves the folder.
 */
function inside(dir: string, path: string): string {
  const full = resolve(dir, path);
  if (!under(full, dir)) throw new Error(`${path} lies outside the program's folder`);
  return full;
}

/**
 * The first bytes of a file.
 * @param path - The file.
 * @returns The bytes, as Latin-1 text.
 */
function headOf(path: string): string {
  const head = Buffer.alloc(64);
  const file = openSync(path, "r");
  const read = readSync(file, head, 0, head.length, 0);
  closeSync(file);
  return head.toString("latin1", 0, read);
}

/**
 * Fetch a small text.
 * @param deps - What the installation needs.
 * @param url - Its address.
 * @param signal - Stops it.
 * @returns The text.
 * @throws {Error} when the address does not answer with it.
 */
async function textOf(deps: InstallDeps, url: string, signal: AbortSignal): Promise<string> {
  const response = await deps.get(url, signal);
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return response.text();
}

/**
 * Download a file, check it against its published checksum and unpack it. One
 * that is not an archive is the program itself.
 * @param deps - What the installation needs.
 * @param from - The file.
 * @param from.url - Its address.
 * @param from.sha256 - Its checksum, when it has one.
 * @param dir - Where it goes.
 * @param cmd - What the program itself is called there.
 * @param by - The installation.
 * @throws {Error} when it cannot be fetched, checked or unpacked.
 */
async function unpack(deps: InstallDeps, from: { url: string; sha256?: string | undefined }, dir: string, cmd: string, by: Going): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `.download-${randomUUID()}`);
  try {
    const response = await deps.get(from.url, by.signal);
    if (!response.ok || !response.body) throw new Error(`${from.url}: ${response.status} ${response.statusText}`);
    const size = Number(response.headers.get("content-length")) || 0;
    const hash = createHash("sha256");
    let got = 0;
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    body.on("data", (chunk: Buffer) => {
      hash.update(chunk);
      got += chunk.length;
      by.percent(size ? Math.floor((got / size) * 100) : null);
    });
    await pipeline(body, createWriteStream(file), { signal: by.signal });
    by.percent(null);
    if (from.sha256 && hash.digest("hex") !== from.sha256.toLowerCase()) throw new Error(`${from.url}: the file does not match its published checksum`);
    // The tar of macOS and Windows reads zip files too.
    const zipped = process.platform === "linux" && headOf(file).startsWith("PK");
    try {
      await sh(zipped ? "unzip" : "tar", zipped ? ["-q", "-o", file, "-d", dir] : ["-xf", file, "-C", dir], by.signal);
    } catch (error) {
      if (by.signal.aborted || /\.(zip|tgz|tbz2|tar\.\w+)$/.test(new URL(from.url).pathname)) throw error;
      renameSync(file, inside(dir, cmd));
    }
  } finally {
    rmSync(file, { force: true });
  }
}

/** Node.js with its npm. */
interface NodeTools {
  node: string;
  npm: string;
}

/**
 * Node.js for the programs published on npm, so that they work on a computer
 * without it, or with a version too old for them.
 * @param deps - What the installation needs.
 * @param by - The installation.
 * @returns Node.js.
 * @throws {Error} when there is none for this computer.
 */
async function installNode(deps: InstallDeps, by: Going): Promise<NodeTools> {
  const dir = join(deps.home, ".node");
  const windows = process.platform === "win32";
  /**
   * Node.js in a folder.
   * @param root - The folder.
   * @returns Its files.
   */
  const at = (root: string): NodeTools => ({ node: join(root, windows ? "node.exe" : "bin/node"), npm: join(root, windows ? "" : "lib", "node_modules/npm/bin/npm-cli.js") });
  const kept = z.object({ root: z.string() }).safeParse(readJson(join(dir, "installed.json"))).data;
  if (kept && existsSync(at(kept.root).node)) return at(kept.root);
  const suffix = `${windows ? "win" : process.platform}-${process.arch}.${windows ? "zip" : "tar.gz"}`;
  const sums = await textOf(deps, `${NODE_URL}/SHASUMS256.txt`, by.signal);
  const [, sha256, name] = new RegExp(`^(\\w{64}) +(node-v[\\d.]+-${suffix.replaceAll(".", "\\.")})$`, "m").exec(sums) ?? [];
  if (!sha256 || !name) throw new Error(`there is no Node.js for ${deps.platform}`);
  await unpack(deps, { url: `${NODE_URL}/${name}`, sha256 }, dir, "", by);
  const root = join(dir, name.replace(/\.(zip|tar\.gz)$/, ""));
  writeJson(join(dir, "installed.json"), { root });
  return at(root);
}

/**
 * Get uv, which installs the programs published for Python with the Python they need.
 * @param deps - What the installation needs.
 * @param by - The installation.
 * @returns The path of uv.
 */
async function installUv(deps: InstallDeps, by: Going): Promise<string> {
  const dir = join(deps.home, ".uv");
  const path = join(dir, process.platform === "win32" ? "uv.exe" : "uv");
  if (existsSync(path)) return path;
  const systems: Partial<Record<NodeJS.Platform, string>> = { darwin: "apple-darwin.tar.gz", win32: "pc-windows-msvc.zip" };
  const name = `uv-${process.arch === "arm64" ? "aarch64" : "x86_64"}-${systems[process.platform] ?? "unknown-linux-gnu.tar.gz"}`;
  const sha256 = /\w{64}/.exec(await textOf(deps, `${UV_URL}/${name}.sha256`, by.signal))?.[0];
  await unpack(deps, { url: `${UV_URL}/${name}`, sha256 }, dir, "", by);
  // The archives of macOS and Linux hold a folder.
  const inner = join(dir, name.replace(/\.(zip|tar\.gz)$/, ""), "uv");
  if (existsSync(inner)) renameSync(inner, path);
  return path;
}

/**
 * Install a program of the registry.
 * @param deps - What the installation needs.
 * @param program - The program.
 * @param by - The installation.
 * @returns How it is started.
 * @throws {Error} when it cannot be installed.
 */
export async function install(deps: InstallDeps, program: RegistryProgram, by: Going): Promise<Installed> {
  const { npx, uvx } = program.distribution;
  const binary = program.distribution.binary?.[deps.platform];
  const dir = join(deps.home, program.id, program.version);
  rmSync(dir, { recursive: true, force: true });
  let launch: Installed;
  if (binary) {
    const command = inside(dir, binary.cmd);
    await unpack(deps, { url: binary.archive, sha256: binary.sha256 }, dir, binary.cmd, by);
    if (process.platform !== "win32" && existsSync(command)) chmodSync(command, 0o755);
    launch = { command, args: binary.args, env: binary.env };
  } else if (npx) {
    const js = await installNode(deps, by);
    mkdirSync(dir, { recursive: true });
    const path = dirname(js.node);
    await sh(js.node, [js.npm, "install", "--prefix", dir, "--no-audit", "--no-fund", "--loglevel=error", npx.package], by.signal, { PATH: [path, env()["PATH"]].join(delimiter) });
    const name = npx.package.replace(/(?<=.)@.*$/, "");
    const root = join(dir, "node_modules", name);
    const { bin } = z.object({ bin: z.union([z.string(), z.record(z.string(), z.string())]) }).parse(readJson(join(root, "package.json")));
    const file = inside(root, binOf(name, bin) ?? "");
    const script = /\.[cm]?js$/.test(file) || /^#!.*\bnode\b/.test(headOf(file));
    launch = { command: script ? js.node : file, args: [...(script ? [file] : []), ...npx.args], env: npx.env, path };
  } else {
    const { package: name, args, env: variables } = uvx!;
    const bin = join(dir, "bin");
    const uv = await installUv(deps, by);
    await sh(uv, ["tool", "install", "--force", "--managed-python", name], by.signal, { UV_TOOL_DIR: join(dir, "tools"), UV_TOOL_BIN_DIR: bin, UV_PYTHON_INSTALL_DIR: join(deps.home, ".python") });
    launch = { command: join(bin, `${name.replace(/[=<>~@].*$/, "")}${process.platform === "win32" ? ".exe" : ""}`), args, env: variables };
  }
  if (!existsSync(launch.command)) throw new Error(`${launch.command} is missing after the installation`);
  return launch;
}
