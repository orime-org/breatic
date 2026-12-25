// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Starting, reading and stopping the programs of local Agents (inner#2487). */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { env, GROUP, lines, rpc, RpcError, stopper } from "@desktop/main/local-agents/process.js";

/**
 * A Node program that runs a script.
 * @param script - The script.
 * @returns The program.
 */
const node = (script: string) => spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"], ...GROUP });

describe.skipIf(process.platform === "win32")("stopping a program", () => {
  it("stops the programs it started, so that its output closes", async () => {
    const child = spawn("/bin/sh", ["-c", "sleep 30; echo late"], { stdio: ["ignore", "pipe", "ignore"], ...GROUP });
    await once(child, "spawn");
    stopper(child)();
    await once(child, "close");
    expect(child.signalCode).toBe("SIGTERM");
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
  it("finds the places their installers put them", () => {
    expect(env()["PATH"]).toContain(process.platform === "win32" ? ".local\\bin" : ".local/bin");
  });
});
