// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tools a run lends its program, over MCP from a server on this computer
 * only (inner#2487, design 4.9). Each run reaches it at
 * `/mcp/<run id>/<secret>`, so a call is known to come from that run.
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { LocalLentTool, LocalToolResult } from "@breatic/shared";

/** Answers a tool call; the signal says that the program no longer waits for it. */
export type ToolCall = (name: string, input: unknown, signal: AbortSignal) => Promise<LocalToolResult>;

/** The tools of the runs going on. */
export interface ToolServer {
  /** Lend a run its tools; answers with the address its program reaches them at. */
  open(runId: string, tools: LocalLentTool[], call: ToolCall): Promise<string>;
  /** A run is over: its address answers no more. */
  forget(runId: string): void;
  close(): void;
}

/**
 * Read a request's body.
 * @param req - The request.
 * @returns The body.
 */
async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** A JSON-RPC message of the Model Context Protocol. */
interface McpMessage {
  id?: number | string;
  method: string;
  params?: { name?: string; arguments?: unknown; protocolVersion?: string };
}

/**
 * The tool server; it starts listening with the first run.
 * @param name - What it calls itself, the build's.
 * @returns The server.
 */
export function createToolServer(name: string): ToolServer {
  const runs = new Map<string, { secret: string; tools: LocalLentTool[]; call: ToolCall }>();
  let server: Server | undefined;
  let listening: Promise<number> | undefined;

  /**
   * Answer a request.
   * @param req - The request.
   * @param res - Its answer.
   * @returns Once it is answered.
   */
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const [, mcp, runId, secret] = (req.url ?? "").split("/");
    const run = mcp === "mcp" && runId ? runs.get(runId) : undefined;
    if (!run || run.secret !== secret) return void res.writeHead(404).end();
    if (req.method !== "POST") return void res.writeHead(405).end();
    let message: McpMessage;
    try {
      message = JSON.parse(await bodyOf(req)) as McpMessage;
    } catch {
      return void res.writeHead(400).end();
    }
    if (message.id === undefined) return void res.writeHead(202).end();
    /**
     * Send the answer.
     * @param answer - A result or an error.
     * @returns Nothing.
     */
    const reply = (answer: { result: unknown } | { error: { code: number; message: string } }): void =>
      void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...answer }));
    if (message.method === "initialize") {
      return reply({ result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version: "1" } } });
    }
    if (message.method === "ping") return reply({ result: {} });
    if (message.method === "tools/list") return reply({ result: { tools: run.tools } });
    const tool = message.method === "tools/call" ? run.tools.find((one) => one.name === message.params?.name) : undefined;
    if (!tool) return reply({ error: { code: -32601, message: `unknown ${message.method} ${message.params?.name ?? ""}`.trim() } });
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const { text, error, png } = await run
      .call(tool.name, message.params?.arguments ?? {}, gone.signal)
      .catch((reason: unknown): LocalToolResult => ({ text: reason instanceof Error ? reason.message : String(reason), error: true }));
    reply({ result: { ...(error ? { isError: true } : {}), content: [{ type: "text", text }, ...(png === undefined ? [] : [{ type: "image", data: png, mimeType: "image/png" }])] } });
  };

  return {
    open: async (runId, tools, call) => {
      const secret = randomUUID();
      runs.set(runId, { secret, tools, call });
      listening ??= new Promise((resolve, reject) => {
        server = createServer((req, res) => void handle(req, res));
        // A call stays open while a video is watched or a Space loads.
        server.requestTimeout = 0;
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port));
      });
      return `http://127.0.0.1:${await listening}/mcp/${runId}/${secret}`;
    },
    forget: (runId) => void runs.delete(runId),
    close: () => {
      server?.close();
      server?.closeAllConnections();
    },
  };
}

/**
 * The same tools for a program of the Agent Client Protocol, every one of
 * which can start an MCP server and speak to it over stdio: a script for Node
 * that passes the messages on to the address in `TOOLS_ADDRESS`. While a tool
 * works it reports progress, which keeps the program from giving the call up.
 */
export const TOOLS_BRIDGE = `
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const calls = new Map()
require('node:readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method === 'notifications/cancelled') return calls.get(m.params?.requestId)?.destroy()
  const token = m.params?._meta?.progressToken
  let progress = 0
  const beat = token === undefined ? undefined : setInterval(() => say({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++progress } }), 10000)
  try {
    const { status, text } = await new Promise((done, failed) => {
      const req = require('node:http').request(process.env.TOOLS_ADDRESS, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        let text = ''
        res.setEncoding('utf8').on('data', (c) => (text += c)).on('end', () => done({ status: res.statusCode, text }))
      })
      if (m.id !== undefined) calls.set(m.id, req)
      req.on('error', failed).end(line)
    })
    if (m.id !== undefined) say(status === 200 ? JSON.parse(text) : { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'the tools answered ' + status } })
  } catch (error) {
    if (m.id !== undefined) say({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: String(error) } })
  } finally {
    calls.delete(m.id)
    clearInterval(beat)
  }
}).on('close', () => process.exit())`;
