#!/usr/bin/env node
// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stands in for a program of the Agent Client Protocol in the local Agent's
 * case (inner#2487): in each turn it asks to read a file outside the folder
 * and says what the answer was.
 */

import { createInterface } from "node:readline";

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let prompt = null;

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, result } = JSON.parse(line);
  if (method === "initialize") say({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (method === "session/new") say({ id, result: { sessionId: "s" } });
  if (method === "session/prompt") {
    prompt = id;
    const options = ["allow_once", "allow_always", "reject_once"].map((kind) => ({ optionId: kind, name: kind, kind }));
    say({ id: "ask", method: "session/request_permission", params: { sessionId: "s", toolCall: { toolCallId: "t", kind: "read", title: "read", locations: [{ path: "/outside/notes.txt" }] }, options } });
  }
  if (id === "ask" && result) {
    const text = `The answer was ${result.outcome.optionId}.`;
    say({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    say({ id: prompt, result: { stopReason: "end_turn" } });
  }
});
