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
  it("closes even when freeze stop completes before registration returns its handle", async () => {
    const cancel = vi.fn();
    const source = new ReadableStream<string>({ cancel });
    mocks.register.mockImplementationOnce(async (input: AccountConsumerInput) => {
      mocks.active = false; await input.stop();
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
