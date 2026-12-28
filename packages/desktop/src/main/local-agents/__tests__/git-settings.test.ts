// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The copy of the user's git settings that the programs of local Agents read
 * (inner#2487, design 4.6), asked of git itself: it says what the user's say,
 * and every file it names is in the copy.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyGitSettings, gitSettingsFor } from "@desktop/main/local-agents/git-settings.js";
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
    const main = copyGitSettings(copy, home).main;
    expect(said(main)).toEqual(said());
    expect(said(main).length).toBe(8);
  });

  it("reads both places git does, and only the one the environment names when it does", () => {
    write({ ".config/git/config": "[user]\n name = first\n[a]\n b = 1\n", ".gitconfig": "[user]\n name = second\n", other: "[user]\n name = third\n" });
    expect(git(["config", "user.name"], copyGitSettings(copy, home).main).trim()).toBe("second");
    expect(git(["config", "a.b"], copyGitSettings(copy, home).main).trim()).toBe("1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "other"));
    expect(said(copyGitSettings(copy, home).main)).toEqual(["user.name\nthird"]);
  });

  it("holds real files alone, of links and of what they include too", () => {
    write({ "dot/gitconfig": "[include]\n path = parts/work\n path = ~/dot/home\n path = nowhere\n", "dot/parts/work": "[user]\n name = W\n", "dot/home": "[user]\n email = h@x.test\n", "dot/ignore": "*.tmp\n", "dot/attributes": "*.psd binary\n" });
    // A path in it is counted from where the link is, as git does.
    symlinkSync("dot/gitconfig", join(home, ".gitconfig"));
    symlinkSync("dot/parts", join(home, "parts"));
    write({ ".config/git/config": "[core]\n attributesFile = ~/dot/attributes\n" });
    symlinkSync("../../dot/ignore", join(home, ".config/git/ignore"));
    const main = copyGitSettings(copy, home).main;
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
    const main = copyGitSettings(copy, home).main;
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
    const main = copyGitSettings(copy, home).main;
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

  it("holds the certificates of a site, but no key to one", () => {
    write({ "ca.pem": "CA", "site.pem": "SITE", "key.pem": "secret", ".gitconfig": '[http]\n sslCAInfo = ~/ca.pem\n sslKey = ~/key.pem\n[http "https://x.test/A"]\n sslCAInfo = ~/site.pem\n' });
    const { main } = copyGitSettings(copy, home);
    const cert = (url: string): string => readFileSync(git(["config", "--get-urlmatch", "http.sslcainfo", url], main).trim(), "utf8");
    expect(cert("https://y.test/")).toBe("CA");
    expect(cert("https://x.test/A/b")).toBe("SITE");
    for (const file of readdirSync(copy)) expect(readFileSync(join(copy, file), "utf8")).not.toContain("secret");
  });

  it("runs the user's hooks for every repository, links to files and to folders too", () => {
    write({ "dot/check": "#!/bin/sh\n. \"$(dirname \"$0\")/lib/say\"\n", "dot/hooks/other": "", "shared/lib/say": "echo checked > ../said\n", ".gitconfig": "[core]\n hooksPath = ~/dot/hooks\n[user]\n name = A\n email = a@x.test\n" });
    chmodSync(join(home, "dot/check"), 0o555);
    symlinkSync("../check", join(home, "dot/hooks/pre-commit"));
    symlinkSync("../gone", join(home, "dot/hooks/commit-msg"));
    symlinkSync("../../shared/lib", join(home, "dot/hooks/lib"));
    // These lead back to where they lie, and to everything the user has.
    symlinkSync(".", join(home, "dot/hooks/round"));
    symlinkSync("../../dot/hooks", join(home, "shared/lib/back"));
    symlinkSync("../..", join(home, "dot/hooks/all"));
    const { main } = copyGitSettings(copy, home);
    const hooks = git(["config", "core.hooksPath"], main).trim();
    expect(under(hooks, copy)).toBe(true);
    // Linux makes no link to an empty path.
    expect(readlinkSync(join(hooks, "round"))).toBe(".");
    git(["init", "-q"], main);
    git(["commit", "-q", "--allow-empty", "-m", "one"], main);
    expect(readFileSync(join(home, "said"), "utf8")).toBe("checked\n");
  });

  it("runs hooks that find what they need from where they really lie, as npm's do", () => {
    write({
      "dot/hooks/node_modules/tool/cli.js": "#!/usr/bin/env node\nrequire('./lib.js');\n",
      "dot/hooks/node_modules/tool/lib.js": "require('fs').writeFileSync('../said', 'checked');\n",
      "dot/hooks/node_modules/.bin/.keep": "",
      "dot/hooks/pre-commit": "#!/bin/sh\n\"$(dirname \"$0\")/node_modules/.bin/tool\"\n",
      ".gitconfig": "[core]\n hooksPath = ~/dot/hooks\n[user]\n name = A\n email = a@x.test\n",
    });
    for (const file of ["node_modules/tool/cli.js", "pre-commit"]) chmodSync(join(home, "dot/hooks", file), 0o755);
    symlinkSync("../tool/cli.js", join(home, "dot/hooks/node_modules/.bin/tool"));
    // One by its full path stays in the copy as well.
    symlinkSync(join(home, "dot/hooks/node_modules"), join(home, "dot/hooks/packages"));
    const { main } = copyGitSettings(copy, home);
    const hooks = git(["config", "core.hooksPath"], main).trim();
    expect(under(realpathSync(join(hooks, "packages/.bin/tool")), copy)).toBe(true);
    git(["init", "-q"], main);
    git(["commit", "-q", "--allow-empty", "-m", "one"], main);
    expect(readFileSync(join(home, "said"), "utf8")).toBe("checked");
  });

  it("runs hooks of a package that is linked in from elsewhere, as `npm link` does", () => {
    write({
      "lint/cli.js": "#!/usr/bin/env node\nrequire('./lib.js');\n",
      "lint/lib.js": "require('fs').writeFileSync('../said', 'checked');\n",
      "dot/hooks/node_modules/.bin/.keep": "",
      "dot/hooks/pre-commit": "#!/bin/sh\n\"$(dirname \"$0\")/node_modules/.bin/lint\"\n",
      ".gitconfig": "[core]\n hooksPath = ~/dot/hooks\n[user]\n name = A\n email = a@x.test\n",
    });
    for (const file of ["lint/cli.js", "dot/hooks/pre-commit"]) chmodSync(join(home, file), 0o755);
    symlinkSync("../../../lint", join(home, "dot/hooks/node_modules/lint"));
    symlinkSync("../lint/cli.js", join(home, "dot/hooks/node_modules/.bin/lint"));
    const { main } = copyGitSettings(copy, home);
    git(["init", "-q"], main);
    git(["commit", "-q", "--allow-empty", "-m", "one"], main);
    expect(readFileSync(join(home, "said"), "utf8")).toBe("checked");
  });

  // As `npm install file:..` links them.
  it("runs hooks of the package the folder of hooks lies in", () => {
    write({
      "lint/bin/cli.js": "#!/usr/bin/env node\nrequire('./lib.js');\n",
      "lint/bin/lib.js": "require('fs').writeFileSync('../said', 'checked');\n",
      "lint/hooks/node_modules/.bin/.keep": "",
      "lint/hooks/pre-commit": "#!/bin/sh\n\"$(dirname \"$0\")/node_modules/.bin/lint\"\n",
      ".gitconfig": "[core]\n hooksPath = ~/lint/hooks\n[user]\n name = A\n email = a@x.test\n",
    });
    for (const file of ["lint/bin/cli.js", "lint/hooks/pre-commit"]) chmodSync(join(home, file), 0o755);
    symlinkSync("../..", join(home, "lint/hooks/node_modules/lint"));
    symlinkSync("node_modules/lint/bin", join(home, "lint/hooks/scripts"));
    symlinkSync("../../scripts/cli.js", join(home, "lint/hooks/node_modules/.bin/lint"));
    symlinkSync("node_modules/lint/bin/lib.js", join(home, "lint/hooks/commit-msg"));
    const { main } = copyGitSettings(copy, home);
    git(["init", "-q"], main);
    git(["commit", "-q", "--allow-empty", "-m", "one"], main);
    expect(readFileSync(join(home, "said"), "utf8")).toBe("checked");
    expect(readFileSync(join(git(["config", "core.hooksPath"], main).trim(), "commit-msg"), "utf8")).toContain("checked");
  });

  it("gives a new repository what the user's do, hooks that lie elsewhere too", () => {
    write({ "dot/hooks/pre-commit": "", ".gitconfig": "[init]\n templateDir = ~/template\n" });
    mkdirSync(join(home, "template"));
    symlinkSync("../dot/hooks", join(home, "template/hooks"));
    git(["init", "-q"], copyGitSettings(copy, home).main);
    expect(existsSync(join(home, "film/.git/hooks/pre-commit"))).toBe(true);
  });

  // Every setting of git's manual (2.49) that names something git reads by itself.
  it.each([
    "blame.ignoreRevsFile", "commit.template", "core.attributesFile", "core.excludesFile", "diff.orderFile", "fetch.fsck.skipList", "format.signatureFile", "fsck.skipList", "gpg.ssh.allowedSignersFile", "gpg.ssh.revocationFile", "http.proxySSLCAInfo", "http.sslCAInfo", "http.https://x.test/A.b.sslCAInfo", "mailmap.file", "receive.fsck.skipList",
  ])("holds a copy of the file %s names", (setting) => {
    write({ "dot/file": "what it says", ".gitconfig": "" });
    git(["config", "--global", setting, "~/dot/file"]);
    const at = git(["config", setting], copyGitSettings(copy, home).main).trim();
    expect(under(at, copy)).toBe(true);
    expect(readFileSync(at, "utf8")).toBe("what it says");
  });

  it.each(["core.hooksPath", "init.templateDir", "http.sslCAPath", "http.https://x.test/A.b.sslCAPath"])("holds a copy of the folder %s names", (setting) => {
    write({ "dot/in/file": "what it says", ".gitconfig": "" });
    git(["config", "--global", setting, "~/dot/in"]);
    const at = git(["config", setting], copyGitSettings(copy, home).main).trim();
    expect(under(at, copy)).toBe(true);
    expect(readFileSync(join(at, "file"), "utf8")).toBe("what it says");
  });

  // Git would stop at one it cannot read, for sites that ask for none too.
  it.each(["http.cookieFile", "http.proxySSLCert", "http.proxySSLKey", "http.sslCert", "http.sslKey", "http.https://x.test/A.b.sslKey"])("says nothing of the login %s names", (setting) => {
    write({ "dot/file": "secret", ".gitconfig": "" });
    git(["config", "--global", setting, "~/dot/file"]);
    const { main, of } = copyGitSettings(copy, home);
    expect(said(main)).toEqual([]);
    expect(of).not.toContain(join(home, "dot/file"));
    for (const file of readdirSync(copy)) expect(readFileSync(join(copy, file), "utf8")).not.toContain("secret");
  });

  it("lets git work where a file the user's settings name is gone", () => {
    write({ ".gitconfig": "[diff]\n orderFile = ~/gone\n[fsck]\n skipList = ~/gone\n[commit]\n template = ~/gone\n[format]\n signatureFile = ~/gone\n" });
    const main = copyGitSettings(copy, home).main;
    git(["init", "-q"], main);
    writeFileSync(join(home, "film/a"), "a\n");
    git(["add", "a"], main);
    expect(git(["status", "--short"], main)).toBe("A  a\n");
    expect(git(["diff", "--cached", "--stat"], main)).toContain("a |");
    git(["fsck"], main);
  });

  it("starts no git on a Mac without the developer tools, which would ask the user to install them", () => {
    write({ ".gitconfig": "[user]\n name = A\n" });
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "xcode-select"), "#!/bin/sh\nexit $(cat \"$(dirname \"$0\")/says\")\n");
    chmodSync(join(bin, "xcode-select"), 0o755);
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    writeFileSync(join(bin, "says"), "2");
    expect(gitSettingsFor(copy, undefined, home, "darwin")).toEqual({ needs: [], env: {} });
    writeFileSync(join(bin, "says"), "0");
    expect(gitSettingsFor(copy, undefined, home, "darwin").env).toHaveProperty("GIT_CONFIG_GLOBAL");
  });

  it("leaves a hooks folder that is counted from the repository, and one that holds the home folder", () => {
    write({ ".gitconfig": "[core]\n hooksPath = .hooks\n" });
    expect(git(["config", "core.hooksPath"], copyGitSettings(copy, home).main).trim()).toBe(".hooks");
    write({ ".gitconfig": "[core]\n hooksPath = ~/\n" });
    expect(git(["config", "core.hooksPath"], copyGitSettings(copy, home).main)).toBe("\n");
  });

  it("keeps what the computer's own settings ignore, when the user's say nothing of it", () => {
    write({ system: "[core]\n excludesFile = ~/theirs\n", theirs: "*.tmp\n", ".config/git/ignore": "*.log\n" });
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", undefined);
    vi.stubEnv("GIT_CONFIG_SYSTEM", join(home, "system"));
    const ignored = (): string => readFileSync(git(["config", "core.excludesFile"], copyGitSettings(copy, home).main).trim(), "utf8");
    expect(ignored()).toBe("*.tmp\n");
    write({ ".gitconfig": "[core]\n excludesFile = ~/mine\n", mine: "*.bak\n" });
    expect(ignored()).toBe("*.bak\n");
  });

  it("opens the files it is a copy of too, for tools that read those alone; never the passwords beside them", () => {
    write({ ".gitconfig": "[include]\n path = more\n", more: "[user]\n name = A\n", ".config/git/ignore": "*.tmp\n", ".config/git/credentials": "https://a:secret@x.test\n", other: "" });
    symlinkSync("../../other", join(home, ".config/git/attributes"));
    const { needs } = gitSettingsFor(copy, undefined, home);
    // A link cannot be opened.
    expect(needs).toEqual([join(copy, "git"), ...[".config/git/ignore", ".gitconfig", "more"].map((file) => join(home, file))]);
  });

  it("opens git's own places also when others are named, which are all the program's git reads", () => {
    write({ ".gitconfig": "[include]\n path = more\n", more: "[user]\n name = A\n", ".config/git/config": "", other: "[user]\n name = B\n" });
    const { needs, env } = gitSettingsFor(copy, join(home, "other"), home);
    expect(needs).toEqual(expect.arrayContaining([".gitconfig", "more", ".config/git/config", "other"].map((file) => join(home, file))));
    expect(said(env["GIT_CONFIG_GLOBAL"])).toEqual(["user.name\nB"]);
  });

  it("is there also for a user with no settings, and one whose files include each other", () => {
    const main = copyGitSettings(copy, home).main;
    expect(existsSync(main)).toBe(true);
    expect(said(main)).toEqual([]);
    write({ ".gitconfig": "[include]\n path = b\n[user]\n name = A\n", b: "[include]\n path = .gitconfig\n" });
    copyGitSettings(copy, home);
  });
});
