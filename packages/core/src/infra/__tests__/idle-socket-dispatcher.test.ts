// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The process-wide dispatcher really carries every fetch (inner#1367).
 *
 * Real sockets: a local server answers, and the request goes through whatever
 * dispatcher is installed.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, it, expect, afterEach } from "vitest";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";

import { installDeadlineBoundDispatcher } from "@core/infra/idle-socket-dispatcher.js";

let running: Server | null = null;

afterEach(async () => {
  if (running !== null) {
    const server = running;
    running = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * Start a server that reads each body and answers at once.
 * @returns Its url.
 */
async function server(): Promise<string> {
  const srv = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end("ok"));
  });
  running = srv;
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
}

describe("installDeadlineBoundDispatcher", () => {
  it("becomes the dispatcher every fetch in the process goes through", async () => {
    const before = getGlobalDispatcher();
    try {
      const installed = installDeadlineBoundDispatcher();
      expect(getGlobalDispatcher()).toBe(installed);

      const url = await server();
      const res = await fetch(url, { method: "POST", body: "x" });
      expect(await res.text()).toBe("ok");
    } finally {
      setGlobalDispatcher(before);
    }
  });
});
