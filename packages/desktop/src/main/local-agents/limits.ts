// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What Claude Code and Codex can reach as local Agents (inner#2487, design
 * 4.6): the network, the system, the tools with their settings, and of the
 * user's other files only the Project's folder, where every file the user
 * gives is copied to. Without this, a web page or a script an Agent reads could
 * have it send any file of the user's away. On Windows nothing limits what a
 * command reads. Any other program asks the user instead (`acp.ts`).
 */

import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";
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
 * What common tools need in the home folder, beside what the PATH finds: where
 * they and the versions of a language they manage are, and the settings that
 * say which version is in use. Each holds that alone: ~/.cargo, ~/.config/mise,
 * ~/.deno, ~/.local/share/uv, ~/.local/state/mise and ~/go also hold logins or
 * the user's own work, so only a part of them is here.
 */
const TOOL_PLACES = [
  // Versions of any language.
  ".asdf", ".asdfrc", ".config/asdf", ".local/share/asdf", ".local/share/mise", ".mise.toml", ".pkgx", ".proto", ".prototools", ".tool-versions",
  ...["conf.d", "config.local.toml", "config.toml", "mise.local.toml", "mise.lock", "mise.toml", "miserc.local.toml", "miserc.toml", "tasks"].map((part) => `.config/mise/${part}`),
  ...["ignored-configs", "tracked-configs", "trusted-configs"].map((part) => `.local/state/mise/${part}`),
  // JavaScript.
  ".bun", ".cache/node/corepack", ".config/yarn/global", ".deno/bin", ".fnm", ".local/lib", ".local/share/fnm", ".local/share/pnpm", ".local/state/fnm_multishells", ".nodenv", ".nvm", ".volta", ".yarn",
  "Library/Application Support/fnm", "Library/Caches/node/corepack", "Library/pnpm",
  // Python.
  ".local/pipx", ".local/share/pipx", ".local/share/uv/python", ".local/share/uv/tools", ".pyenv", ".virtualenvs", "Library/Application Support/pipx", "Library/Python", "anaconda3", "miniconda3", "miniforge3",
  // Rust, Go, Java, Ruby, Perl and PHP.
  ".cargo/registry", ".goenv", ".jenv", ".perlbrew", ".phpenv", ".plenv", ".rbenv", ".rubies", ".rustup", ".rvm", ".sdkman", "Library/Java", "go/pkg", "perl5",
  // The programs of local Agents.
  ".codex/packages", ".local/share/claude/versions",
];

/** Where the system and its package managers keep programs, beside what Codex counts as the system's by itself. */
const SYSTEM_PLACES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["/Applications", "/Library", "/System/Library", "/nix", "/opt", "/usr/local"],
  // Where names of sites are looked up is often a link to a file elsewhere.
  linux: ["/etc/resolv.conf", "/home/linuxbrew/.linuxbrew", "/nix", "/opt", "/run/wrappers", "/snap", "/sys"],
};

/** Where disks are: each folder in them is a disk, never one of programs. */
const DISKS = ["/Volumes", "/media", "/run/media", "/mnt"];

/**
 * What can be read beside the Project's folder and the system, so that
 * programs run: each folder of the PATH with the lib beside a bin, what common
 * tools need, and what a run needs besides. Never what holds such a folder,
 * which may be a whole disk or ~/.local with the user's logins.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param runs - The files the program runs from.
 * @param given - What it is given for the run, opened alone: it may lie anywhere.
 * @returns The real paths: a rule for a link holds nothing.
 */
function openPlaces(project: string, home: string, runs: readonly string[], given: readonly string[]): string[] {
  const vars = env();
  // The folders of Windows that WSL adds to the PATH hold no programs for Linux.
  const onPath = (vars["PATH"] ?? "").split(delimiter).filter((dir) => isAbsolute(dir) && (!vars["WSL_DISTRO_NAME"] || !/^\/mnt\/[a-z]\//.test(dir)));
  const from = runs.filter((file) => existsSync(file)).map((file) => realpathSync(file));
  const programs = [...onPath, ...from.map((file) => (basename(dirname(file)) === "bin" ? dirname(file) : file))]
    .flatMap((place) => (basename(place) === "bin" ? [place, join(dirname(place), "lib")] : [place]));
  const [own, root] = [project, home].map((dir) => realpathSync(dir)) as [string, string];
  const real = [...programs, ...TOOL_PLACES.map((dir) => join(home, dir)), ...given].filter((place) => existsSync(place)).map((place) => realpathSync(place));
  return [...new Set(real)].filter((place) => !under(root, place) && !under(place, own) && !DISKS.includes(place));
}

/** What Codex's commands can do with a path, or with the paths in the Project's folder. */
type Access = "write" | "read" | Record<string, "write" | "read">;

/**
 * What Codex's commands can do in the Project's folder, which goes by Codex's
 * own name for it, whatever signs are in it.
 * @param project - The Project's folder.
 * @returns The access by path.
 */
function codexInProject(project: string): Record<string, Access> {
  // Codex keeps .git closed by itself, and nothing could be committed. What is in these git runs of its own accord, also outside the limits.
  const guarded = [".git/config", ".git/hooks"].filter((path) => existsSync(join(project, path)));
  return { ":workspace_roots": { ".": "write", ".git": "write", ...Object.fromEntries(guarded.map((path) => [path, "read" as const])) } };
}

/**
 * Which paths Codex's commands can write or read; whatever is not named they
 * cannot touch. Codex starts itself again inside these limits, so it has to be
 * able to read itself.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param runs - The files Codex runs from.
 * @param given - What it is given for the run.
 * @param platform - The system.
 * @returns The access by path.
 */
export function codexPaths(project: string, home = homedir(), runs: readonly string[] = [], given: readonly string[] = [], platform: NodeJS.Platform = process.platform): Record<string, Access> {
  const system = (SYSTEM_PLACES[platform] ?? []).filter((place) => existsSync(place)).map((place) => realpathSync(place));
  // ponytail: Codex takes these signs for a pattern, which it can only close, so programs in a folder with one in its name are not found.
  const open = [...system, ...openPlaces(project, home, runs, given)].filter((path) => !/[*?[\]]/.test(path));
  return {
    ":minimal": "read",
    ...Object.fromEntries(open.map((path) => [path, "read" as const])),
    ":tmpdir": "write",
    ":slash_tmp": "write",
    ...codexInProject(project),
  };
}

/**
 * Write paths as Codex's settings have them.
 * @param paths - The access by path.
 * @returns The table, in TOML.
 */
function table(paths: Record<string, Access>): string {
  return `{${Object.entries(paths).map(([path, access]) => `${JSON.stringify(path)}=${typeof access === "string" ? `"${access}"` : table(access)}`).join(",")}}`;
}

/**
 * The arguments that hold Codex to the Project's folder.
 * @param profile - The name of its permission profile, the build's.
 * @param project - The Project's folder.
 * @param runs - The files Codex runs from.
 * @param given - What it is given for the run.
 * @param platform - The system.
 * @returns The arguments.
 */
export function codexLimits(profile: string, project: string, runs: readonly string[] = [], given: readonly string[] = [], platform: NodeJS.Platform = process.platform): string[] {
  // ponytail: on Windows Codex cannot hold every such rule, so its commands read there what the user can, and can put other hooks and settings of git in place of the ones there.
  const windows = platform === "win32";
  return [
    `default_permissions="${profile}"`,
    `permissions.${profile}.network.enabled=true`,
    ...(windows ? [`permissions.${profile}.extends=":workspace"`] : []),
    `permissions.${profile}.filesystem=${table(windows ? codexInProject(project) : codexPaths(project, homedir(), runs, given))}`,
  ].flatMap((setting) => ["-c", setting]);
}

/**
 * The settings that hold Claude Code to the Project's folder. Nobody is there
 * to be asked, so what the limits leave open is allowed outright. Windows has
 * no sandbox for its commands; its file tools keep to the folder there too.
 * @param project - The Project's folder.
 * @param given - What it is given for the run.
 * @param platform - The system.
 * @param home - The user's home folder.
 * @returns The settings.
 */
export function claudeLimits(project: string, given: readonly string[] = [], platform: NodeJS.Platform = process.platform, home = homedir()): object {
  const sandbox = {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    // Its sandbox refuses every new .git otherwise. This opens new folders one or two levels in; the project folder's own stays refused.
    allowNewRepositories: true,
    // Without the packages the sandbox needs, Claude Code on Linux only warns and runs commands with no limits.
    ...(platform === "linux" ? { failIfUnavailable: true } : {}),
    network: { allowedDomains: ["*"] },
    filesystem: { allowRead: openPlaces(project, home, [], given), allowWrite: [tmpdir()] },
  };
  return {
    permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, allow: ["Bash", "PowerShell", "WebSearch", "WebFetch"] },
    ...(platform === "win32" ? {} : { sandbox }),
  };
}
