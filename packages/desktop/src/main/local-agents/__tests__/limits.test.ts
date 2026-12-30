// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's program can reach (inner#2487, design 4.6): the network,
 * and of the user's own files only the Project's folder.
 */

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Fs from "node:fs";
import { claudeLimits, codexLimits, codexPaths, under } from "@desktop/main/local-agents/limits.js";

// Folders no test may make, such as /mnt, are said to be there.
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  return { ...real, existsSync: vi.fn(real.existsSync), realpathSync: vi.fn(real.realpathSync) };
});
const { existsSync: realExists, realpathSync: realReal } = await vi.importActual<typeof Fs>("node:fs");

let home = "";
afterEach(() => {
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
  home = "";
});

/**
 * A home folder with a Project's folder in it.
 * @returns The Project's folder.
 */
function homeWith(): string {
  home = realpathSync(mkdtempSync(join(tmpdir(), "limits-home-")));
  for (const dir of ["Desktop", ".ssh", "app/film", "app/other"]) mkdirSync(join(home, dir), { recursive: true });
  return join(home, "app", "film");
}

/**
 * What of the home folder can be read, from there.
 * @param paths - The access by path.
 * @returns The paths.
 */
const readable = (paths: Record<string, unknown>): string[] => Object.keys(paths).filter((path) => paths[path] === "read" && under(path, home)).map((path) => relative(home, path));

/**
 * What Claude Code's commands can read of a home folder, from there.
 * @param of - The home folder.
 * @param project - The Project's folder.
 * @param given - What it is given for the run.
 * @returns The paths.
 */
const claudeReads = (of: string, project = join(of, "app/film"), given: string[] = []): string[] => (claudeLimits(project, given, "darwin", of) as { sandbox: { filesystem: { allowRead: string[] } } }).sandbox.filesystem.allowRead.filter((path) => under(path, of)).map((path) => relative(of, path));

describe.skipIf(process.platform === "win32")("what the commands of Codex can touch", () => {
  it("is the Project's folder, temporary files and the system, and nothing of the user's that is not named", () => {
    const paths = codexPaths(homeWith(), home, [], [], "linux");
    expect(paths).toMatchObject({ ":workspace_roots": { ".": "write" }, ":tmpdir": "write", ":slash_tmp": "write", ":minimal": "read" });
    expect(readable(paths)).toEqual([]);
    expect(Object.values(paths)).not.toContain("deny");
  });

  it("lets git work in the Project's folder, but not what git runs of its own accord, by which commands would leave the limits", () => {
    const project = homeWith();
    expect(codexPaths(project, home)[":workspace_roots"]).toEqual({ ".": "write", ".git": "write" });
    mkdirSync(join(project, ".git/hooks"), { recursive: true });
    writeFileSync(join(project, ".git/config"), "");
    expect(codexPaths(project, home)[":workspace_roots"]).toEqual({ ".": "write", ".git": "write", ".git/config": "read", ".git/hooks": "read" });
  });

  it("leaves readable where the PATH finds programs, with the lib beside a bin, and nothing that holds them", () => {
    const project = homeWith();
    for (const dir of ["Library/pnpm", "Dropbox/bin", "Dropbox/taxes", ".tool/bin", ".tool/lib", ".tool/share", ".keeper/shims", ".cargo/bin"]) mkdirSync(join(home, dir), { recursive: true });
    symlinkSync("Dropbox/bin", join(home, "bin"));
    vi.stubEnv("PATH", ["bin", "Library/pnpm", ".tool/bin", ".keeper/shims", ".cargo/bin"].map((dir) => join(home, dir)).join(":"));
    const open = ["Dropbox/bin", "Library/pnpm", ".tool/bin", ".tool/lib", ".keeper/shims", ".cargo/bin"];
    expect(readable(codexPaths(project, home))).toEqual(open);
    expect(claudeReads(home)).toEqual(open);
  });

  it("opens no folder of the PATH that holds the home folder, or is a disk", () => {
    vi.stubEnv("PATH", [homeWith(), home, dirname(home), "/", "/Volumes", ""].join(":"));
    expect(readable(codexPaths(join(home, "app/film"), home))).toEqual([]);
  });

  it("leaves readable where common tools keep themselves, the versions their managers put in and the settings those read", () => {
    const project = homeWith();
    const places = [
      ".asdf", ".cache/node/corepack", ".goenv", ".jenv", ".local/share/mise", ".local/share/uv/python", ".local/share/uv/tools", ".local/state/fnm_multishells", ".nodenv", ".nvm", ".pyenv",
      "Library/Caches/node/corepack", "Library/Python",
    ];
    for (const dir of [...places, ".local/share/keyrings"]) mkdirSync(join(home, dir), { recursive: true });
    for (const file of [".tool-versions", ".local/share/uv/credentials", ".npmrc"]) writeFileSync(join(home, file), "");
    vi.stubEnv("PATH", "");
    for (const open of [readable(codexPaths(project, home)), claudeReads(home)]) expect(open.sort()).toEqual([...places, ".tool-versions"].sort());
  });

  it("opens none of the user's git settings, but what it is given for a run", () => {
    const project = homeWith();
    mkdirSync(join(home, ".config/git"), { recursive: true });
    for (const file of [".gitconfig", ".config/git/config", ".config/git/ignore", ".config/git/credentials"]) writeFileSync(join(home, file), "");
    mkdirSync(join(home, "agent-temp/agent-1/git"), { recursive: true });
    // A file it is given may lie in a folder named as those of programs are.
    for (const dir of ["dot/bin", "dot/lib"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, "dot/bin/ignore"), "");
    const open = ["agent-temp/agent-1/git", "dot/bin/ignore"];
    const given = open.map((path) => join(home, path));
    vi.stubEnv("PATH", "");
    expect(readable(codexPaths(project, home, [], given))).toEqual(open);
    expect(claudeReads(home, project, given)).toEqual(open);
  });

  it("opens of a tool what it runs on, and not the logins beside it", () => {
    const project = homeWith();
    const [needed, logins] = [
      [".config/mise/conf.d", ".config/mise/config.toml", ".config/mise/tasks", ".deno/bin", ".local/state/mise/trusted-configs"],
      [".config/mise/age.txt", ".config/mise/github_tokens.toml", ".deno/deployctl/credentials.json", ".local/state/mise/github-oauth-tokens.toml"],
    ];
    for (const path of [...needed, ...logins]) mkdirSync(join(home, path), { recursive: true });
    vi.stubEnv("PATH", "");
    for (const open of [readable(codexPaths(project, home)), claudeReads(home)]) expect(open.sort()).toEqual(needed);
  });

  it.runIf(process.platform === "darwin")("leaves readable the fonts and scripts macOS keeps for its own commands", () => {
    expect(codexPaths(homeWith(), home)).toMatchObject({ "/System/Library": "read" });
  });

  it("opens no folder of the PATH that is counted from where a command runs", () => {
    const project = homeWith();
    vi.stubEnv("PATH", "bin:./tools:.");
    const paths = Object.keys(codexPaths(project, home));
    expect(paths).not.toContain(process.cwd());
    expect(paths.filter((path) => path.startsWith("."))).toEqual([]);
  });

  it("leaves readable where the program really is, wherever its own settings are", () => {
    const project = homeWith();
    const release = join(home, "apps", "codex", "1");
    mkdirSync(join(release, "bin"), { recursive: true });
    writeFileSync(join(release, "bin", "codex"), "");
    mkdirSync(join(home, "Downloads"));
    writeFileSync(join(home, "Downloads/codex-arm64"), "");
    symlinkSync("apps/codex/1/bin/codex", join(home, "codex"));
    vi.stubEnv("PATH", "");
    vi.stubEnv("CODEX_HOME", join(home, "work"));
    expect(readable(codexPaths(project, home, [join(home, "codex")]))).toEqual(["apps/codex/1/bin"]);
    // Beside one that lies among the user's own files nothing opens.
    expect(readable(codexPaths(project, home, [join(home, "Downloads/codex-arm64")]))).toEqual(["Downloads/codex-arm64"]);
  });

  it("passes over the folders of Windows in the PATH in WSL alone", () => {
    const project = homeWith();
    vi.stubEnv("PATH", "/mnt/c/tools/bin");
    vi.mocked(existsSync).mockImplementation((path) => String(path).startsWith("/mnt") || realExists(path));
    vi.mocked(realpathSync).mockImplementation(((path: string) => (path.startsWith("/mnt") ? path : realReal(path))) as typeof realpathSync);
    try {
      expect(codexPaths(project, home, [], [], "linux")).toMatchObject({ "/mnt/c/tools/bin": "read" });
      vi.stubEnv("WSL_DISTRO_NAME", "Ubuntu");
      expect(codexPaths(project, home, [], [], "linux")).not.toHaveProperty(["/mnt/c/tools/bin"]);
    } finally {
      vi.mocked(existsSync).mockImplementation(realExists);
      vi.mocked(realpathSync).mockImplementation(realReal);
    }
  });

  it("names real paths for a home folder that is a link", () => {
    const project = homeWith();
    for (const dir of [".tool/bin", "apps/codex/bin"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, "apps/codex/bin/codex"), "");
    const link = `${home}-link`;
    symlinkSync(home, link);
    try {
      vi.stubEnv("PATH", join(link, ".tool/bin"));
      const paths = codexPaths(project, link, [join(link, "apps/codex/bin/codex")]);
      expect(Object.keys(paths).filter((path) => under(path, link))).toEqual([]);
      expect(readable(paths)).toEqual([".tool/bin", "apps/codex/bin"]);
    } finally {
      rmSync(link);
    }
  });

  it("keeps what lies in the Project's folder writable, also where the PATH names it", () => {
    const project = homeWith();
    mkdirSync(join(project, "bin"));
    vi.stubEnv("PATH", join(project, "bin"));
    expect(readable(codexPaths(project, home))).toEqual([]);
  });

  it("opens nothing whose name Codex takes for a pattern, which would open more", () => {
    const project = homeWith();
    mkdirSync(join(home, "a [1]/bin"), { recursive: true });
    vi.stubEnv("PATH", join(home, "a [1]/bin"));
    expect(readable(codexPaths(project, home))).toEqual([]);
  });
});

describe("Codex", () => {
  it("is started with a permission profile named after the build, with the network on", () => {
    const args = codexLimits("partner", homeWith());
    expect(args).toContain('default_permissions="partner"');
    // What it extends could read everything.
    if (process.platform !== "win32") expect(args.join()).not.toContain("extends");
    expect(args).toContain("permissions.partner.network.enabled=true");
    if (process.platform !== "win32") expect(args.at(-1)).toContain('":workspace_roots"={"."="write",".git"="write"}');
  });

  it("can commit on Windows too, where it can read what the user can, and does not write into the hooks or the settings of git", () => {
    const project = homeWith();
    const profile = (): string[] => codexLimits("partner", project, [], [], "win32").filter((arg) => arg.includes("extends") || arg.includes("filesystem"));
    expect(profile()).toEqual(['permissions.partner.extends=":workspace"', 'permissions.partner.filesystem={":workspace_roots"={"."="write",".git"="write"}}']);
    mkdirSync(join(project, ".git/hooks"), { recursive: true });
    writeFileSync(join(project, ".git/config"), "");
    expect(profile()[1]).toContain('".git/config"="read",".git/hooks"="read"');
  });
});

describe("Claude Code", () => {
  const limits = (platform: NodeJS.Platform) => claudeLimits(tmpdir(), [], platform) as Record<string, Record<string, unknown>>;

  it("keeps its file tools to the folder on every system, and asks nobody about commands or the web", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(limits(platform)["permissions"]).toMatchObject({ blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true });
      expect(limits(platform)["permissions"]?.["allow"]).toEqual(expect.arrayContaining(["Bash", "WebSearch", "WebFetch"]));
    }
  });

  it("runs commands in its sandbox, which they cannot ask to leave; Windows has none", () => {
    expect(limits("darwin")["sandbox"]).toMatchObject({ enabled: true, allowUnsandboxedCommands: false, network: { allowedDomains: ["*"] } });
    expect(limits("win32")).not.toHaveProperty("sandbox");
  });

  it("may make and clone git repositories in the folder", () => {
    expect(limits("darwin")["sandbox"]).toMatchObject({ allowNewRepositories: true });
  });

  it("does not start on Linux without the packages its sandbox needs", () => {
    expect(limits("linux")["sandbox"]).toMatchObject({ failIfUnavailable: true });
  });
});
