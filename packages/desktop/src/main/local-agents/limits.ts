// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the programs of local Agents can reach (inner#2487, design 4.6): the
 * network, and of the user's own files only the Project's folder, where every
 * file the user gives is copied to. Without this, a web page or a script an
 * Agent reads could have it send any file of the user's away.
 */

import { existsSync, readdirSync, realpathSync, type Dirent } from "node:fs";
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
 * What common tools need in the home folder, beside what the PATH finds:
 * where they keep themselves, and the settings git does not run without. Each
 * holds that alone: ~/.cargo, ~/.config/git and ~/go also hold logins or the
 * user's own work, so only a part of them is here.
 */
const TOOL_PLACES = [
  ".asdf", ".bun", ".cargo/registry", ".codex/packages", ".config/git/attributes", ".config/git/config", ".config/git/ignore", ".config/yarn/global",
  ".deno", ".fnm", ".gitconfig", ".local/lib", ".local/share/claude/versions", ".local/share/fnm", ".local/share/mise", ".local/share/pipx",
  ".local/share/pnpm", ".local/share/uv", ".nvm", ".pyenv", ".rbenv", ".rustup", ".sdkman", ".volta", ".yarn", "Library/Application Support/fnm",
  "Library/pnpm", "anaconda3", "go/pkg", "miniconda3", "miniforge3",
];

/**
 * The folders that are closed but for what is opened in them: the user's home
 * and where disks are.
 * @param home - The user's home folder.
 * @returns Their real paths.
 */
function closedFolders(home: string): string[] {
  return [home, "/Volumes", "/media", "/run/media", "/mnt"].filter((dir) => existsSync(dir)).map((dir) => realpathSync(dir));
}

/**
 * What stays readable in the closed folders, so that programs run: each folder
 * of the PATH with the lib beside a bin, what common tools need, and the files
 * a program runs from. Never what holds such a folder, which may be a whole
 * disk or ~/.local with the user's logins.
 * @param home - The user's home folder.
 * @param files - The files a program runs from.
 * @returns The real paths.
 */
function openPlaces(home: string, files: readonly string[] = []): string[] {
  const vars = env();
  // The folders of Windows that WSL adds to the PATH hold no programs for Linux.
  const onPath = (vars["PATH"] ?? "").split(delimiter).filter((dir) => !vars["WSL_DISTRO_NAME"] || !/^\/mnt\/[a-z]\//.test(dir));
  const run = files.filter((file) => existsSync(file)).map((file) => realpathSync(file));
  const places = [...onPath, ...run.map((file) => (basename(dirname(file)) === "bin" ? dirname(file) : file))]
    .flatMap((place) => (basename(place) === "bin" ? [place, join(dirname(place), "lib")] : [place]));
  const closed = closedFolders(home);
  const real = [...places, ...TOOL_PLACES.map((dir) => join(home, dir))].filter((place) => existsSync(place)).map((place) => realpathSync(place));
  return [...new Set(real)].filter((place) => !closed.includes(place) && closed.some((dir) => under(place, dir)));
}

// ponytail: Codex checks every closed path on every command (0.4 s for 200, over a second for 300; on Linux a second for
// 1000, and it takes no more than some 2000). Past that the home folder is closed as one, where programs that look at each
// folder above the Project's, such as Node running a file, fail, and on Linux so does a Codex installed in it.
/**
 * How many paths may be closed one by one.
 * @param platform - The system.
 * @returns The number.
 */
function mostClosed(platform: NodeJS.Platform): number {
  return platform === "linux" ? 1000 : 300;
}

/**
 * Everything beside the way from a folder down to those that stay open, so the
 * folders on the way can still be looked at; the folder itself when no way
 * goes through it or the system does not let the client list it.
 * @param folder - Where the way starts.
 * @param open - The folders that stay open.
 * @returns The paths.
 */
function beside(folder: string, open: string[]): string[] {
  if (!open.some((one) => under(one, folder))) return [folder];
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [folder];
  }
  return entries.flatMap((entry) => {
    const path = join(folder, entry.name);
    return entry.isSymbolicLink() || open.includes(path) ? [] : beside(path, open);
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
 * named they can read. Codex starts itself again inside these limits, so it
 * has to be able to read itself. All are real paths: a rule for a link holds
 * nothing.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param codex - The files Codex runs from.
 * @param platform - The system.
 * @returns The access by path.
 */
export function codexPaths(project: string, home = homedir(), codex: readonly string[] = [], platform: NodeJS.Platform = process.platform): Record<string, "write" | "read" | "deny"> {
  const roots = closedFolders(home);
  const programs = openPlaces(home, codex);
  const closed = roots
    .filter((dir) => !under(dir, project))
    .flatMap((dir) => {
      // On Linux nothing in a closed folder can be opened again, so none that holds a program is closed.
      const paths = beside(dir, platform === "linux" ? [project, ...programs] : [project]).filter((path) => !programs.includes(path));
      return paths.length > mostClosed(platform) ? [dir] : paths;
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
 * @param codex - The files Codex runs from.
 * @returns The arguments.
 */
export function codexLimits(profile: string, project: string, codex: readonly string[] = []): string[] {
  // ponytail: on Windows Codex cannot hold every such rule, so its commands read there what the user can.
  const paths = process.platform === "win32" ? {} : codexPaths(project, homedir(), codex);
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
 * @param home - The user's home folder.
 * @returns The settings, as JSON.
 */
export function claudeLimits(platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const sandbox = {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    // Without the packages the sandbox needs, Claude Code on Linux only warns and runs commands with no limits.
    ...(platform === "linux" ? { failIfUnavailable: true } : {}),
    network: { allowedDomains: ["*"] },
    filesystem: { allowRead: openPlaces(home), allowWrite: [tmpdir()] },
  };
  return JSON.stringify({
    permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, allow: ["Bash", "PowerShell", "WebSearch", "WebFetch"] },
    ...(platform === "win32" ? {} : { sandbox }),
  });
}
