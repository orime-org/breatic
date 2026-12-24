// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { AccountConsumer, AccountConsumerInput } from "@breatic/core";
import { admitAccountSocket, type AccountSocketPeer } from "../account-socket.js";

const sockets: PassThrough[] = [];
afterEach(() => { for (const socket of sockets.splice(0)) socket.destroy(); });

/** Own a physical transport and a controllable consumer without faking Node close events. */
function fixture(): {
  socket: PassThrough; peer: AccountSocketPeer; output: string[];
  register: Mock<(input: AccountConsumerInput) => Promise<AccountConsumer>>; release: Mock<() => Promise<void>>;
  input: () => AccountConsumerInput; expire: () => void;
} {
  const socket = new PassThrough(); sockets.push(socket);
  let active = true;
  let registered!: AccountConsumerInput;
  const release = vi.fn(async () => {});
  const output: string[] = [];
  const peer: AccountSocketPeer = {
    close: vi.fn(() => { socket.destroy(); }),
    send: vi.fn(),
    websocket: { send: vi.fn((data: unknown) => { output.push(String(data)); }) },
  };
  const register = vi.fn(async (value: AccountConsumerInput) => {
    registered = value;
    return { isActive: () => active, release };
  });
  return { socket, peer, output, register, release, input: () => registered, expire: () => { active = false; } };
}
const identity = { userId: "00000000-0000-4000-8000-000000002264", accessVersion: 0 };

describe("physical account socket guard", () => {
  it("registers the fixed identity before upgrade and keeps native send synchronous", async () => {
    const f = fixture();
    const guard = await admitAccountSocket({ ...f, identity, onError: vi.fn() });
    expect(f.input()).toMatchObject({ ...identity, kind: "collab" });
    expect(guard.guard(f.peer)).toBe(true);
    f.peer.websocket.send("one");
    expect(f.output).toEqual(["one"]);
    f.peer.websocket.send("two");
    expect(f.output).toEqual(["one", "two"]);
  });

  it("blocks silent native broadcasts and new input synchronously after lease expiry", async () => {
    const f = fixture();
    const guard = await admitAccountSocket({ ...f, identity, onError: vi.fn() });
    expect(guard.guard(f.peer)).toBe(true);
    f.expire();
    f.peer.websocket.send("private-broadcast");
    expect(f.output).toEqual([]);
    expect(guard.guard(f.peer)).toBe(false);
    // The account runtime stops the consumer with its cause; that stop alone closes the socket.
    expect(f.peer.close).not.toHaveBeenCalled();
  });

  it.each([
    ["access_ended", 4401, "Session ended"],
    ["interrupted", 1012, "Service restart"],
  ] as const)("closes a socket stopped for %s with %i", async (cause, code, reason) => {
    const f = fixture();
    const guard = await admitAccountSocket({ ...f, identity, onError: vi.fn() });
    guard.guard(f.peer);
    await f.input().stop(cause);
    expect(vi.mocked(f.peer.close).mock.calls).toEqual([[code, reason]]);
  });

  it("acknowledges stop only after the physical close and releases its exact lease", async () => {
    const f = fixture();
    const guard = await admitAccountSocket({ ...f, identity, onError: vi.fn() });
    guard.guard(f.peer);
    await f.input().stop("access_ended");
    expect(f.socket.closed).toBe(true);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it("releases a lease that finishes registering after the physical peer has gone", async () => {
    const f = fixture();
    let unblock!: () => void;
    const wait = new Promise<void>((resolve) => { unblock = resolve; });
    const register = async (input: AccountConsumerInput) => { await wait; return f.register(input); };
    const operation = admitAccountSocket({ ...f, register, identity, onError: vi.fn() });
    f.socket.destroy();
    await new Promise<void>((resolve) => { f.socket.once("close", resolve); });
    unblock(); await operation;
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});
