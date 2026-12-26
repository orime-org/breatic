// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the programs of local Agents can reach (inner#2487, design 4.6): the
 * network, and of the user's own files only the Project's folder, where every
 * file the user gives is copied to. Without this, a web page or a script an
 * Agent reads could have it send any file of the user's away.
 */

import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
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
 * they and the versions of a language they manage are, the settings that say
 * which version is in use, and those git does not run without. Each holds that
 * alone: ~/.cargo, ~/.local/share/uv, ~/.config/git and ~/go also hold logins
 * or the user's own work, so only a part of them is here.
 */
const TOOL_PLACES = [
  // Versions of any language.
  ".asdf", ".asdfrc", ".config/asdf", ".config/mise", ".local/share/asdf", ".local/share/mise", ".local/state/mise", ".mise.toml", ".pkgx", ".proto", ".prototools", ".tool-versions",
  // JavaScript.
  ".bun", ".cache/node/corepack", ".config/yarn/global", ".deno", ".fnm", ".local/lib", ".local/share/fnm", ".local/share/pnpm", ".local/state/fnm_multishells", ".nodenv", ".nvm", ".volta", ".yarn",
  "Library/Application Support/fnm", "Library/Caches/node/corepack", "Library/pnpm",
  // Python.
  ".local/pipx", ".local/share/pipx", ".local/share/uv/python", ".local/share/uv/tools", ".pyenv", ".virtualenvs", "Library/Application Support/pipx", "Library/Python", "anaconda3", "miniconda3", "miniforge3",
  // Rust, Go, Java, Ruby, Perl and PHP.
  ".cargo/registry", ".goenv", ".jenv", ".perlbrew", ".phpenv", ".plenv", ".rbenv", ".rubies", ".rustup", ".rvm", ".sdkman", "Library/Java", "go/pkg", "perl5",
  // Git, and the programs of local Agents.
  ".codex/packages", ".config/git/attributes", ".config/git/config", ".config/git/ignore", ".gitconfig", ".local/share/claude/versions",
];

/** Where the system and its package managers keep programs, beside what Codex counts as the system's by itself. */
const SYSTEM_PLACES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["/Applications", "/Library", "/nix", "/opt", "/usr/local"],
  // Where names of sites are looked up is often a link to a file elsewhere.
  linux: ["/etc/resolv.conf", "/home/linuxbrew/.linuxbrew", "/nix", "/opt", "/run/wrappers", "/snap", "/sys"],
};

/** Where disks are: each folder in them is a disk, never one of programs. */
const DISKS = ["/Volumes", "/media", "/run/media", "/mnt"];

/** How long git may take to say what its settings are, while everything else waits. */
const GIT_MS = 2000;

/**
 * The files the user's own git settings name: every git command fails when it
 * cannot read one of them. Never a Project's settings, which the Agent writes.
 * @param project - The Project's folder; some settings are for some folders alone.
 * @param home - The user's home folder.
 * @returns The files.
 */
function gitFiles(project: string, home: string): string[] {
  const vars = env();
  // Without any settings git may not be there, and on macOS asking for it offers to install it.
  if (![vars["GIT_CONFIG_GLOBAL"], join(home, ".gitconfig"), join(vars["XDG_CONFIG_HOME"] || join(home, ".config"), "git", "config")].some((file) => file && existsSync(file))) return [];
  let said: string;
  try {
    said = execFileSync("git", ["config", "--global", "--includes", "--show-origin", "-z", "--list"], { cwd: project, env: vars, encoding: "utf8", timeout: GIT_MS, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return [];
  }
  // One setting is the file it is from, then its name and what it says.
  const parts = said.split("\0");
  return parts.flatMap((from, at) => {
    if (at % 2 !== 0 || !from.startsWith("file:")) return [];
    const file = from.slice("file:".length);
    const [name, ...value] = parts[at + 1]?.split("\n") ?? [];
    const names = ["include.path", "core.excludesfile", "core.attributesfile"].includes(name ?? "");
    return names ? [file, resolve(dirname(file), value.join("\n").replace(/^~(?=\/)/, home))] : [file];
  });
}

/**
 * What can be read beside the Project's folder and the system, so that
 * programs run: each folder of the PATH with the lib beside a bin, what common
 * tools need, and the files a program runs from. Never what holds such a
 * folder, which may be a whole disk or ~/.local with the user's logins.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param files - The files a program runs from.
 * @returns The real paths: a rule for a link holds nothing.
 */
function openPlaces(project: string, home: string, files: readonly string[] = []): string[] {
  const vars = env();
  // The folders of Windows that WSL adds to the PATH hold no programs for Linux.
  const onPath = (vars["PATH"] ?? "").split(delimiter).filter((dir) => dir && (!vars["WSL_DISTRO_NAME"] || !/^\/mnt\/[a-z]\//.test(dir)));
  const run = files.filter((file) => existsSync(file)).map((file) => realpathSync(file));
  const programs = [...onPath, ...run.map((file) => (basename(dirname(file)) === "bin" ? dirname(file) : file))]
    .flatMap((place) => (basename(place) === "bin" ? [place, join(dirname(place), "lib")] : [place]));
  const [own, root] = [project, home].map((dir) => realpathSync(dir)) as [string, string];
  const real = [...programs, ...TOOL_PLACES.map((dir) => join(home, dir)), ...gitFiles(project, home)].filter((place) => existsSync(place)).map((place) => realpathSync(place));
  return [...new Set(real)].filter((place) => !under(root, place) && !under(place, own) && !DISKS.includes(place));
}

/** What Codex's commands can do with a path, or with the paths in the Project's folder. */
type Access = "write" | "read" | Record<string, "write" | "read">;

/**
 * Which paths Codex's commands can write or read; whatever is not named they
 * cannot touch. Codex starts itself again inside these limits, so it has to be
 * able to read itself.
 * @param project - The Project's folder.
 * @param home - The user's home folder.
 * @param codex - The files Codex runs from.
 * @param platform - The system.
 * @returns The access by path.
 */
export function codexPaths(project: string, home = homedir(), codex: readonly string[] = [], platform: NodeJS.Platform = process.platform): Record<string, Access> {
  const system = (SYSTEM_PLACES[platform] ?? []).filter((place) => existsSync(place)).map((place) => realpathSync(place));
  // ponytail: Codex takes these signs for a pattern, which it can only close, so programs in a folder with one in its name are not found.
  const open = [...system, ...openPlaces(project, home, codex)].filter((path) => !/[*?[\]]/.test(path));
  // Codex keeps .git closed by itself, and nothing could be committed. What is in these git runs of its own accord, also outside the limits.
  const guarded = [".git/config", ".git/hooks"].filter((path) => existsSync(join(project, path)));
  return {
    ":minimal": "read",
    ...Object.fromEntries(open.map((path) => [path, "read" as const])),
    ":tmpdir": "write",
    ":slash_tmp": "write",
    // The Project's folder goes by Codex's own name for it, whatever signs are in it.
    ":workspace_roots": { ".": "write", ".git": "write", ...Object.fromEntries(guarded.map((path) => [path, "read" as const])) },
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
 * @param codex - The files Codex runs from.
 * @returns The arguments.
 */
export function codexLimits(profile: string, project: string, codex: readonly string[] = []): string[] {
  // ponytail: on Windows Codex cannot hold every such rule, so its commands read there what the user can.
  const paths = process.platform === "win32" ? null : codexPaths(project, homedir(), codex);
  return [
    `default_permissions="${profile}"`,
    `permissions.${profile}.network.enabled=true`,
    paths ? `permissions.${profile}.filesystem=${table(paths)}` : `permissions.${profile}.extends=":workspace"`,
  ].flatMap((setting) => ["-c", setting]);
}

/**
 * The settings that hold Claude Code to the Project's folder. Nobody is there
 * to be asked, so what the limits leave open is allowed outright. Windows has
 * no sandbox for its commands; its file tools keep to the folder there too.
 * @param project - The Project's folder.
 * @param platform - The system.
 * @param home - The user's home folder.
 * @returns The settings, as JSON.
 */
export function claudeLimits(project: string, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const sandbox = {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    // Its sandbox refuses every new .git otherwise. This opens new folders one or two levels in; the project folder's own stays refused.
    allowNewRepositories: true,
    // Without the packages the sandbox needs, Claude Code on Linux only warns and runs commands with no limits.
    ...(platform === "linux" ? { failIfUnavailable: true } : {}),
    network: { allowedDomains: ["*"] },
    filesystem: { allowRead: openPlaces(project, home), allowWrite: [tmpdir()] },
  };
  return JSON.stringify({
    permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true, allow: ["Bash", "PowerShell", "WebSearch", "WebFetch"] },
    ...(platform === "win32" ? {} : { sandbox }),
  });
}
