// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Starting, reading and stopping the programs of local Agents (inner#2487). */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ended, env, filesRunning, GROUP, installEnv, lines, rpc, RpcError, run, stopper } from "@desktop/main/local-agents/process.js";

/**
 * A Node program that runs a script.
 * @param script - The script.
 * @returns The program.
 */
const node = (script: string) => spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"], ...GROUP });

it.runIf(process.platform === "linux")("tells the files a program runs from, also of one a script starts", async () => {
  const child = spawn("/bin/sh", ["-c", `'${process.execPath}' -e 'console.log(1); setTimeout(() => {}, 5000)'; true`], { stdio: ["ignore", "pipe", "ignore"], ...GROUP });
  await once(child.stdout, "data");
  expect(filesRunning(child.pid!)).toEqual([expect.stringMatching(/sh$/) as string, realpathSync(process.execPath)]);
  stopper(child)();
  expect(filesRunning(2 ** 22 + 1)).toEqual([]);
});

describe.skipIf(process.platform === "win32")("stopping a program", () => {
  it("stops the programs it started, so that its output closes", async () => {
    const child = spawn("/bin/sh", ["-c", "sleep 30; echo late"], { stdio: ["ignore", "pipe", "ignore"], ...GROUP });
    await once(child, "spawn");
    stopper(child)();
    await once(child, "close");
    expect(child.signalCode).toBe("SIGTERM");
  }, 3000);

  it("stops what is left of it once it has ended itself", async () => {
    const child = spawn("/bin/sh", ["-c", "sleep 30 & exit 3"], { stdio: ["ignore", "pipe", "ignore"], ...GROUP });
    await once(child, "exit");
    stopper(child)();
    await once(child, "close");
  }, 3000);

  it("that is asked something does not wait for an answer, nor for one that ignores being asked to end", async () => {
    expect(await run("/bin/sh", ["-c", "read answer; echo went on"])).toEqual({ ok: true, out: "went on\n" });
    expect(await run("/bin/sh", ["-c", "trap '' TERM; sleep 20; sleep 20"], { timeout: 200 })).toMatchObject({ ok: false });
  }, 3000);

  it("that installs is stopped with what it started, and says why it failed", async () => {
    const stop = new AbortController();
    const going = ended(spawn("/bin/sh", ["-c", "sleep 30; echo late"], { stdio: ["ignore", "pipe", "pipe"], ...GROUP }), stop.signal);
    stop.abort();
    await expect(going).rejects.toThrow();
    await expect(ended(spawn("/bin/sh", ["-c", "echo no room >&2; exit 1"], { stdio: ["ignore", "pipe", "pipe"], ...GROUP }), new AbortController().signal)).rejects.toThrow("no room");
  }, 3000);

  it("is quiet about one that has ended before the app has heard of it", async () => {
    const child = spawn("/bin/sh", ["-c", "exit 0"], { stdio: "ignore", ...GROUP });
    // The program ends while this thread is held, so it is still waiting to be cleared away.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    expect(child.exitCode).toBeNull();
    expect(stopper(child)).not.toThrow();
    await once(child, "exit");
  });
});

describe("a program's output", () => {
  it("is read a JSON object a line, keeping characters cut between chunks and skipping its log lines", async () => {
    const child = node(`
      const line = Buffer.from(JSON.stringify({ text: "\\u732b" }) + "\\n");
      process.stdout.write("starting up\\n[1]\\n");
      process.stdout.write(line.subarray(0, 10));
      setTimeout(() => process.stdout.write(line.subarray(10)), 50);
    `);
    const seen: unknown[] = [];
    lines(child, (value) => seen.push(value));
    await once(child, "close");
    expect(seen).toEqual([{ text: "\u732b" }]);
  });
});

describe("JSON-RPC with a program", () => {
  const ECHO = `
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const m = JSON.parse(line);
      const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      if (m.method === "ask back") say({ id: "their-1", method: "may I", params: { what: 1 } });
      else if (m.method === "refuse") say({ id: m.id, error: { code: -32000, message: "no", data: { details: "sign in first" } } });
      else if (m.method === "leave") { process.stderr.write("out of memory"); process.exit(3); }
      else if (m.id === "their-1") say({ method: "heard", params: m });
      else if (m.id !== undefined) say({ id: m.id, result: { got: m.params } });
    });`;

  it("answers a request, passes notifications on and answers what the program asks", async () => {
    const child = node(ECHO);
    const heard = new Promise<Record<string, unknown>>((resolve) => {
      const io = rpc(child, {
        notification: (method, params) => method === "heard" && resolve(params),
        request: async (method, params) => ({ method, params }),
      });
      void io.request("say", { a: 1 }).then((result) => {
        expect(result).toEqual({ got: { a: 1 } });
        io.notify("ask back");
      });
    });
    expect(await heard).toMatchObject({ id: "their-1", result: { method: "may I", params: { what: 1 } } });
    stopper(child)();
  });

  it("fails a refused request with the program's code and words", async () => {
    const child = node(ECHO);
    const io = rpc(child, { notification: () => undefined });
    const error = await io.request("refuse", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcError);
    expect(error).toMatchObject({ code: -32000, message: "no: sign in first" });
    stopper(child)();
  });

  it("fails what still waits when the program ends, with its last words", async () => {
    const io = rpc(node(ECHO), { notification: () => undefined });
    await expect(io.request("leave", {})).rejects.toThrow("out of memory");
  });

  it("fails a request to a program that could not be started", async () => {
    const io = rpc(spawn("there-is-no-such-program", [], { stdio: ["pipe", "pipe", "pipe"] }), { notification: () => undefined });
    await expect(io.request("say", {})).rejects.toThrow("ENOENT");
  });
});

describe("the environment programs run in", () => {
  it.skipIf(process.platform === "win32")("leaves a folder of the PATH that is counted from where a command runs as it is", () => {
    vi.stubEnv("PATH", "./src:src:/usr/bin");
    try {
      expect(env()["PATH"]).toMatch(/^\.\/src:src:\/usr\/bin:/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("has the tools of Windows first for what installs: the tar of Git takes C: for another computer", () => {
    vi.stubEnv("SystemRoot", "/windows");
    try {
      expect(installEnv("win32")["PATH"]).toBe([join("/windows", "System32"), env()["PATH"]].join(delimiter));
      expect(installEnv("darwin")).toEqual(env());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("finds the places their installers put them", () => {
    expect(env()["PATH"]).toContain(process.platform === "win32" ? ".local\\bin" : ".local/bin");
  });

  it.skipIf(process.platform === "win32")("names the folder a link in the PATH leads to, since the link may lie where nothing can be read", () => {
    const at = realpathSync(mkdtempSync(join(tmpdir(), "path-")));
    mkdirSync(join(at, "node/bin"), { recursive: true });
    symlinkSync("node", join(at, "shell"));
    vi.stubEnv("PATH", `${join(at, "shell/bin")}:/there/is/none`);
    try {
      expect(env()["PATH"]).toMatch(new RegExp(`^${join(at, "node/bin")}:/there/is/none:`));
    } finally {
      vi.unstubAllEnvs();
      rmSync(at, { recursive: true });
    }
  });
});
