// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The user's git settings for the programs of local Agents (inner#2487, design
 * 4.6). Every git command fails when it cannot read one file of the settings;
 * those files are often links, name others anywhere, and lie beside passwords.
 * So the programs get a copy made of plain files in one folder. The files it
 * is a copy of are open to them as well: tools that read these settings
 * without git, such as cargo, know no other place and fail on a closed one.
 * The folders they name are not copied but open where they lie: a hook finds
 * what it needs, its package too, only from its own place.
 */

import { execFileSync } from "node:child_process";
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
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
 * Add what has to be open for all in a folder to be read: the folder, and what
 * the links in it lead to, by way of others too. Never what holds the home folder.
 * @param path - The folder, or what a link leads to.
 * @param home - The real path of the home folder.
 * @param open - The real paths so far, which it adds to.
 */
function openAll(path: string, home: string, open: string[]): void {
  try {
    const real = realpathSync(path);
    const is = statSync(real);
    // What is neither, such as /dev/null, which turns a hook off, is the system's.
    if (!(is.isFile() || is.isDirectory()) || under(home, real) || open.some((place) => under(real, place))) return;
    open.push(real);
    // ponytail: one after another while the app waits, so a link to a folder with very many files holds it up.
    for (const folders = is.isDirectory() ? [real] : []; folders.length > 0;) {
      const folder = folders.pop()!;
      let within: Dirent[] = [];
      try {
        within = readdirSync(folder, { withFileTypes: true });
      } catch {
        // One the user cannot read either.
      }
      for (const one of within) {
        if (one.isDirectory()) folders.push(join(folder, one.name));
        else if (one.isSymbolicLink()) openAll(join(folder, one.name), home, open);
      }
    }
  } catch {
    // It leads nowhere.
  }
}

/**
 * Copy the user's git settings with every file they name.
 * @param dir - The folder to write them to, empty and named by its real path.
 * @param home - The user's home folder.
 * @param named - The file the environment names as the user's settings; none when it names none.
 * @returns The file git is to read as the user's settings, and what else a program needs to read: the files it is a copy of, and the folders the settings name.
 */
export function copyGitSettings(dir: string, home = homedir(), named = env()["GIT_CONFIG_GLOBAL"]): { main: string; needs: string[] } {
  const vars = env();
  const copies = new Map<string, string>();
  const folders: string[] = [];

  /**
   * Copy a file, once.
   * @param file - The file.
   * @param read - What the copy holds.
   * @returns The copy, or null when there is no such file.
   */
  const copy = (file: string, read: (file: string) => string | Buffer): string | null => {
    const had = copies.get(file);
    if (had !== undefined) return had;
    try {
      if (!statSync(file).isFile()) return null;
      const to = join(dir, `${copies.size}`);
      // Known before it is read: files may include each other.
      copies.set(file, to);
      writeFileSync(to, read(file), { mode: 0o600 });
      return to;
    } catch {
      return null;
    }
  };

  /**
   * Have a folder open where it lies.
   * @param path - The folder.
   * @returns Its real path, as Codex can open no link; null when there is none the user can reach, or it holds the home folder.
   */
  const opened = (path: string): string | null => {
    try {
      const real = realpathSync(path);
      if (!statSync(real).isDirectory()) return null;
      openAll(real, realpathSync(home), folders);
      return folders.some((place) => under(real, place)) ? real : null;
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
   * @returns The same settings, naming the copies of files.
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
      const ofFile = NAMES_A_FILE.test(name);
      if ((ofFile || NAMES_A_FOLDER.test(name)) && isAbsolute(fromHome(value))) {
        const to = ofFile ? copy(fromHome(value), readFileSync) : opened(fromHome(value));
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
  // Codex can open no link, only what it leads to.
  return { main, needs: [...[...copies.keys()].filter((file) => lstatSync(file).isFile()), ...folders] };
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
 * Give a run a copy of the user's git settings. On Windows nothing limits what
 * a command reads, so git reads the user's own there.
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
  const { main, needs } = copyGitSettings(dir, home, named);
  return { needs: [dir, ...needs], env: { GIT_CONFIG_GLOBAL: main } };
}

/**
 * What has git reach https sites from Codex on Windows. Its sandbox keeps
 * commands from the system's own encryption, which Git may be set to use; Git
 * for Windows brings OpenSSL as well.
 * @param vars - The environment, which may hold settings of git too.
 * @returns What to add to the environment.
 */
export function gitWithOpenssl(vars: NodeJS.ProcessEnv = env()): NodeJS.ProcessEnv {
  const at = Number(vars["GIT_CONFIG_COUNT"]) || 0;
  return { GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: "http.sslBackend", [`GIT_CONFIG_VALUE_${at}`]: "openssl" };
}
