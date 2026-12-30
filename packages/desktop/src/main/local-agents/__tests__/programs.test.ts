// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The programs a local Agent can run with (inner#2487, design 4.5 and 6.3):
 * the list, how each stands on this computer, installing and signing in.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Processes from "@desktop/main/local-agents/process.js";
import { createPrograms, makerInstaller, type Programs } from "@desktop/main/local-agents/programs.js";
import { binOf, readRegistry } from "@desktop/main/local-agents/registry.js";

const place = vi.hoisted(() => ({ bin: "", running: [] as string[] }));
vi.mock("@desktop/main/local-agents/process.js", async (original) => {
  const real = await original<typeof Processes>();
  return { ...real, env: () => ({ ...process.env, PATH: place.bin }), filesRunning: () => place.running };
});

const FAKE = join(import.meta.dirname, "fixtures", "fake-program.mjs");
const PLATFORM = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
const REGISTRY = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
let base = "";
let programs: Programs;
let answers: Record<string, () => Response>;
const changed = vi.fn();
const log = vi.fn();
const openPath = vi.fn<(path: string) => Promise<string>>();

/** The program itself, as a maker that publishes no archive has it downloaded. */
const PROGRAM = `#!${process.execPath}\nimport(${JSON.stringify(`file://${FAKE}`)});\n`;

/**
 * An entry of the registry that is the fake program.
 * @param id - Its id.
 * @param script - What it plays.
 * @param sha256 - Its checksum.
 * @returns The entry.
 */
const entry = (id: string, script: string, sha256?: string) => ({
  id, name: id.toUpperCase(), version: "1.2.3", license: "MIT",
  distribution: { binary: { [PLATFORM]: { archive: `https://dl.test/${id}`, cmd: `./${id}-cli`, args: ["acp", script], env: { FAKE_LOG: join(base, "log") }, ...(sha256 ? { sha256 } : {}) } } },
});

/**
 * Put Claude Code or Codex where the PATH finds it.
 * @param name - Its command.
 * @param body - What it does, in JavaScript.
 * @param version - The version it says it is.
 */
function maker(name: string, body = "", version = "9.0.0"): void {
  onPath(name, `if (process.argv[2] === "--version") { console.log("the program ${version}"); process.exit(); }\n${body}`);
}

/**
 * Put a program where the PATH finds it.
 * @param name - Its command.
 * @param body - What it does, in JavaScript.
 */
function onPath(name: string, body: string): void {
  writeFileSync(join(place.bin, name), `#!${process.execPath}\n${body}`);
  chmodSync(join(place.bin, name), 0o755);
}

/**
 * The programs as a client that starts now has them.
 * @param platform - The system.
 * @returns The programs.
 */
const start = (platform: NodeJS.Platform = process.platform): Programs =>
  createPrograms({
    home: join(base, "programs"), platform, who: { name: "partner", title: "Partner", version: "1.0.0" }, changed, log, openPath,
    get: async (url, signal) => {
      signal?.throwIfAborted();
      const answer = answers[url];
      if (!answer) throw new Error(`no network for ${url}`);
      return answer();
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  base = realpathSync(mkdtempSync(join(tmpdir(), "programs-")));
  place.bin = join(base, "bin");
  mkdirSync(place.bin);
  answers = {
    [REGISTRY]: () => Response.json({ agents: [entry("says", "says"), { ...entry("out", "signed-out"), icon: "https://cdn.test/out.svg" }, entry("slow", "slow"), { ...entry("odd", "old"), icon: "not an address" }, { id: "unreadable" }] }),
    ...Object.fromEntries(["says", "out", "slow", "odd"].map((id) => [`https://dl.test/${id}`, () => new Response(PROGRAM, { headers: { "content-length": String(PROGRAM.length) } })])),
  };
  programs = start();
});
afterEach(() => {
  programs.close();
  rmSync(base, { recursive: true, force: true });
});

describe("the registry", () => {
  it("leaves out what cannot run here, what it cannot read, and the programs driven directly", () => {
    const raw = {
      agents: [
        entry("says", "says"), { id: "../up", name: "x", version: "1", distribution: { npx: { package: "x" } } },
        { id: "elsewhere", name: "x", version: "1", distribution: { binary: { "plan9-mips": { archive: "https://a.test/a", cmd: "a" } } } },
        { id: "plain-http", name: "x", version: "1", distribution: { binary: { [PLATFORM]: { archive: "http://a.test/a", cmd: "a" } } } },
        { id: "codex-acp", name: "x", version: "1", distribution: { npx: { package: "x" } } },
        { id: "flag", name: "x", version: "1", distribution: { npx: { package: "--registry=https://a.test" } } },
        { id: "py", name: "x", version: "1", distribution: { uvx: { package: "py@1.0", args: ["acp"] } } },
      ],
    };
    expect(readRegistry(raw, PLATFORM).map(({ id }) => id)).toEqual(["says", "py"]);
  });

  it("takes an npm package's command as npx does", () => {
    expect(binOf("@a/tool", "cli.js")).toBe("cli.js");
    expect(binOf("@a/tool", { other: "o.js", tool: "t.js" })).toBe("t.js");
    expect(binOf("@a/tool", { other: "o.js" })).toBe("o.js");
  });
});

describe("the list", () => {
  it.skipIf(process.platform === "win32")("starts with Claude Code and Codex, and says which are here, each with its mark", async () => {
    onPath("codex", "");
    onPath("out-cli", "");
    expect(await programs.list()).toEqual([
      { id: "claude", name: "Claude Code", icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/claude-acp.svg", found: false },
      { id: "codex", name: "Codex", icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/codex-acp.svg", found: true },
      { id: "odd", name: "ODD", found: false },
      { id: "out", name: "OUT", icon: "https://cdn.test/out.svg", found: true },
      { id: "says", name: "SAYS", found: false },
      { id: "slow", name: "SLOW", found: false },
    ]);
  });

  it("without a network is the one read last, or else the two", async () => {
    const ask = answers[REGISTRY]!;
    delete answers[REGISTRY];
    expect((await programs.list()).map(({ id }) => id)).toEqual(["claude", "codex"]);
    answers[REGISTRY] = ask;
    expect(await programs.list()).toHaveLength(6);
    delete answers[REGISTRY];
    expect(await start().list()).toHaveLength(6);
  });
});

describe.skipIf(process.platform === "win32")("a program", () => {
  it("from npm runs with the PATH of today and the Node.js it was installed with", async () => {
    mkdirSync(join(base, "programs", "says"), { recursive: true });
    writeFileSync(join(base, "programs", "says", "installed.json"), JSON.stringify({ command: process.execPath, args: ["cli.js"], env: {}, path: "/node/bin" }));
    expect((await programs.launch("says"))!.env).toEqual({ PATH: `/node/bin:${place.bin}` });
  });

  it("that is here starts without the list, which is not waited for long either", async () => {
    await programs.prepare("says", "install");
    const waits = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort());
    try {
      programs = start();
      expect(await programs.launch("says")).not.toBeNull();
      expect(waits).not.toHaveBeenCalled();
      expect(await programs.list()).toHaveLength(6);
      expect(waits).toHaveBeenCalledWith(10_000);
    } finally {
      waits.mockRestore();
    }
  });

  it("is installed, checked and ready to start", async () => {
    answers[REGISTRY] = () => Response.json({ agents: [entry("says", "says", createHash("sha256").update(PROGRAM).digest("hex"))] });
    expect(await programs.state("says")).toEqual({ state: "missing" });
    expect(await programs.launch("says")).toBeNull();
    await programs.prepare("says", "install");
    expect(await programs.state("says")).toEqual({ state: "ready" });
    expect(await programs.launch("says")).toEqual({ command: join(base, "programs", "says", "1.2.3", "says-cli"), args: ["acp", "says"], env: { FAKE_LOG: join(base, "log") } });
    expect(changed).toHaveBeenCalledWith("says");
  });

  it("that asks for nothing by itself is started so that it asks", async () => {
    answers[REGISTRY] = () => Response.json({ agents: [entry("opencode", "says")] });
    onPath("opencode-cli", "");
    const { env = {} } = (await programs.launch("opencode"))!;
    expect(JSON.parse(env["OPENCODE_CONFIG_CONTENT"]!)).toEqual({ permission: { external_directory: "ask", bash: "ask" } });
    expect(env["FAKE_LOG"]).toBe(join(base, "log"));
  });

  it("that does not match its checksum is not kept, and can be tried again", async () => {
    answers[REGISTRY] = () => Response.json({ agents: [entry("says", "says", "0".repeat(64))] });
    await programs.prepare("says", "install");
    expect(await programs.state("says")).toEqual({ state: "failed", said: expect.stringContaining("checksum"), step: "install" });
    expect(await programs.launch("says")).toBeNull();
    answers[REGISTRY] = () => Response.json({ agents: [entry("says", "says")] });
    programs.close();
    programs = start();
    await programs.prepare("says", "install");
    expect(await programs.state("says")).toEqual({ state: "ready" });
  });

  it("cannot be put outside its own folder", async () => {
    const bad = entry("says", "says");
    bad.distribution.binary[PLATFORM]!.cmd = "../../../evil";
    answers[REGISTRY] = () => Response.json({ agents: [bad] });
    await programs.prepare("says", "install");
    expect(await programs.state("says")).toMatchObject({ state: "failed" });
    expect(existsSync(join(base, "evil"))).toBe(false);
  });

  it("nobody is signed in to says its ways, and is ready once one of them is done", async () => {
    await programs.prepare("out", "install");
    const methods = [{ id: "browser", name: "Browser" }, ...(process.platform === "darwin" ? [{ id: "screen", name: "Terminal" }] : [])];
    expect(await programs.state("out")).toEqual({ state: "signed_out", methods });
    await programs.prepare("out", "sign_in", "browser");
    expect(await programs.state("out")).toEqual({ state: "ready" });
  });

  it.skipIf(process.platform !== "darwin")("can ask its questions in a terminal window", async () => {
    openPath.mockImplementation(async (path) => {
      execFile("/bin/zsh", ["-f", path]);
      return "";
    });
    await programs.prepare("out", "install");
    await programs.prepare("out", "sign_in", "screen");
    expect(openPath).toHaveBeenCalledOnce();
    expect(await programs.state("out")).toEqual({ state: "ready" });
  });

  it("being signed in to can be left, which is no failure", async () => {
    await programs.prepare("slow", "install");
    const going = programs.prepare("slow", "sign_in");
    await vi.waitFor(async () => expect(await programs.state("slow")).toEqual({ state: "signing_in" }));
    programs.cancel("slow");
    await going;
    expect(await programs.state("slow")).toMatchObject({ state: "signed_out" });
  });

  it("whose sign-in failed remembers which way it was", async () => {
    await programs.prepare("out", "install");
    rmSync(join(base, "programs", "out"), { recursive: true });
    await programs.prepare("out", "sign_in", "browser");
    expect(await programs.state("out")).toMatchObject({ state: "failed", step: "sign_in", method: "browser" });
  });

  it("that does not start says why", async () => {
    await programs.prepare("odd", "install");
    expect(await programs.state("odd")).toEqual({ state: "failed", said: expect.stringContaining("version 0"), step: "install" });
  });

  it("said to be signed out by a run is looked at again", async () => {
    await programs.prepare("out", "install");
    await programs.prepare("out", "sign_in");
    expect(await programs.state("out")).toEqual({ state: "ready" });
    rmSync(join(base, "log.signed-in"));
    expect(await programs.state("out")).toEqual({ state: "ready" });
    programs.signedOut("out", true);
    expect(await programs.state("out")).toMatchObject({ state: "signed_out" });
  });
});

describe.skipIf(process.platform === "win32")("Claude Code and Codex", () => {
  it("stand as they themselves say", async () => {
    programs = start("darwin");
    expect(await programs.state("claude")).toEqual({ state: "missing" });
    maker("claude", `const [a] = process.argv.slice(2); const ok = require("fs").existsSync(${JSON.stringify(join(base, "in"))}); if (process.argv[3] === "login") { require("fs").writeFileSync(${JSON.stringify(join(base, "in"))}, ""); } else if (a === "auth") { console.log(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }`);
    expect(await programs.state("claude")).toEqual({ state: "signed_out", methods: [] });
    await programs.prepare("claude", "sign_in");
    expect(await programs.state("claude")).toEqual({ state: "ready" });
    expect(await programs.launch("claude")).toEqual({ command: join(place.bin, "claude"), args: [] });
    // It goes on saying so once its sign-in has run out, which only a run finds.
    programs.signedOut("claude", true);
    expect(await programs.state("claude")).toEqual({ state: "signed_out", methods: [] });
    await programs.prepare("claude", "sign_in");
    expect(await programs.state("claude")).toEqual({ state: "ready" });
    programs.signedOut("claude", true);
    programs.signedOut("claude", false);
    expect(await programs.state("claude")).toEqual({ state: "ready" });
  });

  it.each([
    [{ account: { type: "chatgpt" }, requiresOpenaiAuth: true }, "ready"],
    [{ account: null, requiresOpenaiAuth: true }, "signed_out"],
    [{ account: null, requiresOpenaiAuth: false }, "ready"],
  ])("Codex with %j is %s", async (account, state) => {
    maker("codex", `require("readline").createInterface({ input: process.stdin }).on("line", (line) => { const m = JSON.parse(line); if (m.id) console.log(JSON.stringify({ id: m.id, result: m.method === "account/read" ? ${JSON.stringify(account)} : {} })); });`);
    expect(await programs.state("codex")).toMatchObject({ state });
  });

  it("Claude Code on Linux says which packages its limits need", async () => {
    maker("claude");
    onPath("bwrap", "");
    onPath("dnf", "");
    programs.close();
    programs = start("linux");
    expect(await programs.state("claude")).toEqual({ state: "needs_packages", command: "sudo dnf install -y socat" });
    onPath("socat", "");
    expect(await programs.state("claude")).not.toMatchObject({ state: "needs_packages" });
  });

  it("Codex on Linux, which brings its own, says so only when that is not let work", async () => {
    const codex = (sandbox: string): void => maker("codex", `if (process.argv[2] === "sandbox") { ${sandbox} process.exit(); }
      require("readline").createInterface({ input: process.stdin }).on("line", (line) => { const m = JSON.parse(line); if (m.id) console.log(JSON.stringify({ id: m.id, result: { requiresOpenaiAuth: false } })); });`);
    onPath("apt-get", "");
    codex("");
    expect(await start("linux").state("codex")).toEqual({ state: "ready" });
    codex('process.stderr.write("bwrap: setting up uid map: Permission denied"); process.exit(1);');
    expect(await start("linux").state("codex")).toEqual({ state: "needs_packages", command: "sudo apt-get install -y bubblewrap" });
    onPath("bwrap", "");
    expect(await start("linux").state("codex")).toEqual({ state: "needs_packages", command: expect.stringContaining("/etc/apparmor.d/bwrap") });
  });

  it("Codex is only asked how it stands with its plugins off, which it would leave half fetched", async () => {
    maker("codex", `require("fs").writeFileSync(${JSON.stringify(join(base, "args"))}, process.argv.slice(2).join(" "));
      require("readline").createInterface({ input: process.stdin }).on("line", (line) => { const m = JSON.parse(line); if (m.id) console.log(JSON.stringify({ id: m.id, result: {} })); });`);
    await start("linux").launch("codex");
    expect(readFileSync(join(base, "args"), "utf8")).toBe("app-server -c features.plugins=false");
  });

  it("Codex on Linux is started, and tried, with where it runs from open to it", async () => {
    const lies = join(base, "apps", "codex");
    place.running = [process.execPath, lies];
    maker("codex", `if (process.argv[2] === "sandbox") { process.stderr.write(process.argv.slice(3).join(" ") + " in " + process.cwd()); process.exit(1); }
      require("readline").createInterface({ input: process.stdin }).on("line", (line) => { const m = JSON.parse(line); if (m.id) console.log(JSON.stringify({ id: m.id, result: {} })); });`);
    expect(await start("linux").launch("codex")).toEqual({ command: join(place.bin, "codex"), args: [], lies: place.running });
    // The settings say when it cannot work within them.
    expect(await start("linux").state("codex")).toEqual({ state: "failed", said: expect.stringMatching(/permissions\..*filesystem=.* -- true in .*\.empty$/) as string, step: "install" });
  });

  it("say how to let the limits work where Ubuntu stops them, and what stops them otherwise", async () => {
    maker("claude");
    onPath("socat", "");
    onPath("bwrap", 'process.stderr.write("bwrap: setting up uid map: Permission denied"); process.exit(1);');
    expect(await start("linux").state("claude")).toEqual({ state: "needs_packages", command: expect.stringMatching(/^printf .*\/etc\/apparmor\.d\/bwrap .*&& sudo systemctl reload apparmor$/) });
    onPath("bwrap", 'process.stderr.write("bwrap: no such thing"); process.exit(1);');
    expect(await start("linux").state("claude")).toEqual({ state: "failed", said: "bwrap: no such thing", step: "install" });
  });

  it("need curl to be installed on Linux", async () => {
    onPath("apt-get", "");
    expect(await start("linux").state("claude")).toEqual({ state: "needs_packages", command: "sudo apt-get install -y curl" });
    onPath("curl", "");
    expect(await start("linux").state("claude")).toEqual({ state: "missing" });
  });

  it.each(["claude", "codex"])("%s too old to keep to the folder is not started, unless a newer one is there too", async (id) => {
    programs = start("darwin");
    maker(id, "", "0.9.14");
    expect(await programs.state(id)).toEqual({ state: "outdated" });
    expect(await programs.launch(id)).toBeNull();
    const older = place.bin;
    place.bin = join(base, "newer");
    mkdirSync(place.bin);
    maker(id);
    const newer = place.bin;
    place.bin = [older, newer].join(":");
    expect(await programs.launch(id)).toEqual({ command: join(newer, id), args: [] });
  });

  it("Codex that falls over is not said to be signed out", async () => {
    maker("codex", 'process.stderr.write("bad config"); process.exit(1);');
    expect(await programs.state("codex")).toEqual({ state: "failed", said: "bad config", step: "install" });
  });

  it("a sign-in that fails says what the program said", async () => {
    maker("codex", 'process.stderr.write("port in use"); process.exit(1);');
    await programs.prepare("codex", "sign_in");
    expect(await programs.state("codex")).toEqual({ state: "failed", said: "port in use", step: "sign_in" });
  });

  it("are installed by their makers' own installers", () => {
    expect(makerInstaller("claude", "linux").args.at(-1)).toContain("https://claude.ai/install.sh");
    expect(makerInstaller("codex", "darwin").args.at(-1)).toContain("https://chatgpt.com/codex/install.sh");
    expect(makerInstaller("claude", "win32")).toMatchObject({ command: "powershell.exe", args: expect.arrayContaining([expect.stringContaining("https://claude.ai/install.ps1")]) });
  });
});

it("keeps nothing half written", async () => {
  await programs.list();
  expect(JSON.parse(readFileSync(join(base, "programs", "registry.json"), "utf8"))).toHaveProperty("agents");
});
