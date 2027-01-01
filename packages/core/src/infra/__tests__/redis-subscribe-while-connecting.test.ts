// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A channel asked for while a connection is still opening (inner#1040), against a small Redis that answers in order.
 *
 * ioredis asks a new connection with INFO whether it is ready, and a connection that has already subscribed refuses
 * INFO. `patches/ioredis@5.11.1.patch` lets only the handshake through until the connection is ready, as ioredis 6
 * does; every other command waits and goes out in the order it was asked for.
 */

import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRedisClient } from "@core/infra/redis.js";

const READY = "loading:0\r\n";
const LOADING = "loading:1\r\nloading_eta_seconds:0.05\r\n";

let server: Server;
let client: Redis;
/** What the connection now open is subscribed to, as the server holds it. */
let held: Set<string>;
let sockets: Socket[];

/**
 * Start the Redis and a client on it.
 * @param infos - What INFO answers, one after the other; the last one from then on.
 * @returns The commands each connection sent, by connection.
 */
async function open(infos: string[]): Promise<string[][]> {
  const connections: string[][] = [];
  sockets = [];
  server = createServer((socket: Socket) => {
    const seen: string[] = [];
    connections.push(seen);
    sockets.push(socket);
    const channels = new Set<string>();
    held = channels;
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      // Every argument of these commands is short ASCII, so one chunk holds whole commands.
      for (const command of chunk.toString().split(/(?=\*\d+\r\n\$)/)) {
        const [name = "", ...args] = command.split("\r\n").slice(2).filter((_, i) => i % 2 === 0);
        seen.push(name.toLowerCase());
        if (name.toLowerCase() === "info") {
          const info = infos.length > 1 ? infos.shift()! : infos[0]!;
          socket.write(`$${info.length}\r\n${info}\r\n`);
        } else if (name.toLowerCase() === "subscribe" || name.toLowerCase() === "unsubscribe") {
          for (const channel of args.filter((arg) => arg !== "")) {
            if (name.toLowerCase() === "subscribe") channels.add(channel);
            else channels.delete(channel);
            socket.write(`*3\r\n$${name.length}\r\n${name.toLowerCase()}\r\n$${channel.length}\r\n${channel}\r\n:${channels.size}\r\n`);
          }
        } else socket.write("+OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  client = createRedisClient(`redis://127.0.0.1:${(server.address() as AddressInfo).port}/0`, { name: "subscribe-while-connecting" });
  return connections;
}

afterEach(async () => {
  client.disconnect();
  await new Promise((resolve) => server.close(resolve));
});

describe("a channel asked for while the connection opens", () => {
  it.each([
    ["a Redis that is ready", [READY]],
    ["a Redis still loading its data", [LOADING, READY]],
  ])("is subscribed once the connection is ready, on that same connection: %s", async (_, infos) => {
    const checks = infos.length;
    const connections = await open([...infos]);
    const asked = new Promise((resolve, reject) => {
      client.once("connect", () => void client.subscribe("documents").then(resolve, reject));
    });
    await client.connect();
    await expect(asked).resolves.toBe(1);
    expect(connections).toHaveLength(1);
    expect(connections[0]!.filter((name) => name === "info" || name === "subscribe")).toEqual([...Array<string>(checks).fill("info"), "subscribe"]);
  });

  it("is left again when it is closed before the connection is ready", async () => {
    await open([LOADING, READY]);
    const done = new Promise((resolve, reject) => {
      client.once("connect", () => void Promise.all([client.subscribe("documents"), client.unsubscribe("documents")]).then(resolve, reject));
    });
    await client.connect();
    await done;
    expect([...held]).toEqual([]);
  });

  it("is left again when it is closed while the connection comes back", async () => {
    await open([READY, LOADING, READY]);
    await client.connect();
    await client.subscribe("documents", "activity");
    const done = new Promise((resolve, reject) => {
      client.once("connect", () => void client.unsubscribe("documents").then(resolve, reject));
    });
    sockets[0]!.destroy();
    await done;
    await vi.waitFor(() => expect([...held]).toEqual(["activity"]));
  });
});
