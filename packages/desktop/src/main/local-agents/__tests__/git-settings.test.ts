// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The copy of the user's git settings that the programs of local Agents read
 * (inner#2487, design 4.6), asked of git itself: it says what the user's say,
 * and every file it names is in the copy.
 */

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyGitSettings } from "@desktop/main/local-agents/git-settings.js";
import { under } from "@desktop/main/local-agents/limits.js";

let root = "";
let home = "";
let copy = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "git-settings-")));
  home = join(root, "home");
  copy = join(root, "copy");
  for (const dir of [home, copy, join(home, "film")]) mkdirSync(dir);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", undefined);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/**
 * Write files in the home folder.
 * @param files - What each holds, by its path from there.
 */
function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
}

/**
 * Run git.
 * @param args - Its arguments.
 * @param global - The settings it reads as the user's; its own when none.
 * @param cwd - Where.
 * @returns What it prints.
 */
const git = (args: string[], global?: string, cwd = join(home, "film")): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...(global && { GIT_CONFIG_GLOBAL: global }) }, stdio: ["ignore", "pipe", "pipe"] });

/** The settings that name a file. */
const NAMES_A_FILE = /^(include|includeif\..*)\.path$|^core\.(excludesfile|attributesfile)$/s;

/**
 * What the user's settings say, in a folder.
 * @param global - Where they are; git's own places when none.
 * @param cwd - The folder.
 * @returns Name and value of each, but those that name a file.
 */
const said = (global?: string, cwd?: string): string[] =>
  git(["config", "--global", "--includes", "--list", "-z"], global, cwd).split("\0").filter((one) => one && !NAMES_A_FILE.test(one.split("\n")[0]!));

/**
 * The files the copy names.
 * @param main - The file git reads.
 * @returns Their paths.
 */
const named = (main: string): string[] =>
  git(["config", "--global", "--includes", "--list", "-z"], main).split("\0").filter((one) => NAMES_A_FILE.test(one.split("\n")[0]!)).map((one) => one.slice(one.indexOf("\n") + 1)).filter(Boolean);

describe.skipIf(process.platform === "win32")("the copy of the user's git settings", () => {
  it("says what the user's say, whatever signs are in them", () => {
    write({ ".gitconfig": [
      "[user]", '\tname = "A # \\"B\\" \\\\ ; C "', "\temail = a@b.test", "[alias]", '\tl = "!f() { git log \\n\\t; }; f"', "\tempty =", "[core]", "\tbare", "[url \"git@x.test:\"]", "\tinsteadOf = https://x.test/", '[a "q\\"u\\\\o.t]e"]', "\tb = 1", "\tb = 2", "",
    ].join("\n") });
    const main = copyGitSettings(copy, home);
    expect(said(main)).toEqual(said());
    expect(said(main).length).toBe(8);
  });

  it("reads both places git does, and only the one the environment names when it does", () => {
    write({ ".config/git/config": "[user]\n name = first\n[a]\n b = 1\n", ".gitconfig": "[user]\n name = second\n", other: "[user]\n name = third\n" });
    expect(git(["config", "user.name"], copyGitSettings(copy, home)).trim()).toBe("second");
    expect(git(["config", "a.b"], copyGitSettings(copy, home)).trim()).toBe("1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "other"));
    expect(said(copyGitSettings(copy, home))).toEqual(["user.name\nthird"]);
  });

  it("holds real files alone, of links and of what they include too", () => {
    write({ "dot/gitconfig": "[include]\n path = parts/work\n path = ~/dot/home\n path = nowhere\n", "dot/parts/work": "[user]\n name = W\n", "dot/home": "[user]\n email = h@x.test\n", "dot/ignore": "*.tmp\n", "dot/attributes": "*.psd binary\n" });
    // A path in it is counted from where the link is, as git does.
    symlinkSync("dot/gitconfig", join(home, ".gitconfig"));
    symlinkSync("dot/parts", join(home, "parts"));
    write({ ".config/git/config": "[core]\n attributesFile = ~/dot/attributes\n" });
    symlinkSync("../../dot/ignore", join(home, ".config/git/ignore"));
    const main = copyGitSettings(copy, home);
    expect(said(main)).toEqual(["user.name\nW", "user.email\nh@x.test"]);
    expect(named(main).length).toBeGreaterThan(4);
    for (const path of named(main)) {
      expect(isAbsolute(path) && under(path, copy)).toBe(true);
      expect(lstatSync(path).isFile()).toBe(true);
    }
    expect(readFileSync(git(["config", "core.excludesFile"], main).trim(), "utf8")).toBe("*.tmp\n");
    expect(readFileSync(git(["config", "core.attributesFile"], main).trim(), "utf8")).toBe("*.psd binary\n");
  });

  it("leaves it to git which settings are for which folder, one made only now too", () => {
    write({ ".gitconfig": `[user]\n name = A\n[includeIf "gitdir:${home}/film/"]\n path = work\n[includeIf "gitdir:./beside/"]\n path = beside-it\n[includeIf "hasconfig:remote.*.url:https://x.test/**"]\n path = x\n`, work: "[user]\n name = W\n", "beside-it": "[user]\n name = B\n", x: "[user]\n email = x@x.test\n" });
    const main = copyGitSettings(copy, home);
    const name = (dir: string, key = "user.name"): string => git(["config", key], main, dir).trim();
    git(["init", "-q"], main);
    expect(name(join(home, "film"))).toBe("W");
    mkdirSync(join(home, "beside"));
    git(["init", "-q"], main, join(home, "beside"));
    expect(name(join(home, "beside"))).toBe("B");
    git(["remote", "add", "origin", "https://x.test/film"], main);
    expect(name(join(home, "film"), "user.email")).toBe("x@x.test");
  });

  it("names no folder, however a file is given, and nothing that is not there", () => {
    write({ ".gitconfig": "[core]\n excludesFile =\n attributesFile = ~/.config/git\n[blame]\n ignoreRevsFile = ~/gone\n[mailmap]\n file = ~/gone\n[commit]\n template = ~/gone\n", ".config/git/ignore": "*.tmp\n", ".config/git/credentials": "https://a:secret@x.test\n" });
    const main = copyGitSettings(copy, home);
    // An empty one says there is none, also in place of git's usual.
    expect(git(["config", "core.excludesFile"], main)).toBe("\n");
    expect(git(["config", "core.attributesFile"], main)).toBe("\n");
    git(["init", "-q"], main);
    writeFileSync(join(home, "film/a"), "a\n");
    git(["add", "a"], main);
    git(["-c", "user.name=A", "-c", "user.email=a@x.test", "commit", "-qm", "one"], main);
    expect(git(["blame", "a"], main)).toContain("(A ");
    expect(git(["status", "--short"], main)).toBe("");
    for (const file of readdirSync(copy)) expect(readFileSync(join(copy, file), "utf8")).not.toContain("secret");
  });

  it("is there also for a user with no settings, and one whose files include each other", () => {
    const main = copyGitSettings(copy, home);
    expect(existsSync(main)).toBe(true);
    expect(said(main)).toEqual([]);
    write({ ".gitconfig": "[include]\n path = b\n[user]\n name = A\n", b: "[include]\n path = .gitconfig\n" });
    copyGitSettings(copy, home);
  });
});
