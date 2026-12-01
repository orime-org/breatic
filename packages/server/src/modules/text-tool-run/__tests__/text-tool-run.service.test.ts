// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from "vitest";
import { serializeCreditMicro } from "@breatic/shared";
import type { TextToolEvent } from "../../text-tool/text-tool.service.js";
import { createTextToolControl } from "../text-tool-control.js";
import { consumeAcceptedTextRun } from "../text-tool-run.service.js";
import type { TextRunFinalization } from "../text-tool-run.repo.js";

/** Yield the original producer's events without a model or a billing double. */
async function* produced(events: readonly TextToolEvent[]): AsyncGenerator<TextToolEvent> { yield* events; }

describe("accepted text computation outlives frozen output", () => {
  it.each([
    { event: { type: "done", tokens: 42, creditsUsed: serializeCreditMicro(0n) } as const, status: "completed" },
    { event: { type: "aborted", tokens: 5, creditsUsed: serializeCreditMicro(0n) } as const, status: "aborted" },
    { event: { type: "error", err: new Error("Upstream failed") } as const, status: "failed" },
  ])("saves $status before delivering its terminal frame", async ({ event, status }) => {
    const order: string[] = [];
    const finalize = vi.fn(async (input: TextRunFinalization): Promise<boolean> => { order.push("saved"); return input.id === "run-one"; });
    const control = createTextToolControl();
    await consumeAcceptedTextRun({ id: "run-one", control, events: produced([{ type: "text_delta", text: "Saved " }, { type: "text_delta", text: "answer" }, event]),
      deliver: async (part): Promise<void> => { order.push(part.type); }, finalize, onDeliveryError: vi.fn() });
    expect(finalize.mock.calls).toEqual([[{ id: "run-one", status, result: "Saved answer", tokens: event.type === "error" ? null : event.tokens, stopReason: null }]]);
    expect(order).toEqual(["text_delta", "text_delta", "saved", event.type]);
  });
  it("keeps producing and saves the full result after freeze closes output", async () => {
    const control = createTextToolControl();
    const finalize = vi.fn(async (): Promise<boolean> => true);
    const delivered: TextToolEvent[] = [];
    /** Freeze after the first accepted model chunk. */
    async function* events(): AsyncGenerator<TextToolEvent> {
      yield { type: "text_delta", text: "First " };
      control.stop("freeze");
      control.stop("client_left_or_stop");
      expect(control.producerSignal.aborted).toBe(false);
      yield { type: "text_delta", text: "last" };
      yield { type: "done", tokens: 12, creditsUsed: serializeCreditMicro(0n) };
    }
    await consumeAcceptedTextRun({ id: "run-one", control, events: events(), deliver: async (part): Promise<void> => { delivered.push(part); }, finalize, onDeliveryError: vi.fn() });
    expect(delivered).toEqual([{ type: "text_delta", text: "First " }]);
    expect(finalize.mock.calls).toEqual([[{ id: "run-one", status: "completed", result: "First last", tokens: 12, stopReason: "freeze" }]]);
  });
  it("keeps ordinary leave first as aborted even when freeze follows", async () => {
    const control = createTextToolControl();
    const finalize = vi.fn(async (): Promise<boolean> => true);
    control.stop("client_left_or_stop");
    control.stop("freeze");
    await consumeAcceptedTextRun({ id: "run-one", control, events: produced([{ type: "text_delta", text: "Partial" }, { type: "done", tokens: 2, creditsUsed: serializeCreditMicro(0n) }]), deliver: vi.fn(), finalize, onDeliveryError: vi.fn() });
    expect(finalize.mock.calls).toEqual([[{ id: "run-one", status: "aborted", result: "Partial", tokens: 2, stopReason: "client_left_or_stop" }]]);
  });
  it("persists partial output when the producer throws before a terminal event", async () => {
    const control = createTextToolControl();
    const error = new Error("Model read failed");
    const finalize = vi.fn(async (): Promise<boolean> => true);
    /** Fail at the original producer's read boundary. */
    async function* events(): AsyncGenerator<TextToolEvent> { yield { type: "text_delta", text: "Partial" }; throw error; }
    await expect(consumeAcceptedTextRun({ id: "run-one", control, events: events(), deliver: vi.fn(), finalize, onDeliveryError: vi.fn() })).rejects.toBe(error);
    expect(finalize.mock.calls).toEqual([[{ id: "run-one", status: "failed", result: "Partial", tokens: null, stopReason: null }]]);
  });
  it("does not retry persistence or claim a terminal frame before save succeeds", async () => {
    const error = new Error("Database unavailable");
    const finalize = vi.fn(async (): Promise<boolean> => { throw error; });
    const deliver = vi.fn();
    await expect(consumeAcceptedTextRun({ id: "run-one", control: createTextToolControl(), events: produced([{ type: "done", tokens: 1, creditsUsed: serializeCreditMicro(0n) }]), deliver, finalize, onDeliveryError: vi.fn() })).rejects.toBe(error);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(deliver).not.toHaveBeenCalled();
  });
});
