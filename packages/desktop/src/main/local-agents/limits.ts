// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the programs of local Agents can reach (inner#2487, design 4.6): the
 * network, and of the user's own files only the Project's folder, where every
 * file the user gives is copied to. Without this, a web page or a script an
 * Agent reads could have it send any file of the user's away.
 */

import { existsSync, readdirSync, type Dirent } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { env } from "@desktop/main/local-agents/process.js";

/**
 * Whether a path is a folder or lies in it.
 * @param path - The path, resolved.
 * @param folder - The folder, resolved.
 * @returns True when it does.
 */
export function under(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/**
 * The folders in the user's home that hold programs, by where the PATH finds
 * them, such as ~/.local for ~/.local/bin; one that is no part of a tool's own
 * folder, such as ~/Library/pnpm, counts alone. Codex starts itself again inside
 * its own limits, so it has to be able to read where it is installed.
 * @param home - The home folder.
 * @param command - The program itself, no link to it, for one that has to be able to read its own folder.
 * @returns The folders.
 */
function programFolders(home: string, command?: string): string[] {
  const onPath = (env()["PATH"] ?? "").split(delimiter).filter((dir) => dir !== home && under(dir, home)).map((dir) => (dirname(dir) !== home && /^(s?bin|shims)$/.test(basename(dir)) ? dirname(dir) : dir));
  const own = command ? [dirname(dirname(command))].filter((dir) => dir !== home && under(dir, home)) : [];
  return [...new Set([...onPath, ...own])].filter((dir) => existsSync(dir));
}

// ponytail: Codex checks every closed path on every command (0.4 s for 200, over a second for 300). Past that the home
// folder is closed as one, where programs that look at each folder above the Project's, such as Node running a file, fail.
const MOST_CLOSED = 300;

/**
 * Everything beside the way from a folder down to the Project's, so the
 * folders on the way can still be looked at; the folder itself when the system
 * does not let the client list it.
 * @param folder - Where the way starts.
 * @param project - The Project's folder.
 * @returns The paths.
 */
function beside(folder: string, project: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [folder];
  }
  return entries.flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink() || path === project) return [];
    return under(project, path) ? beside(path, project) : [path];
  });
}

/**
 * A path as Codex takes it literally. One with these signs is a pattern to it,
 * which covers a folder but not what is in it, and which can only be closed;
 * the Project's folder therefore goes by Codex's own name for it.
 * @param path - The path.
 * @returns What to write.
 */
function literally(path: string): string[] {
  const pattern = path.replace(/[*?[\]]/g, "[$&]");
  return pattern === path ? [path] : [pattern, `${pattern}/**`];
}

/**
 * Which paths Codex's commands can write, read or not touch; whatever is not
 * named they can read.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param command - Codex itself, no link to it.
 * @returns The access by path.
 */
export function codexPaths(project: string, home = homedir(), command?: string): Record<string, "write" | "read" | "deny"> {
  const programs = programFolders(home, command);
  const closed = [home, "/Volumes", "/media", "/run/media", "/mnt"]
    .filter((dir) => existsSync(dir) && !under(dir, project))
    .flatMap((dir) => {
      const paths = under(project, dir) ? beside(dir, project).filter((path) => !programs.includes(path)) : [dir];
      return paths.length > MOST_CLOSED ? [dir] : paths;
    });
  return {
    ...Object.fromEntries(closed.flatMap(literally).map((path) => [path, "deny" as const])),
    ...Object.fromEntries(programs.filter((path) => literally(path).length === 1).map((path) => [path, "read" as const])),
    ":workspace_roots": "write",
  };
}

/**
 * The arguments that hold Codex to the Project's folder.
 * @param profile - The name of its permission profile, the build's.
 * @param project - The Project's folder.
 * @param command - Codex itself, no link to it.
 * @returns The arguments.
 */
export function codexLimits(profile: string, project: string, command?: string): string[] {
  // ponytail: on Windows Codex cannot hold every such rule, so its commands read there what the user can.
  const paths = process.platform === "win32" ? {} : codexPaths(project, homedir(), command);
  const table = Object.entries(paths).map(([path, access]) => `${JSON.stringify(path)}="${access}"`);
  return [
    `default_permissions="${profile}"`,
    `permissions.${profile}.extends=":workspace"`,
    `permissions.${profile}.network.enabled=true`,
    ...(table.length > 0 ? [`permissions.${profile}.filesystem={${table.join(",")}}`] : []),
  ].flatMap((setting) => ["-c", setting]);
}

/**
 * The settings that hold Claude Code to the Project's folder. Nobody is there
 * to be asked, so what the limits leave open is allowed outright. Windows has
 * no sandbox for its commands; its file tools keep to the folder there too.
 * @param platform - The system.
 * @returns The settings, as JSON.
 */
export function claudeLimits(platform: NodeJS.Platform = process.platform): string {
  const sandbox = {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    // Without the packages the sandbox needs, Claude Code on Linux only warns and runs commands with no limits.
    ...(platform === "linux" ? { failIfUnavailable: true } : {}),
    network: { allowedDomains: ["*"] },
    filesystem: { allowRead: programFolders(homedir()), allowWrite: [tmpdir()] },
  };
  return JSON.stringify({
    permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, allow: ["Bash", "PowerShell", "WebSearch", "WebFetch"] },
    ...(platform === "win32" ? {} : { sandbox }),
  });
}
