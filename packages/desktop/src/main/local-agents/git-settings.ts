// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The user's git settings for the programs of local Agents (inner#2487, design
 * 4.6). Every git command fails when it cannot read one file of the settings;
 * those files are often links, name others anywhere, and lie beside passwords.
 * So the programs get a copy made of plain files in one folder, and nothing of
 * the user's own is open to them.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { env } from "@desktop/main/local-agents/process.js";

/** How long git may take to say what is in a file of its settings, while everything else waits. */
const GIT_MS = 2000;

/** The settings that name one file for git to read, beside those that include more settings. */
const NAMES_A_FILE = ["blame.ignorerevsfile", "commit.template", "core.attributesfile", "core.excludesfile", "mailmap.file"];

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
 * Copy the user's git settings with every file they name.
 * @param dir - The folder to write them to, empty and named by its real path.
 * @param home - The user's home folder.
 * @returns The file git is to read as the user's settings.
 */
export function copyGitSettings(dir: string, home = homedir()): string {
  const vars = env();
  const copies = new Map<string, string>();

  /**
   * Copy a file, once.
   * @param file - The file.
   * @param read - What its copy holds.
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
      if (NAMES_A_FILE.includes(name) && isAbsolute(fromHome(value))) value = copy(fromHome(value), readFileSync) ?? "";
      return written([name, value]);
    }).join("");
  };

  const usual = join(vars["XDG_CONFIG_HOME"] || join(home, ".config"), "git");
  const named = vars["GIT_CONFIG_GLOBAL"];
  const main = join(dir, "config");
  writeFileSync(main, [
    // What git takes when the settings say nothing of these.
    written(["core.excludesfile", copy(join(usual, "ignore"), readFileSync) ?? ""]),
    written(["core.attributesfile", copy(join(usual, "attributes"), readFileSync) ?? ""]),
    ...(named === undefined ? [join(usual, "config"), join(home, ".gitconfig")] : [named]).map((file) => copy(file, settings)).filter((to) => to !== null).map((to) => written(["include.path", to])),
  ].join(""), { mode: 0o600 });
  return main;
}

/**
 * Give a run a copy of the user's git settings. Windows holds the programs to
 * no folder, so they read the user's own there.
 * @param own - The run's folder for its own files.
 * @returns What the program has to be able to read, and what its environment says.
 */
export function gitSettingsFor(own: string): { needs: string[]; env: NodeJS.ProcessEnv } {
  if (process.platform === "win32") return { needs: [], env: {} };
  const dir = join(realpathSync(own), "git");
  mkdirSync(dir);
  return { needs: [dir], env: { GIT_CONFIG_GLOBAL: copyGitSettings(dir) } };
}
