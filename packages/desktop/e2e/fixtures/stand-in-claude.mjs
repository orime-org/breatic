#!/usr/bin/env node
// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stands in for Claude Code in the local Agent's case (inner#2487): signed in,
 * and in each turn it makes a Space with the tool it is lent, writes a file in
 * the folder it runs in and says what it was told. Told to wait, it never
 * finishes.
 */

import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log('{"loggedIn": true}');
  process.exit();
}

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const [server] = Object.values(JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers);

/** Call one of the lent tools, as the Model Context Protocol asks. */
async function call(name, input) {
  const answer = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }),
  });
  const { result, error } = await answer.json();
  if (error || result.isError) throw new Error(JSON.stringify(error ?? result.content));
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const { uuid, message } = JSON.parse(line);
  say({ type: "system", subtype: "init", session_id: "stand-in" });
  say({ type: "user", isReplay: true, uuid, message });
  if (JSON.stringify(message).includes("Wait")) return;
  try {
    await call("create_space", { type: "canvas", name: "Night scenes" });
    writeFileSync("notes.txt", "ok");
    say({ type: "stream_event", event: { type: "message_start", message: { id: uuid } } });
    say({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: args.includes("--resume") ? "Carried on." : "The Space is there." } } });
    say({ type: "result", is_error: false, result: "" });
  } catch (error) {
    say({ type: "result", is_error: true, result: String(error) });
  }
});
