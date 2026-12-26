// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's program can reach (inner#2487, design 4.6): the network,
 * and of the user's own files only the Project's folder.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeLimits, codexLimits, codexPaths, under } from "@desktop/main/local-agents/limits.js";

let home = "";
afterEach(() => {
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
  home = "";
});

/**
 * A home folder with a Project's folder in it.
 * @param extra - How many more files lie in it.
 * @returns The Project's folder.
 */
function homeWith(extra: number): string {
  home = realpathSync(mkdtempSync(join(tmpdir(), "limits-home-")));
  for (const dir of ["Desktop", ".ssh", "app/film", "app/other"]) mkdirSync(join(home, dir), { recursive: true });
  for (let i = 0; i < extra; i++) writeFileSync(join(home, `file ${i}`), "");
  return join(home, "app", "film");
}

describe.skipIf(process.platform === "win32")("what the commands of Codex can touch", () => {
  it("is the Project's folder, and nothing beside the way to it", () => {
    const paths = codexPaths(homeWith(0), home);
    expect(paths).toMatchObject({ ":workspace_roots": "write", [join(home, "app/other")]: "deny", [join(home, "Desktop")]: "deny", [join(home, ".ssh")]: "deny" });
    for (const open of [home, join(home, "app"), join(home, "app/film")]) expect(paths).not.toHaveProperty([open]);
  });

  it("leaves readable where the PATH finds programs, and nothing that only lies beside it", () => {
    const project = homeWith(0);
    for (const dir of ["Library/pnpm", "Library/Mail", ".tool/bin", ".tool/lib", ".keeper/shims"]) mkdirSync(join(home, dir), { recursive: true });
    vi.stubEnv("PATH", [join(home, "Library/pnpm"), join(home, ".tool/bin"), join(home, ".keeper/shims")].join(":"));
    const paths = codexPaths(project, home);
    expect(paths).toMatchObject({ [join(home, "Library/pnpm")]: "read", [join(home, ".tool")]: "read", [join(home, ".keeper")]: "read", [join(home, "Library")]: "deny" });
  });

  it("leaves readable where the program really is, wherever its own settings are", () => {
    const project = homeWith(0);
    const release = join(home, ".codex", "packages", "standalone", "releases", "1");
    mkdirSync(join(release, "bin"), { recursive: true });
    writeFileSync(join(release, "bin", "codex"), "");
    vi.stubEnv("CODEX_HOME", join(home, "work"));
    const paths = codexPaths(project, home, [join(release, "bin", "codex")]);
    expect(paths).toMatchObject({ [join(home, ".codex")]: "deny", [release]: "read" });
  });

  it("leaves readable every folder a link on the way to the program lies in, and nothing beside them", () => {
    const project = homeWith(0);
    for (const dir of [".local/bin", "opt/codex/1", "opt/other"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, "opt/codex/1/codex-arm64"), "");
    symlinkSync("1", join(home, "opt/codex/current"));
    symlinkSync("../../opt/codex/current/codex-arm64", join(home, ".local/bin/codex"));
    vi.stubEnv("PATH", "");
    const paths = codexPaths(project, home, [join(home, ".local/bin/codex")]);
    expect(Object.entries(paths).filter(([, access]) => access === "read").map(([path]) => path)).toEqual([join(home, ".local"), join(home, "opt/codex"), join(home, "opt/codex/1")]);
    expect(paths).toMatchObject({ [join(home, "opt")]: "deny" });
  });

  it("closes on Linux, where nothing in a closed folder can be opened again, only what is beside the way to the program", () => {
    const project = homeWith(0);
    const release = join(home, ".codex/releases/1");
    for (const dir of [release, join(home, ".codex/sessions")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(release, "codex"), "");
    vi.stubEnv("PATH", "");
    for (const cwd of [project, tmpdir()]) {
      const paths = codexPaths(cwd, home, [join(release, "codex")], "linux");
      expect(paths).toMatchObject({ [release]: "read", [join(home, ".codex/sessions")]: "deny", [join(home, "Desktop")]: "deny" });
      for (const open of [home, join(home, ".codex"), join(home, ".codex/releases")]) expect(paths).not.toHaveProperty([open]);
    }
  });

  it("names real paths for a home folder that is a link, with what the PATH finds and Codex itself readable", () => {
    const project = homeWith(0);
    for (const dir of [".tool/bin", "apps/codex/bin", "apps/other"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, "apps/codex/bin/codex"), "");
    const link = `${home}-link`;
    symlinkSync(home, link);
    try {
      vi.stubEnv("PATH", join(link, ".tool/bin"));
      for (const platform of ["darwin", "linux"] as const) {
        const paths = codexPaths(project, link, ["/usr/bin/node", join(home, "apps/codex/bin/codex")], platform);
        expect(Object.keys(paths).filter((path) => under(path, link))).toEqual([]);
        expect(paths).toMatchObject({ [join(home, ".tool")]: "read", [join(home, "apps/codex")]: "read", [join(home, "Desktop")]: "deny", [join(home, "app/other")]: "deny" });
        // On macOS the folder around it is closed, and it is opened again in there.
        expect(paths).toMatchObject({ [platform === "linux" ? join(home, "apps/other") : join(home, "apps")]: "deny" });
      }
    } finally {
      rmSync(link);
    }
  });

  it("opens no more for a program that lies in a folder of the PATH itself", () => {
    const project = homeWith(0);
    for (const dir of ["Library/pnpm", "Library/Mail"]) mkdirSync(join(home, dir), { recursive: true });
    vi.stubEnv("PATH", join(home, "Library/pnpm"));
    const paths = codexPaths(project, home, [join(home, "Library/pnpm/codex")]);
    expect(paths).toMatchObject({ [join(home, "Library")]: "deny", [join(home, "Library/pnpm")]: "read" });
  });

  it("closes as one a folder the system does not let the client list", () => {
    const project = homeWith(0);
    chmodSync(join(home, "app"), 0o300);
    try {
      expect(codexPaths(project, home)).toMatchObject({ [join(home, "app")]: "deny", ":workspace_roots": "write" });
    } finally {
      chmodSync(join(home, "app"), 0o700);
    }
  });

  it("closes a very full home folder as one", () => {
    const project = homeWith(301);
    expect(codexPaths(project, home, undefined, "darwin")).toMatchObject({ [home]: "deny", ":workspace_roots": "write" });
    expect(codexPaths(project, home, undefined, "linux")).toMatchObject({ [join(home, "file 300")]: "deny" });
  });

  it("takes the signs of a pattern in a name for what they are", () => {
    const project = homeWith(0);
    mkdirSync(join(home, "a [1]"));
    expect(codexPaths(project, home)).toMatchObject({ [join(home, "a [[]1[]]")]: "deny", [join(home, "a [[]1[]]/**")]: "deny" });
  });
});

describe("Codex", () => {
  it("is started with a permission profile named after the build, with the network on", () => {
    const args = codexLimits("partner", homeWith(0));
    expect(args).toContain('default_permissions="partner"');
    expect(args).toContain('permissions.partner.extends=":workspace"');
    expect(args).toContain("permissions.partner.network.enabled=true");
  });
});

describe("Claude Code", () => {
  const limits = (platform: NodeJS.Platform) => JSON.parse(claudeLimits(platform)) as Record<string, Record<string, unknown>>;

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

  it("does not start on Linux without the packages its sandbox needs", () => {
    expect(limits("linux")["sandbox"]).toMatchObject({ failIfUnavailable: true });
  });
});
