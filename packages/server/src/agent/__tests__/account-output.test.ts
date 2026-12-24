// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import type { AccountConsumerInput } from "@breatic/core";
const mocks = vi.hoisted(() => ({ register: vi.fn(), active: true, release: vi.fn(), error: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({ ...(await original<typeof Core>()), registerAccountConsumer: mocks.register, logger: { error: mocks.error } }));
import { guardAgentOutput } from "../account-run-access.js";
const identity = { userId: "00000000-0000-4000-8000-000000002264", accessVersion: 0 };
beforeEach(() => {
  vi.clearAllMocks(); mocks.active = true; mocks.release.mockResolvedValue(undefined);
  mocks.register.mockImplementation(async () => ({ isActive: () => mocks.active, release: mocks.release }));
});

describe("Agent SSE output ownership", () => {
  it("ordinary cancellation releases its reader exactly once before a later freeze stop", async () => {
    let input!: AccountConsumerInput; const cancel = vi.fn();
    mocks.register.mockImplementationOnce(async (registered: AccountConsumerInput) => { input = registered; return { isActive: () => true, release: mocks.release }; });
    const reader = (await guardAgentOutput(new ReadableStream<string>({ cancel }), identity)).getReader();
    await reader.cancel();
    await input.stop("access_ended");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("ends the output if the admitted lease has expired before construction finishes", async () => {
    mocks.active = false; const cancel = vi.fn();
    const reader = (await guardAgentOutput(new ReadableStream<string>({ cancel }), identity)).getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("drops a private value when the lease ends while its source read is pending", async () => {
    let source!: ReadableStreamDefaultController<string>; const cancel = vi.fn();
    const reader = (await guardAgentOutput(new ReadableStream<string>({ start(controller) { source = controller; }, cancel }), identity)).getReader();
    const read = reader.read();
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    mocks.active = false; source.enqueue("must stay private");
    expect(await read).toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("reports a source failure and releases the exact original output lease", async () => {
    const failure = new Error("source failed");
    const reader = (await guardAgentOutput(new ReadableStream<string>({ start(controller) { controller.error(failure); } }), identity)).getReader();
    await expect(reader.read()).rejects.toBe(failure);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(mocks.error).toHaveBeenCalledWith({ err: failure, userId: identity.userId }, "agent_output_consumer_failed");
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("keeps the original admission refusal when cancelling its replay source also fails", async () => {
    const refusal = new Error("original admission refusal"); const failure = new Error("source cancellation failed");
    mocks.register.mockRejectedValueOnce(refusal);
    await expect(guardAgentOutput(new ReadableStream({ cancel() { throw failure; } }), identity)).rejects.toBe(refusal);
    expect(mocks.error).toHaveBeenCalledWith({ err: failure, userId: identity.userId }, "agent_output_consumer_failed");
  });

  it("closes even when freeze stop completes before registration returns its handle", async () => {
    const cancel = vi.fn();
    const source = new ReadableStream<string>({ cancel });
    mocks.register.mockImplementationOnce(async (input: AccountConsumerInput) => {
      mocks.active = false; await input.stop("access_ended");
      return { isActive: () => false, release: mocks.release };
    });
    const guarded = await guardAgentOutput(source, identity);
    let result: ReadableStreamReadResult<string> | undefined;
    void guarded.getReader().read().then((value) => { result = value; });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(result).toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("passes ordinary data and releases the reader after EOF", async () => {
    const source = new ReadableStream<string>({ start(controller) { controller.enqueue("accepted"); controller.close(); } });
    const reader = (await guardAgentOutput(source, identity)).getReader();
    expect(await reader.read()).toEqual({ done: false, value: "accepted" });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("cancels only the original reader if registration is refused", async () => {
    const refused = new Error("admission refused"); const cancel = vi.fn();
    mocks.register.mockRejectedValueOnce(refused);
    await expect(guardAgentOutput(new ReadableStream({ cancel }), identity)).rejects.toBe(refused);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("reports release dependency failure instead of hiding it behind a closed stream", async () => {
    const failure = new Error("registry unavailable"); mocks.release.mockRejectedValue(failure);
    const reader = (await guardAgentOutput(new ReadableStream({ start(controller) { controller.close(); } }), identity)).getReader();
    await reader.read();
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(mocks.error).toHaveBeenCalledWith({ err: failure, userId: identity.userId }, "agent_output_consumer_failed");
  });
});
