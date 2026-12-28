// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The user's git settings for the programs of local Agents (inner#2487, design
 * 4.6). Every git command fails when it cannot read one file of the settings;
 * those files are often links, name others anywhere, and lie beside passwords.
 * So the programs get a copy made of plain files in one folder. The files it
 * is a copy of are open to them as well: tools that read these settings
 * without git, such as cargo, know no other place and fail on a closed one.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { under } from "@desktop/main/local-agents/limits.js";
import { env } from "@desktop/main/local-agents/process.js";

/** How long git may take to say what is in a file of its settings, while everything else waits. */
const GIT_MS = 2000;

/*
 * What of git's manual (2.49) names something git reads by itself, beside what
 * includes more settings. Not here are the programs it starts, which the
 * limits open where programs are; the key commits are signed with, which stays
 * closed; and what only `git send-email` reads, which needs a login to a mail
 * server.
 */

/** The settings that name one file. */
const NAMES_A_FILE = /^(blame\.ignorerevsfile|commit\.template|core\.(attributesfile|excludesfile)|diff\.orderfile|format\.signaturefile|((fetch|receive)\.)?fsck\.skiplist|gpg\.ssh\.(allowedsignersfile|revocationfile)|http\.(.*\.)?(proxy)?sslcainfo|mailmap\.file)$/s;

/** The settings that name a folder: of hooks, of what a new repository starts with, and of certificates. */
const NAMES_A_FOLDER = /^(core\.hookspath|init\.templatedir|http\.(.*\.)?sslcapath)$/s;

/** The settings that name a login to a site. The copy leaves them out: git stops at one it cannot read, for every site. */
const NAMES_A_LOGIN = /^http\.(.*\.)?(cookiefile|(proxy)?ssl(cert|key))$/s;

/** The settings that say with nothing in them that there is none. Git stops at the others when they are empty. */
const NONE_WHEN_EMPTY = /^(blame\.ignorerevsfile|core\.(attributesfile|excludesfile|hookspath)|init\.templatedir|mailmap\.file)$/;

/** A setting: its name, and what it says; none for one that is only named, which stands for yes. */
type Setting = [name: string, value: string | undefined];

/**
 * Write a setting as a file of git's settings holds it.
 * @param setting - The setting.
 * @returns The lines.
 */
function written(setting: Setting): string {
  const [name, value] = setting;
  const [first, last] = [name.indexOf("."), name.lastIndexOf(".")];
  const of = first === last ? "" : ` "${name.slice(first + 1, last).replace(/["\\]/g, "\\$&")}"`;
  const says = value === undefined ? "" : ` = "${value.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n")}"`;
  return `[${name.slice(0, first)}${of}]\n\t${name.slice(last + 1)}${says}\n`;
}

/**
 * Copy a folder. A link in it to something else in it stays one: a program
 * finds what it needs from where it really lies, as npm's do, also in a
 * package that is a link itself. Any other is copied as what it leads to:
 * hooks are often links to those of a tool. So is one that goes by way of
 * something not in the copy. One that leads back to a folder it lies in is left.
 * @param from - The folder.
 * @param to - Where to.
 * @param around - The real paths of the folders it lies in, and of one it may not hold.
 * @param top - The folder the links stay links in, by its real path, its copy, and the links in that so far, each with the folders it lies in.
 */
function copyFolder(from: string, to: string, around: readonly string[], top = { from: realpathSync(from), to, links: [] as { here: string; there: string; within: readonly string[] }[] }): void {
  const within = [...around, realpathSync(from)];
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    const [here, there] = [join(from, name), join(to, name)];
    const is = statSync(here, { throwIfNoEntry: false });
    if (!is) continue;
    const [real, linked] = [realpathSync(here), lstatSync(here).isSymbolicLink()];
    const inside = linked ? [real, resolve(within.at(-1)!, readlinkSync(here))].find((path) => under(path, top.from)) : undefined;
    if (inside !== undefined) {
      // Linux makes no link to an empty path, which is what leads from a folder to itself.
      symlinkSync(relative(to, join(top.to, relative(top.from, inside))) || ".", there);
      top.links.push({ here, there, within });
    } else if (is.isFile()) copyFileSync(here, there);
    else if (is.isDirectory() && !within.some((dir) => under(dir, real))) copyFolder(here, there, within, linked ? undefined : top);
  }
  if (to !== top.to) return;
  // Folders first: others may go by way of them.
  top.links.sort((a, b) => Number(statSync(a.here).isFile()) - Number(statSync(b.here).isFile()));
  for (const { here, there, within: around } of top.links) {
    if (existsSync(there)) continue;
    rmSync(there);
    if (statSync(here).isFile()) copyFileSync(here, there);
    else if (!around.some((dir) => under(dir, realpathSync(here)))) copyFolder(here, there, around);
  }
}

/**
 * Copy the user's git settings with every file and folder they name.
 * @param dir - The folder to write them to, empty and named by its real path.
 * @param home - The user's home folder.
 * @param named - The file the environment names as the user's settings; none when it names none.
 * @returns The file git is to read as the user's settings, and all it is a copy of.
 */
export function copyGitSettings(dir: string, home = homedir(), named = env()["GIT_CONFIG_GLOBAL"]): { main: string; of: string[] } {
  const vars = env();
  const copies = new Map<string, string>();

  /**
   * Copy a file or a folder, once.
   * @param file - The file or folder.
   * @param read - What the copy of a file holds; none for a folder.
   * @returns The copy, or null when there is no such file or folder.
   */
  const copy = (file: string, read?: (file: string) => string | Buffer): string | null => {
    const had = copies.get(file);
    if (had !== undefined) return had;
    try {
      const is = statSync(file);
      if (read ? !is.isFile() : !is.isDirectory() || under(realpathSync(home), realpathSync(file))) return null;
      const to = join(dir, `${copies.size}`);
      // Known before it is read: files may include each other.
      copies.set(file, to);
      if (read) writeFileSync(to, read(file), { mode: 0o600 });
      else copyFolder(file, to, [realpathSync(home)]);
      return to;
    } catch {
      return null;
    }
  };

  /**
   * Take a path as git does. `~user` is left as it is, and nothing lies there.
   * @param path - The path as written.
   * @returns It, from the home folder where it says so.
   */
  const fromHome = (path: string): string => path.replace(/^~(?=\/)/, home);

  /**
   * What the copy of a file of settings holds.
   * @param file - The file.
   * @returns The same settings, naming the copies.
   */
  const settings = (file: string): string => {
    const said = execFileSync("git", ["config", "--file", file, "--no-includes", "-z", "--list"], { cwd: home, env: vars, encoding: "utf8", timeout: GIT_MS, stdio: ["ignore", "pipe", "ignore"] });
    return said.split("\0").filter(Boolean).map((one) => {
      const end = one.indexOf("\n");
      let [name, value]: Setting = end < 0 ? [one, undefined] : [one.slice(0, end), one.slice(end + 1)];
      if (value === undefined) return written([name, value]);
      if (/^(include|includeif\..*)\.path$/s.test(name)) {
        const to = copy(resolve(dirname(file), fromHome(value)), settings);
        // The folder of the file, in a condition.
        name = name.replace(/^(includeif\.gitdir(?:\/i)?:)\.(?=\/)/, (_all, before: string) => before + dirname(realpathSync(file)));
        return to === null ? "" : written([name, to]);
      }
      if (NAMES_A_LOGIN.test(name)) return "";
      const names = NAMES_A_FILE.test(name) ? readFileSync : NAMES_A_FOLDER.test(name) ? undefined : null;
      if (names !== null && isAbsolute(fromHome(value))) {
        const to = copy(fromHome(value), names);
        if (to === null && !NONE_WHEN_EMPTY.test(name)) return "";
        value = to ?? "";
      }
      return written([name, value]);
    }).join("");
  };

  /**
   * What the computer's own settings say of a file.
   * @param name - The setting.
   * @returns The file; undefined when they say nothing.
   */
  const ofComputer = (name: string): string | undefined => {
    try {
      // Read in no repository, and with nothing of the user's.
      return execFileSync("git", ["config", "--type=path", "--get", name], { cwd: "/", env: { ...vars, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8", timeout: GIT_MS, stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
    } catch {
      return undefined;
    }
  };

  const usual = join(vars["XDG_CONFIG_HOME"] || join(home, ".config"), "git");
  const own = [join(usual, "config"), join(home, ".gitconfig")];
  const main = join(dir, "config");
  writeFileSync(main, [
    // What git takes when the user's settings say nothing of these.
    written(["core.excludesfile", copy(ofComputer("core.excludesfile") ?? join(usual, "ignore"), readFileSync) ?? ""]),
    written(["core.attributesfile", copy(ofComputer("core.attributesfile") ?? join(usual, "attributes"), readFileSync) ?? ""]),
    ...(named === undefined ? own : [named]).map((file) => copy(file, settings)).filter((to) => to !== null).map((to) => written(["include.path", to])),
  ].join(""), { mode: 0o600 });
  // Tools that read these without git know of no other the environment names.
  for (const file of own) copy(file, settings);
  return { main, of: [...copies.keys()] };
}

/**
 * Whether git runs here. A Mac without Apple's developer tools has one that
 * does nothing but ask the user, in a window, to install them (as VS Code
 * looks first, `extensions/git/src/git.ts`).
 * @param platform - The system.
 * @returns True when it does.
 */
function gitRuns(platform: NodeJS.Platform): boolean {
  if (platform !== "darwin") return true;
  const vars = env();
  if ((vars["PATH"] ?? "").split(delimiter).map((dir) => join(dir, "git")).find((file) => existsSync(file)) !== "/usr/bin/git") return true;
  try {
    execFileSync("xcode-select", ["-p"], { env: vars, timeout: GIT_MS, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * The folder that holds the files of a repository, for a worktree those of the
 * one it was made from.
 * @param cwd - A folder in it.
 * @returns The folder; undefined where there is none.
 */
export function mainCheckout(cwd: string): string | undefined {
  if (!gitRuns(process.platform)) return undefined;
  try {
    const [own, common, root] = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"], { cwd, env: env(), encoding: "utf8", timeout: GIT_MS, stdio: ["ignore", "pipe", "ignore"] }).split("\n") as [string, string, string];
    if (own === common) return root;
    return basename(common) === ".git" ? dirname(common) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Give a run a copy of the user's git settings. Windows holds the programs to
 * no folder, so they read the user's own there.
 * @param own - The run's folder for its own files.
 * @param named - The file the user's settings of the program name as those of git; none when they name none.
 * @param home - The user's home folder.
 * @param platform - The system.
 * @returns What the program has to be able to read, and what its environment says.
 */
export function gitSettingsFor(own: string, named?: string, home = homedir(), platform: NodeJS.Platform = process.platform): { needs: string[]; env: NodeJS.ProcessEnv } {
  if (platform === "win32" || !gitRuns(platform)) return { needs: [], env: {} };
  const dir = join(realpathSync(own), "git");
  mkdirSync(dir);
  const { main, of } = copyGitSettings(dir, home, named);
  // Codex can open no link, only what it leads to.
  return { needs: [dir, ...of.filter((file) => lstatSync(file).isFile())], env: { GIT_CONFIG_GLOBAL: main } };
}
