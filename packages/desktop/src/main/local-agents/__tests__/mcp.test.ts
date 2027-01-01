// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tools a run's program reaches on this computer (inner#2487, design 4.9):
 * a server on 127.0.0.1 only, with an address of its own for each run.
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createToolServer, TOOLS_BRIDGE, type ToolCall } from "@desktop/main/local-agents/mcp.js";

const TOOLS = [{ name: "echo", description: "Says it back", inputSchema: { type: "object" } }];
const servers: Array<ReturnType<typeof createToolServer>> = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

/**
 * A tool server with one run on it.
 * @param call - What a tool call does.
 * @returns The server and the run's address.
 */
async function serverWith(call: ToolCall) {
  const server = createToolServer("partner");
  servers.push(server);
  return { server, address: await server.open("run", TOOLS, call) };
}

/**
 * Post a JSON-RPC message.
 * @param address - Where.
 * @param message - What.
 * @returns The answer.
 */
const post = (address: string, message: object) => fetch(address, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }) });

describe("the tool server", () => {
  it("lists a run's tools and answers its calls", async () => {
    const { address } = await serverWith(async (name, input) => ({ text: `${name} ${JSON.stringify(input)}` }));
    expect(new URL(address).hostname).toBe("127.0.0.1");
    const hello = (await (await post(address, { method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as { result: unknown };
    expect(hello.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "partner" } });
    expect(await (await post(address, { method: "tools/list" })).json()).toMatchObject({ result: { tools: TOOLS } });
    expect(await (await post(address, { method: "tools/call", params: { name: "echo", arguments: { a: 1 } } })).json()).toMatchObject({ result: { content: [{ type: "text", text: 'echo {"a":1}' }] } });
  });

  it("hands the program a picture beside the words", async () => {
    const { address } = await serverWith(async () => ({ text: "the scene", png: "aGk=" }));
    expect(await (await post(address, { method: "tools/call", params: { name: "echo" } })).json()).toMatchObject({
      result: { content: [{ type: "text", text: "the scene" }, { type: "image", data: "aGk=", mimeType: "image/png" }] },
    });
  });

  it("tells the program of a call that failed as a result it can read", async () => {
    const { address } = await serverWith(async () => {
      throw new Error("the node is locked");
    });
    expect(await (await post(address, { method: "tools/call", params: { name: "echo" } })).json()).toMatchObject({ result: { isError: true, content: [{ text: "the node is locked" }] } });
  });

  it("answers nobody without the run's own address, nor once the run is over", async () => {
    const call = vi.fn(async () => ({ text: "" }));
    const { server, address } = await serverWith(call);
    expect((await post(address.replace(/[^/]+$/, "guess"), { method: "tools/list" })).status).toBe(404);
    expect((await fetch(address)).status).toBe(405);
    server.forget("run");
    expect((await post(address, { method: "tools/call", params: { name: "echo" } })).status).toBe(404);
    expect(call).not.toHaveBeenCalled();
  });

  it("refuses a tool the run was not lent, and a message it cannot read", async () => {
    const { address } = await serverWith(async () => ({ text: "" }));
    expect(await (await post(address, { method: "tools/call", params: { name: "other" } })).json()).toMatchObject({ error: { code: -32601 } });
    expect((await fetch(address, { method: "POST", body: "{" })).status).toBe(400);
  });
});

describe("the bridge for programs that start an MCP server themselves", () => {
  it("passes calls on over stdio, and tells a tool when the program gives up on it", async () => {
    let abandoned = (): void => undefined;
    const gaveUp = new Promise<void>((done) => (abandoned = done));
    const { address } = await serverWith((_name, input, signal) =>
      (input as { wait?: boolean }).wait
        ? new Promise((done) => signal.addEventListener("abort", () => (abandoned(), done({ text: "" }))))
        : Promise.resolve({ text: JSON.stringify(input) }),
    );
    const bridge = spawn(process.execPath, ["-e", TOOLS_BRIDGE], { env: { TOOLS_ADDRESS: address }, stdio: ["pipe", "pipe", "inherit"] });
    const say = (message: object): void => void bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const answers = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]();
    try {
      say({ id: 1, method: "tools/call", params: { name: "echo", arguments: { wait: true } } });
      say({ id: 2, method: "tools/call", params: { name: "echo", arguments: { a: 1 } } });
      expect(JSON.parse((await answers.next()).value as string)).toMatchObject({ id: 2, result: { content: [{ text: '{"a":1}' }] } });
      say({ method: "notifications/cancelled", params: { requestId: 1 } });
      await gaveUp;
    } finally {
      bridge.kill();
    }
  });
});
