// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the pages may do about local Agents, and the runs they start
 * (inner#2487, design 4.7 to 4.9), with a fake program for the real one.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopProject, LocalRunEvent, LocalRunStart } from "@breatic/shared";
import type { Launch } from "@desktop/main/local-agents/adapter.js";
import { folderOf, localAgentHandlers, type Handler } from "@desktop/main/local-agents/bridge.js";
import { createToolServer, type ToolServer } from "@desktop/main/local-agents/mcp.js";
import type { Programs } from "@desktop/main/local-agents/programs.js";
import { createRuns, type Runs } from "@desktop/main/local-agents/runs.js";
import { openStore, type Store } from "@desktop/main/local-agents/store.js";

const FAKE = join(import.meta.dirname, "fixtures", "fake-program.mjs");
const PROJECT: DesktopProject = { userId: "u1", projectId: "p1", name: "Film" };
const changed = vi.fn();
const keepAwake = vi.fn();
const hostFor = vi.fn();
const pageReady = vi.fn();
const openPath = vi.fn(async () => "");
const fillFileInput = vi.fn(async () => undefined);
const signedOut = vi.fn();
let base = "";
let home = "";
let picked: string | null = null;
let script: string;
let launch: Launch | null;
let store: Store;
let runs: Runs;
let tools: ToolServer;
let events: Array<LocalRunEvent & { runId: string }>;
let handlers: Record<string, Handler<string>>;

/** The client as it starts. */
function start(): void {
  store = openStore(join(base, "local-agents.json"));
  tools = createToolServer("partner");
  runs = createRuns({
    store, tools, keepAwake, temp: base, who: { name: "partner", title: "Partner", version: "1.0.0" },
    programs: { launch: async (id) => launch ?? { command: process.execPath, args: [FAKE, id === "claude" ? "claude" : "acp", script], env: { FAKE_LOG: join(base, "log") } }, signedOut },
    folderOf: (project) => folderOf({ store, home, productName: "Partner", changed }, project),
    emit: (runId, event) => events.push({ runId, ...event }),
  });
  handlers = localAgentHandlers<string>({
    store, runs, home, changed, hostFor, pageReady, openPath, fillFileInput, productName: "Partner", computerName: "Desk", temp: base, log: vi.fn(),
    programs: { list: async () => [{ id: "claude", name: "Claude Code", found: true }, { id: "other", name: "Other", found: true }] } as unknown as Programs,
    fromServer: (event) => event !== "elsewhere",
    fromHost: (event) => event === "host",
    pickFolder: async () => picked,
  });
}

/**
 * Call a channel as a page does.
 * @param channel - The channel.
 * @param args - What it is given.
 * @returns The answer.
 */
const app = async (channel: string, ...args: unknown[]): Promise<unknown> => handlers[`local-agents:${channel}`]!("app", ...args);
const host = async (channel: string, ...args: unknown[]): Promise<unknown> => handlers[`agent-host:${channel}`]!("host", ...args);

/**
 * Start a turn.
 * @param over - What differs from the first turn of an Agent.
 * @returns What starting answers.
 */
const begin = (over: Partial<LocalRunStart> = {}): Promise<unknown> =>
  host("start", { runId: "r1", conversationId: "c1", turnIndex: 1, project: PROJECT, instructions: "You direct.", text: "hello", tools: [{ name: "echo", description: "", inputSchema: {} }], ...over });
/**
 * Wait for an event.
 * @param kind - Which kind.
 * @returns The event.
 */
const heard = <K extends LocalRunEvent["kind"]>(kind: K): Promise<Extract<LocalRunEvent, { kind: K }>> =>
  vi.waitFor(() => {
    const event = events.findLast((one) => one.kind === kind);
    if (!event) throw new Error(`no ${kind} yet, but ${JSON.stringify(events)}`);
    return event as unknown as Extract<LocalRunEvent, { kind: K }>;
  }, 5000);
/**
 * The arguments the program was last started with.
 * @returns The arguments.
 */
const startedWith = (): string[] => readFileSync(join(base, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args?: string[] }).findLast((one) => one.args)!.args!;

beforeEach(() => {
  vi.clearAllMocks();
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "bridge-")));
  home = join(base, "home");
  mkdirSync(home);
  events = [];
  script = "claude";
  launch = null;
  start();
});
afterEach(() => {
  runs.stopAll();
  tools.close();
  // Windows lets go of a folder only once the program that ran in it has ended.
  rmSync(base, { recursive: true, force: true, maxRetries: 20 });
});

describe("who may call", () => {
  it("nobody but the server's pages, and starting programs only the hidden one", async () => {
    for (const [channel, handler] of Object.entries(handlers)) {
      await expect((async () => handler("elsewhere", PROJECT))(), channel).rejects.toThrow("not allowed");
      if (channel.startsWith("agent-host:")) await expect((async () => handler("app", "r1", "x"))(), channel).rejects.toThrow("not allowed");
    }
  });

  it("nobody with anything but what the channel takes", async () => {
    await expect(app("folder", "../..")).rejects.toThrow();
    await expect(app("prepare", "claude", "rm -rf")).rejects.toThrow();
    await expect(host("start", { runId: "r1", command: "sh" })).rejects.toThrow();
    await expect(app("choose", "sh")).rejects.toThrow("not in the list");
  });
});

describe("this computer", () => {
  it("keeps its id, its program and the Projects' folders", async () => {
    const computer = await app("computer");
    expect(computer).toMatchObject({ name: "Desk" });
    expect(await app("chosen")).toBeNull();
    await app("choose", "claude");
    const path = join(home, "Partner", "Film");
    // Before there is one, where it would be made, and nothing is made by asking.
    expect(await app("folder", PROJECT)).toEqual({ path, shown: process.platform === "win32" ? path : "~/Partner/Film", missing: false, made: false });
    expect(existsSync(path)).toBe(false);
    changed.mockClear();
    expect(await app("open-folder", PROJECT)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(path);
    await app("open-folder", PROJECT);
    expect(changed).toHaveBeenCalledOnce();
    start();
    expect(await app("computer")).toEqual(computer);
    expect(await app("chosen")).toEqual({ id: "claude", name: "Claude Code" });
    expect(await app("folder", PROJECT)).toMatchObject({ path, missing: false, made: true });
    // The name is taken by then, so another user's is made beside it.
    expect(await app("folder", { ...PROJECT, userId: "u2" })).toMatchObject({ path: `${path} 2`, made: false });
  });

  it("makes the folder it named when an Agent is made, and only when the Project has none", async () => {
    const { path } = (await app("folder", PROJECT)) as { path: string };
    await app("make-folder", PROJECT);
    expect(existsSync(path)).toBe(true);
    await app("make-folder", PROJECT);
    expect(await app("folder", PROJECT)).toMatchObject({ path, made: true });
    expect(existsSync(`${path} 2`)).toBe(false);
  });

  it("takes a folder the user picks, but not their home folder", async () => {
    expect(await app("choose-folder", PROJECT)).toBe("canceled");
    picked = home;
    expect(await app("choose-folder", PROJECT)).toBe("refused");
    picked = join(base, "mine");
    mkdirSync(picked);
    expect(await app("choose-folder", PROJECT)).toBe("chosen");
    rmSync(picked, { recursive: true });
    expect(await app("folder", PROJECT)).toMatchObject({ path: picked, missing: true, made: true });
    expect(await app("open-folder", PROJECT)).toBe(false);
  });

  it("opens the hidden page for whoever is signed in", async () => {
    await app("signed-in", "u1");
    await app("signed-in", null);
    expect(hostFor.mock.calls).toEqual([["u1"], [null]]);
  });
});

describe("files the user gives", () => {
  it("are copied into the folder, a pasted one and one that comes in pieces too", async () => {
    const cat = join(base, "cat.png");
    writeFileSync(cat, "meow");
    const [kept, pasted, again] = (await app("give-files", PROJECT, [{ name: "cat.png", path: cat }, { name: "image.png", bytes: new Uint8Array([1, 2]) }, { name: "x", path: cat }])) as string[];
    expect(kept).toMatch(/assets.originals.cat-\w{8}\.png$/);
    expect(again).toBe(kept);
    expect(readFileSync(pasted!)).toEqual(Buffer.from([1, 2]));
    const file = { id: "f1", name: "note.txt" };
    expect(await host("give-bytes", PROJECT, { ...file, last: false }, new TextEncoder().encode("a"))).toBeNull();
    const path = (await host("give-bytes", PROJECT, { ...file, last: true }, new TextEncoder().encode("b"))) as string;
    expect(readFileSync(path, "utf8")).toBe("ab");
    expect(readdirSync(base).filter((name) => name.startsWith("given-"))).toEqual([]);
  });

  it("leave nothing behind when they are given up half-way, or the page loads again", async () => {
    const bytes = new TextEncoder().encode("a");
    const given = (): string[] => readdirSync(base).filter((name) => name.startsWith("given-"));
    await host("give-bytes", PROJECT, { id: "f1", name: "a.txt", last: false }, bytes);
    expect(given()).toHaveLength(1);
    expect(await host("give-bytes", PROJECT, { id: "f1", name: "a.txt", last: true }, null)).toBeNull();
    expect(given()).toEqual([]);
    await host("give-bytes", PROJECT, { id: "f2", name: "a.txt", last: false }, bytes);
    await host("ready");
    expect(pageReady).toHaveBeenCalledOnce();
    expect(given()).toEqual([]);
  });

  it("go into the page's file input only from the run's folder", async () => {
    await app("choose", "other");
    script = "asks";
    await begin();
    const folder = join(home, "Partner", "Film");
    writeFileSync(join(folder, "a.mp4"), "");
    writeFileSync(join(base, "secret.txt"), "");
    symlinkSync(join(base, "secret.txt"), join(folder, "link.txt"));
    expect(await host("fill-file-input", "r1", "a.mp4", "input")).toBe(true);
    expect(fillFileInput).toHaveBeenCalledExactlyOnceWith("input", join(folder, "a.mp4"));
    for (const path of ["link.txt", "../../../secret.txt", join(base, "secret.txt"), "none"]) expect(await host("fill-file-input", "r1", path, "input")).toBe(false);
    expect(await host("fill-file-input", "r2", "a.mp4", "input")).toBe(false);
  });
});

describe("a run", () => {
  it("works in the Project's folder and tells what it does until it is done", async () => {
    await app("choose", "claude");
    expect(await begin()).toEqual({ hears: true });
    await heard("done");
    expect(events.every(({ runId }) => runId === "r1")).toBe(true);
    expect(existsSync(join(home, "Partner", "Film"))).toBe(true);
    expect(keepAwake.mock.calls).toEqual([[true], [false]]);
    expect(await host("say", "r1", "more")).toBe(false);
  });

  it("that is done shows its program is signed in", async () => {
    await app("choose", "claude");
    await begin();
    await heard("done");
    expect(signedOut).toHaveBeenCalledWith("claude", false);
  });

  it("takes its session up on the next turn, but not one that missed a turn or belongs to another program", async () => {
    const id = "645a44bc-60d0-4654-ab01-d39849a8245b";
    await app("choose", "claude");
    await begin();
    await heard("done");
    for (const [over, resumed] of [[{ turnIndex: 2 }, true], [{ turnIndex: 4 }, false], [{ turnIndex: 5, conversationId: "c2" }, false]] as const) {
      events = [];
      await begin(over);
      await heard("done");
      expect(startedWith().includes("--resume")).toBe(resumed);
      if (resumed) expect(startedWith()).toContain(id);
    }
    await app("choose", "other");
    script = "says";
    events = [];
    await begin({ turnIndex: 5 });
    await heard("done");
    expect(readFileSync(join(base, "log"), "utf8")).not.toContain("session/resume");
  });

  it("hands its program the page's answers to what it calls and asks", async () => {
    let address = "";
    const open = tools.open;
    tools.open = async (...args) => (address = await open(...args));
    await app("choose", "other");
    script = "asks";
    expect(await begin()).toEqual({ hears: false });
    const ask = await heard("ask");
    expect(ask).toMatchObject({ options: ["once", "always", "deny"] });
    /**
     * Call the lent tool as the program does.
     * @param signal - Gives the call up.
     * @returns Its answer.
     */
    const call = (signal?: AbortSignal): Promise<Response> =>
      fetch(address, { method: "POST", ...(signal ? { signal } : {}), body: JSON.stringify({ id: 1, method: "tools/call", params: { name: "echo", arguments: { a: 1 } } }) });
    const answer = call();
    const { id } = await heard("call");
    expect(events.findLast((one) => one.kind === "call")).toMatchObject({ name: "echo", input: { a: 1 } });
    await host("tool-result", "r1", id, { text: "ok", png: "aGk=" });
    expect(await (await answer).json()).toMatchObject({ result: { content: [{ text: "ok" }, { type: "image", data: "aGk=" }] } });
    const leave = new AbortController();
    const left = call(leave.signal).catch(() => null);
    await vi.waitFor(() => expect(events.filter((one) => one.kind === "call")).toHaveLength(2));
    leave.abort();
    await left;
    expect(await heard("call_gone")).toMatchObject({ id: (await heard("call")).id });
    await host("answer", "r1", ask.id, "once");
    await vi.waitFor(() => expect(events.filter((one) => one.kind === "ask")).toHaveLength(2));
    await host("answer", "r1", (await heard("ask")).id, "deny");
    await heard("done");
    expect((await fetch(address, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("that is stopped says nothing more, and a page that loads again ends what an earlier one left", async () => {
    await app("choose", "other");
    script = "asks";
    await begin();
    await heard("ask");
    await host("stop", "r1");
    await begin({ runId: "r2" });
    await vi.waitFor(() => expect(events.filter((one) => one.kind === "ask" && one.runId === "r2")).toHaveLength(1));
    await host("ready");
    expect(keepAwake).toHaveBeenLastCalledWith(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.filter((one) => one.kind === "failed")).toEqual([]);
  });

  it("that cannot be started is over, and the computer may sleep", async () => {
    await app("choose", "claude");
    launch = { command: process.execPath, args: ["a\0b"] };
    expect(await begin()).toEqual({ hears: false });
    expect(await heard("failed")).toMatchObject({ reason: "local_program_failed", program: "Claude Code" });
    expect(keepAwake).toHaveBeenLastCalledWith(false);
  });

  it("fails with a reason when the folder is gone, nobody is signed in, or the program is not there", async () => {
    await begin();
    // Our own reason, in the user's language: nothing a program said goes with it.
    expect(await heard("failed")).toEqual({ runId: "r1", kind: "failed", reason: "local_no_program" });
    await app("choose", "other");
    script = "signed-out";
    events = [];
    await begin();
    expect(await heard("failed")).toMatchObject({ reason: "local_signed_out", program: "Other" });
    expect(signedOut).toHaveBeenCalledWith("other", true);
    rmSync(join(home, "Partner", "Film"), { recursive: true, maxRetries: 20 });
    events = [];
    await begin();
    expect(await heard("failed")).toMatchObject({ reason: "local_folder_missing" });
    expect(existsSync(join(home, "Partner", "Film"))).toBe(false);
  });
});
