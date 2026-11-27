// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Agent long-media understanding waits on the server process inbox instead of
 * a one-second loop (inner#2072 design 4.2 "server 收件箱", 4.5, 5.7 F6;
 * acceptance 13, 14).
 *
 * The turn's tool context carries `completionWaits` (the process inbox). The
 * tool registers one wait for the call before it first advances the
 * segmentation, hands its waiter `{inbox, key}` to every advance so the
 * long-media job carries it, and between rounds waits for the next message
 * (or the final-check time) rather than sleeping. Whatever happens, the wait
 * is closed when the call ends.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as understandModule from "@domain/understand/index.js";

vi.mock("@domain/understand/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof understandModule>();
  return {
    ...actual,
    understandMediaAt: vi.fn(),
    understandMediaInBatches: vi.fn(),
    openLongMediaBatchOperation: vi.fn(async () => ({
      operationId: "operation-1",
      checkpoint: { load: async () => null, save: async () => undefined },
      signal: new AbortController().signal,
      complete: async () => undefined,
      release: async () => undefined,
    })),
    advanceLongMediaSegmentation: vi.fn(),
    cancelLongMediaSegmentation: vi.fn(),
  };
});

vi.mock("@domain/provider/instance.js", () => ({
  initProvider: () => undefined,
  provider: () => ({
    llm: {
      availability: () => ({ upstreams: [{ upstream: "openrouter", weight: 0, configured: true, envVar: "OPENROUTER_API_KEY" }] }),
    },
  }),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  return { ...actual, env: new Proxy({}, { get: () => undefined }) };
});

const { getAgentConfig } = await import("@breatic/core");
const { TOOL_MAP } = await import("@domain/agent/tools/index.js");
const { understandMediaInBatches, advanceLongMediaSegmentation } = await import("@domain/understand/index.js");
const { toolOptions, usageSpy } = await import("@domain/agent/__tests__/helpers/usage-spy.js");

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

const READY = {
  kind: "ready" as const,
  segments: [{ url: "https://assets.example/audio/part.mp3", ledgerType: "audio/mpeg", sizeBytes: 900, startUs: "0", endUs: "60000000" }],
};

/** A fake wait on the process inbox. */
interface FakeWait {
  waiter: { inbox: string; key: string };
  next: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

/**
 * Fake process waits whose waits answer `next` with `answer`.
 * @param answer - What each `next` resolves with.
 * @returns The waits and the ones made.
 */
function fakeWaits(answer: () => Promise<unknown>): { register: ReturnType<typeof vi.fn>; made: FakeWait[] } {
  const made: FakeWait[] = [];
  const register = vi.fn((key: string) => {
    const wait: FakeWait = { waiter: { inbox: INBOX, key }, next: vi.fn(answer), close: vi.fn() };
    made.push(wait);
    return wait;
  });
  return { register, made };
}

/**
 * Run the tool on one oversized audio source with the given process waits.
 * @param completionWaits - The process inbox, as the turn context carries it.
 * @returns What the tool answered.
 */
async function runLong(completionWaits: ReturnType<typeof fakeWaits>): Promise<unknown> {
  const config = getAgentConfig();
  const execute = TOOL_MAP.understand_media?.().execute;
  if (!execute) throw new Error("understand_media has no execute");
  return execute(
    { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
    toolOptions({ context: {
      usage: usageSpy().recorder,
      studioId: "studio-1",
      projectId: "project-1",
      actorUserId: "user-1",
      resolveCanonicalMediaSource: async () => ({
        key: "audio/source.wav",
        sha256: "a".repeat(64),
        sizeBytes: config.understand_media_max_bytes + 1,
        mimeType: "audio/wav",
      }),
      completionWaits,
    } }) as never,
  );
}

beforeEach(() => {
  vi.mocked(advanceLongMediaSegmentation).mockReset();
  vi.mocked(understandMediaInBatches).mockReset().mockResolvedValue({
    text: "A greeting.",
    finishReason: "stop",
    kind: "audio",
    kinds: ["audio"],
  });
});

describe("Agent long media waits on the process inbox", () => {
  it("registers one wait before the first advance and hands its waiter to every advance", async () => {
    const waits = fakeWaits(async () => ({ kind: "long_media", status: "progress" }));
    vi.mocked(advanceLongMediaSegmentation)
      .mockImplementationOnce(async () => {
        expect(waits.register).toHaveBeenCalledTimes(1);
        return { kind: "pending" };
      })
      .mockResolvedValueOnce({ kind: "pending" })
      .mockResolvedValueOnce(READY);

    await expect(runLong(waits)).resolves.toBe("A greeting.");

    expect(waits.register).toHaveBeenCalledTimes(1);
    expect(advanceLongMediaSegmentation).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(advanceLongMediaSegmentation).mock.calls) {
      expect(call[0]).toMatchObject({ waiter: waits.made[0]?.waiter });
    }
  });

  it("runs the next round when a message arrives instead of sleeping a second", async () => {
    const waits = fakeWaits(async () => ({ kind: "long_media", status: "progress" }));
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValueOnce({ kind: "pending" }).mockResolvedValueOnce(READY);
    const started = Date.now();

    await runLong(waits);

    expect(waits.made[0]?.next).toHaveBeenCalledTimes(1);
    expect(advanceLongMediaSegmentation).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("still runs a round when the wait reaches its final-check time with no message", async () => {
    const waits = fakeWaits(async () => null);
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValueOnce({ kind: "pending" }).mockResolvedValueOnce(READY);

    await expect(runLong(waits)).resolves.toBe("A greeting.");

    expect(waits.made[0]?.next).toHaveBeenCalledTimes(1);
    const until = waits.made[0]?.next.mock.calls[0]?.[0] as number;
    expect(until).toBeGreaterThan(Date.now() - 1_000);
    expect(advanceLongMediaSegmentation).toHaveBeenCalledTimes(2);
  });

  it("closes the wait when the call ends, whether it succeeds or fails", async () => {
    const ok = fakeWaits(async () => ({ kind: "long_media", status: "progress" }));
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValueOnce({ kind: "pending" }).mockResolvedValueOnce(READY);
    await runLong(ok);
    expect(ok.made[0]?.close).toHaveBeenCalledTimes(1);

    const failing = fakeWaits(async () => ({ kind: "long_media", status: "failed", reason: "probe_failed" }));
    vi.mocked(advanceLongMediaSegmentation).mockReset().mockRejectedValue(new Error("probe failed"));
    await expect(runLong(failing)).rejects.toHaveProperty("toolFailure");
    expect(failing.made[0]?.close).toHaveBeenCalledTimes(1);
  });
});
