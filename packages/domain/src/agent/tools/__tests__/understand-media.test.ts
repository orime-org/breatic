// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What `understand_media` hands back to the model, in each of the ways one
 * call can end.
 *
 * The layer underneath reports and does not interpret: it returns whatever
 * `finish_reason` came back, and throws only when nothing usable did. Turning
 * those into sentences is this file's subject, and every sentence is aimed at
 * the model rather than at a user. Which of the coarse user lines each
 * ending picks is pinned here too, though the three of them carry the same
 * sentence today and the panel renders none of them.
 *
 * The three registrations are pinned because a tool reaches a turn by being in
 * all three: absent from the map it does not exist, absent from the baseline
 * no caller receives it, and absent from the requirements it is offered on a
 * deployment where it cannot work.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ZodType } from "zod";
import { FAILURE_LINES, toolFailureOf } from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import type * as understandModule from "@domain/understand/index.js";
import type { UsageRecorder } from "@domain/credit/usage-recorder.js";
import { idleWaits } from "@domain/agent/__tests__/helpers/idle-waits.js";
import type { CompletionWaits } from "@domain/agent/completion-waits.js";

const understandMediaAtMock = vi.fn();

vi.mock("@domain/understand/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof understandModule>();
  return {
    ...actual,
    understandMediaAt: (...args: unknown[]) => understandMediaAtMock(...args),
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

/** Whether the deployment has an understanding upstream with its key, per test. */
const keyed = vi.hoisted(() => ({ current: true }));

vi.mock("@domain/provider/instance.js", () => ({
  initProvider: () => undefined,
  provider: () => ({
    llm: {
      availability: () => ({ upstreams: [{ upstream: "openrouter", weight: 0, configured: keyed.current, envVar: "OPENROUTER_API_KEY" }] }),
    },
  }),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof coreModule>();
  return { ...actual, env: new Proxy({}, { get: () => undefined }) };
});

const { getAgentConfig } = await import("@breatic/core");
const { AccountKeyFailure, UnderstandInterrupted } = await import("@breatic/provider");
const { AUDIO_FORMAT_NAMES, IMAGE_FORMAT_NAMES, LongMediaBatchFailureError, LongMediaBatchIncompleteError, MediaUnavailable, UnderstandRefused, VIDEO_FORMAT_NAMES } =
  await import("@domain/understand/index.js");
const { TOOL_MAP, BASELINE_TOOLS, buildToolSet } = await import("@domain/agent/tools/index.js");
const { UNDERSTAND_PINS } = await import("@domain/understand/index.js");
const { SaveRefused } = await import("@domain/agent/tools/save-image.js");
const { understandMediaInBatches, advanceLongMediaSegmentation, cancelLongMediaSegmentation, openLongMediaBatchOperation } =
  await import("@domain/understand/index.js");
const { toolOptions, usageSpy } = await import("@domain/agent/__tests__/helpers/usage-spy.js");

/** What one turn's copy of the tool is called with. */
type Call = (input: { url: string; question: string }, signal?: AbortSignal) => Promise<unknown>;

/**
 * Build one turn's copy of the tool, the way `buildToolSet` builds it.
 *
 * A turn gets one copy and calls it as many times as the model asks, so a test
 * about what several calls do to each other has to hold on to the copy. Calling
 * this twice stands for two turns.
 * @returns A function that runs that copy.
 * @throws {Error} When the tool is not registered, or has no `execute`.
 */
function turnCopy(usage?: UsageRecorder): Call {
  const build = TOOL_MAP.understand_media;
  if (!build) throw new Error("understand_media is not registered");
  const execute = build().execute;
  if (!execute) throw new Error("understand_media has no execute");
  return (input, signal) =>
    execute({ items: [{ url: input.url }], question: input.question }, toolOptions(signal ? { abortSignal: signal } : {}, usage) as never);
}

/**
 * Run the tool the way a turn runs it, once.
 * @param input - What the model asked for.
 * @param signal - The turn's signal, when there is one.
 * @returns Whatever the tool answered with.
 * @throws {Error} whatever the tool threw.
 */
async function run(
  input: { url: string; question: string },
  signal?: AbortSignal,
): Promise<unknown> {
  return turnCopy()(input, signal);
}

/**
 * The reason a failed call put in front of the model.
 * @param call - The call to await.
 * @returns The model-facing reason and the user's line.
 */
async function failureOf(call: Promise<unknown>): Promise<{
  kind: string;
  forModel: string;
  userKey: string | undefined;
}> {
  try {
    await call;
  } catch (err) {
    const failure = toolFailureOf(err);
    if (!failure) throw new Error(`not a tool failure: ${String(err)}`);
    return {
      kind: failure.kind,
      forModel: failure.forModel,
      userKey: "userKey" in failure ? failure.userKey : undefined,
    };
  }
  throw new Error("the call did not fail");
}

beforeEach(() => {
  understandMediaAtMock.mockReset();
  vi.mocked(understandMediaInBatches).mockReset();
  vi.mocked(advanceLongMediaSegmentation).mockReset();
  vi.mocked(cancelLongMediaSegmentation).mockReset();
  keyed.current = true;
  understandMediaAtMock.mockResolvedValue({
    text: "A black Labrador retriever.",
    finishReason: "stop",
    kind: "image",
  });
});

describe("understand_media context", () => {
  it("accepts the turn's canonical storage capability", () => {
    const build = TOOL_MAP.understand_media;
    if (!build) throw new Error("understand_media is not registered");
    const definition = build();
    const contextSchema = definition.contextSchema as ZodType<unknown> | undefined;
    if (!contextSchema) throw new Error("understand_media has no context schema");
    const saveToStorage = vi.fn();
    const parsed = contextSchema.parse({ usage: usageSpy().recorder, saveToStorage });

    expect(parsed).toMatchObject({ saveToStorage });
  });
});

describe("understand_media — recording what the service billed", () => {
  const ASKED = { url: "https://example.com/dog.jpg", question: "What is this?" };
  const BILLED = { state: "known", usd: 0.003, source: "reported" } as const;

  /**
   * The model calls a recorder was handed.
   * @param recorder - The spy's recorder.
   * @returns Each call's first argument.
   */
  const modelCalls = (recorder: UsageRecorder): unknown[] =>
    vi.mocked(recorder.recordModelCall).mock.calls.map(([call]) => call);

  /**
   * A capability that reports a billed answer, the way the real one does, and then answers or fails.
   * @param cost - What it reports the answer cost.
   * @param then - What it does next.
   */
  function billedThen(cost: unknown, then: () => unknown): void {
    understandMediaAtMock.mockImplementation(
      async (request: { onBilled: (cost: unknown, upstream: string) => void }) => {
        request.onBilled(cost, "openrouter");
        return then();
      },
    );
  }

  it("records each billed answer at what it cost, under the upstream that billed it", async () => {
    billedThen(BILLED, () => ({ text: "A dog.", finishReason: "stop", kind: "image" }));
    const spy = usageSpy();
    await turnCopy(spy.recorder)(ASKED);
    expect(modelCalls(spy.recorder)).toEqual([
      { source: "tool:understand_media", model: UNDERSTAND_PINS.model, upstream: "openrouter", cost: BILLED, requests: 1 },
    ]);
  });

  it("keeps the record of a billed call that then failed", async () => {
    billedThen(BILLED, () => {
      throw new UnderstandRefused(200, "Gemini blocked the request: SAFETY", "content-filter");
    });
    const spy = usageSpy();
    await turnCopy(spy.recorder)(ASKED).catch(() => undefined);
    expect(modelCalls(spy.recorder)).toEqual([expect.objectContaining({ cost: BILLED })]);
  });

  it("says the payer's own key failed, which upstream and why, instead of a service that did not answer", async () => {
    const { AccountKeyFailure } = await import("@breatic/provider");
    understandMediaAtMock.mockRejectedValue(new AccountKeyFailure("gemini", "account_key_failed", { upstream: "openrouter", reason: "model_not_found" }));
    const { forModel, userKey } = await failureOf(turnCopy(usageSpy().recorder)(ASKED));
    expect(userKey).toBe(FAILURE_LINES.accountKey);
    expect(forModel).toContain("openrouter");
    expect(forModel.toLowerCase()).not.toContain("did not answer");
  });

  it("records nothing when the service never billed the call", async () => {
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("slow", { detail: "TimeoutError" }));
    const spy = usageSpy();
    await turnCopy(spy.recorder)(ASKED).catch(() => undefined);
    expect(modelCalls(spy.recorder)).toEqual([]);
  });
});

describe("understand_media — reaching a turn at all", () => {
  it("is in the registry", () => {
    expect(TOOL_MAP).toHaveProperty("understand_media");
  });

  it("is one of the tools a caller gets without asking", () => {
    expect(BASELINE_TOOLS).toContain("understand_media");
  });

  // One assertion rather than two, because "absent without a key" is true of
  // every name that was never registered: on its own it would pass against a
  // tool that does not exist. What the requirement entry buys is the
  // difference between the two sets, so the difference is what is pinned.
  it("is offered where an understanding upstream has its key and left out where none has", () => {
    keyed.current = true;
    expect(Object.keys(buildToolSet(["understand_media"]))).toContain("understand_media");

    keyed.current = false;
    expect(Object.keys(buildToolSet(["understand_media"]))).not.toContain("understand_media");
  });
});

describe("understand_media — a call that worked", () => {
  it("hands the model the answer", async () => {
    const answer = await run({
      url: "https://example.com/dog.jpg",
      question: "What is this?",
    });

    expect(answer).toBe("A black Labrador retriever.");
  });

  // The whole request rather than the three fixed names, because every field
  // here is one the tool alone decides: what the model asked for reaches the
  // layer underneath unaltered, and each of the five dials goes to the
  // parameter it names. The five carry different values, so a pair swapped
  // between them shows up as a wrong number rather than as nothing at all.
  it("hands down what the model asked for, and each dial where it belongs", async () => {
    const config = getAgentConfig();

    await run({ url: "https://example.com/dog.jpg", question: "What is this?" });

    expect(understandMediaAtMock).toHaveBeenCalledWith({
      items: [{ url: "https://example.com/dog.jpg" }],
      question: "What is this?",
      maxBytes: config.understand_media_max_bytes,
      fetchTimeoutMs: config.understand_media_fetch_timeout_ms,
      minBytesPerSec: config.understand_media_min_bytes_per_sec,
      readFloorMs: config.understand_media_read_floor_ms,
      timeoutMs: config.understand_media_call_timeout_ms,
      maxOutputTokens: config.understand_media_max_output_tokens,
      model: "google/gemini-3.8-flash",
      // The call is recorded where the service shows it billed.
      onBilled: expect.any(Function),
    });
  });

  it("uses the shared long-media path for one oversized canonical audio source", async () => {
    const config = getAgentConfig();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "audio/source.wav",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "audio/wav",
    }));
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValue({
      kind: "ready",
      segments: [{
        url: "https://assets.example/audio/part.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 900,
        startUs: "0",
        endUs: "60000000",
      }],
    });
    vi.mocked(understandMediaInBatches).mockResolvedValue({
      text: "The recording contains a short greeting.",
      finishReason: "stop",
      kind: "audio",
      kinds: ["audio"],
    });
    const usage = usageSpy();
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    const answer = await execute(
      { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
      toolOptions({ context: {
        usage: usage.recorder,
        studioId: "studio-1",
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource,
        completionWaits: idleWaits(),
      } }) as never,
    );

    expect(answer).toBe("The recording contains a short greeting.");
    expect(advanceLongMediaSegmentation).toHaveBeenCalledWith(expect.objectContaining({
      sourceUrl: "https://assets.example/audio/source.wav",
      projectId: "project-1",
      actorUserId: "user-1",
    }));
    expect(understandMediaInBatches).toHaveBeenCalledWith(
      expect.objectContaining({ maxItems: config.understand_media_max_items }),
      [{
        url: "https://assets.example/audio/part.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 900,
        startUs: "0",
        endUs: "60000000",
      }],
    );
    // The Agent reads each part's answer under its times (inner#2234).
    expect(vi.mocked(understandMediaInBatches).mock.calls[0]?.[0].oneAnswer).toBeUndefined();
    expect(understandMediaAtMock).not.toHaveBeenCalled();
  });

  it.each([
    ["segment_failed", "chat.tool.failure.mediaProcessingFailed"],
    ["job_failed", "chat.tool.failure.mediaProcessingFailed"],
    ["job_expired", "chat.tool.failure.mediaProcessingFailed"],
    ["too_long", "chat.tool.failure.mediaProcessingFailed"],
    ["split_rejected", FAILURE_LINES.ourFault],
  ] as const)("inner#2457: a long-media job that ended %s is told to the user as %s, never as no connection", async (reason, line) => {
    const config = getAgentConfig();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "video/source.mp4",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "video/mp4",
    }));
    const { LongMediaProcessingFailed } = await import("@domain/understand/index.js");
    vi.mocked(advanceLongMediaSegmentation).mockRejectedValue(new LongMediaProcessingFailed(reason));
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    const { userKey, forModel } = await failureOf(execute(
      { items: [{ url: "https://assets.example/video/source.mp4" }], question: "What happens?" },
      toolOptions({ context: {
        usage: usageSpy().recorder,
        studioId: "studio-1",
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource,
        completionWaits: idleWaits(),
      } }) as never,
    ));

    expect(userKey).toBe(line);
    expect(userKey).not.toBe(FAILURE_LINES.noConnection);
    expect(forModel.length).toBeGreaterThan(0);
  });

  it.each([
    ["the last recheck lands on the deadline and the next round refuses to start", "recheck"],
    ["a round crosses the deadline and the Worker refuses its registration", "crossing"],
    ["a round returns ready past the deadline and the operation lease has expired", "ready"],
  ] as const)("inner#2457: when %s, the Agent tells a processing failure", async (_when, timing) => {
    const config = getAgentConfig();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "video/source.mp4",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "video/mp4",
    }));
    let deadline = 0;
    let rounds = 0;
    // As the real round does: past its deadline it refuses to start, and the Worker refuses what lands past it.
    vi.mocked(advanceLongMediaSegmentation).mockImplementation(async (input) => {
      deadline = input.deadlineAt;
      rounds += 1;
      if (input.deadlineAt <= Date.now()) throw new RangeError("The long-media source limit or deadline is invalid.");
      if (rounds === 1) return { kind: "pending" };
      vi.setSystemTime(deadline);
      if (timing === "crossing") throw new Error("Could not acknowledge long-media registration: ingest answered 409.");
      return { kind: "ready", segments: [] };
    });
    if (timing === "ready") {
      vi.mocked(openLongMediaBatchOperation).mockRejectedValueOnce(new Error("The long-media operation lease is expired."));
    }
    // No message arrives; for `recheck` the wait ends on the deadline, as `nextCheckAt` schedules the last recheck.
    const waits: CompletionWaits = {
      register: (key) => ({
        waiter: { inbox: "00000000-0000-4000-8000-000000000001", key },
        next: async () => {
          if (timing === "recheck") vi.setSystemTime(deadline);
          return null;
        },
        close: () => undefined,
      }),
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const execute = TOOL_MAP.understand_media?.().execute;
      if (!execute) throw new Error("understand_media has no execute");
      const { userKey } = await failureOf(execute(
        { items: [{ url: "https://assets.example/video/source.mp4" }], question: "What happens?" },
        toolOptions({ context: {
          usage: usageSpy().recorder,
          studioId: "studio-1",
          projectId: "project-1",
          actorUserId: "user-1",
          resolveCanonicalMediaSource,
          completionWaits: waits,
        } }) as never,
      ));
      expect(userKey).toBe("chat.tool.failure.mediaProcessingFailed");
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Ask about one stored recording too long for a single reading, and read how the call failed.
   * @returns What the model and the user are told.
   */
  async function longFailure(): Promise<Awaited<ReturnType<typeof failureOf>>> {
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");
    return failureOf(execute(
      { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
      toolOptions({ context: {
        usage: usageSpy().recorder,
        studioId: "studio-1",
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource: async () => ({
          key: "audio/source.wav",
          sha256: "a".repeat(64),
          sizeBytes: getAgentConfig().understand_media_max_bytes + 1,
          mimeType: "audio/wav",
        }),
        completionWaits: idleWaits(),
      } }) as never,
    ) as Promise<unknown>);
  }

  it.each([
    ["the account's own key has no balance", new AccountKeyFailure("m", "account_key_failed", { upstream: "openrouter", reason: "no_balance" }), FAILURE_LINES.accountKey, "no balance left"],
    ["the service declines the content", new UnderstandRefused(403, "flagged", "content-filter"), FAILURE_LINES.declined, "declined to answer"],
    ["a content filter stops the answer", new LongMediaBatchIncompleteError("content-filter"), FAILURE_LINES.declined, "content filter"],
    ["the answer stops at its length", new LongMediaBatchIncompleteError("length"), FAILURE_LINES.badAnswer, "stopped before"],
    ["no upstream can serve it", new UnderstandRefused(401, "no key", "deployment"), FAILURE_LINES.unavailable, "not available right now"],
    ["the service is busy", new UnderstandRefused(503, "busy", "transient"), FAILURE_LINES.busy, "did not answer"],
    ["the service gives no answer", new UnderstandInterrupted("m", [], new TypeError("fetch failed")), FAILURE_LINES.noConnection, "did not answer"],
    ["a part we stored cannot be read", new MediaUnavailable("unreachable", { status: 500 }), FAILURE_LINES.ourFault, "on our side"],
    ["our own record of the reading fails", new Error("The long-media operation lease changed."), FAILURE_LINES.ourFault, "on our side"],
  ])("says why a part of a long recording failed when %s, and which parts were read (inner#1040)", async (_when, cause, line, words) => {
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValue({
      kind: "ready",
      segments: [{ url: "https://assets.example/audio/part.mp3", ledgerType: "audio/mpeg", sizeBytes: 900, startUs: "0", endUs: "60000000" }],
    });
    const failure = new LongMediaBatchFailureError([{ startUs: "0", endUs: "60000000" }], { startUs: "60000000", endUs: "120000000" }, cause);
    vi.mocked(understandMediaInBatches).mockRejectedValue(failure);

    const { userKey, forModel } = await longFailure();

    expect(userKey).toBe(line);
    expect(forModel).toContain(words);
    expect(forModel).toContain(failure.message);
  });

  it("says a fault of ours as ours when a long recording could not be cut into parts (inner#1040)", async () => {
    vi.mocked(advanceLongMediaSegmentation).mockRejectedValue(new Error("Could not start the long-media job: ingest answered 500."));

    const { userKey, forModel } = await longFailure();

    expect(userKey).toBe(FAILURE_LINES.ourFault);
    expect(forModel).not.toContain("ingest");
  });

  it("cancels the durable long-media job when the caller aborts during understanding", async () => {
    const config = getAgentConfig();
    const controller = new AbortController();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "audio/source.wav",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "audio/wav",
    }));
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValue({
      kind: "ready",
      segments: [{
        url: "https://assets.example/audio/part.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 900,
        startUs: "0",
        endUs: "60000000",
      }],
    });
    vi.mocked(understandMediaInBatches).mockImplementation(async () => {
      controller.abort();
      throw new Error("The provider request was interrupted.");
    });
    const usage = usageSpy();
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    await expect(execute(
      { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
      toolOptions({ abortSignal: controller.signal, context: {
        usage: usage.recorder,
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource,
        completionWaits: idleWaits(),
      } }) as never,
    )).rejects.toHaveProperty("toolFailure");
    expect(cancelLongMediaSegmentation).toHaveBeenCalledWith(expect.any(String), expect.any(Number));
    expect(advanceLongMediaSegmentation).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal }));
  });

  it("cancels while the segmentation planner is still running", async () => {
    const config = getAgentConfig();
    const controller = new AbortController();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "audio/source.wav",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "audio/wav",
    }));
    vi.mocked(advanceLongMediaSegmentation).mockImplementation(async (input) => {
      controller.abort();
      input.signal?.throwIfAborted();
      return { kind: "pending" };
    });
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    await expect(execute(
      { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
      toolOptions({ abortSignal: controller.signal, context: {
        usage: usageSpy().recorder,
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource,
        completionWaits: idleWaits(),
      } }) as never,
    )).rejects.toHaveProperty("toolFailure");

    expect(cancelLongMediaSegmentation).toHaveBeenCalledWith(expect.any(String), expect.any(Number));
    expect(understandMediaInBatches).not.toHaveBeenCalled();
  });

  it("surfaces a failed durable cancellation instead of reporting a normal stop", async () => {
    const config = getAgentConfig();
    const controller = new AbortController();
    const resolveCanonicalMediaSource = vi.fn(async () => ({
      key: "audio/source.wav",
      sha256: "a".repeat(64),
      sizeBytes: config.understand_media_max_bytes + 1,
      mimeType: "audio/wav",
    }));
    vi.mocked(advanceLongMediaSegmentation).mockResolvedValue({
      kind: "ready",
      segments: [{
        url: "https://assets.example/audio/part.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 900,
        startUs: "0",
        endUs: "60000000",
      }],
    });
    vi.mocked(understandMediaInBatches).mockImplementation(async () => {
      controller.abort();
      throw new Error("The provider request was interrupted.");
    });
    vi.mocked(cancelLongMediaSegmentation).mockRejectedValue(new Error("Ingest did not confirm cancellation."));
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    await expect(execute(
      { items: [{ url: "https://assets.example/audio/source.wav" }], question: "What is said?" },
      toolOptions({ abortSignal: controller.signal, context: {
        usage: usageSpy().recorder,
        projectId: "project-1",
        actorUserId: "user-1",
        resolveCanonicalMediaSource,
        completionWaits: idleWaits(),
      } }) as never,
    )).rejects.toThrow("Cancellation cleanup could not be confirmed.");
  });

  it("does not store an oversized image after the direct request refuses it", async () => {
    const saveToStorage = vi.fn(async (url: string) => ({ url }));
    const resolveCanonicalMediaSource = vi.fn(async () => null);
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("too-large", { declaredType: "image/png", limit: 20_000_000 }),
    );
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    const call = execute(
      { items: [{ url: "https://example.com/large.png" }], question: "What is this?" },
      toolOptions({ context: {
        usage: usageSpy().recorder,
        saveToStorage,
        resolveCanonicalMediaSource,
      } }) as never,
    );

    const { userKey } = await failureOf(call);
    expect(userKey).toBe("chat.tool.failure.fileTooLarge");
    expect(saveToStorage).not.toHaveBeenCalled();
    expect(resolveCanonicalMediaSource).toHaveBeenCalledTimes(1);
  });

  it("attributes an accepted oversized audio save to the original SDK tool call", async () => {
    const original = "https://example.com/large.wav"; const signal = new AbortController().signal;
    const saveToStorage = vi.fn(async () => { throw new Error("The original accepted upload is still waiting."); });
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("too-large", { declaredType: "audio/wav", limit: 20_000_000 }));
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");
    const call = execute({ items: [{ url: original }], question: "What is said?" }, toolOptions({ toolCallId: "original-media-call", abortSignal: signal, context: {
      usage: usageSpy().recorder, saveToStorage, resolveCanonicalMediaSource: async () => null,
    } }) as never);
    await failureOf(call);
    expect(saveToStorage).toHaveBeenCalledExactlyOnceWith(original, signal, { toolCallId: "original-media-call" });
  });

  it.each([
    ["storage_full", undefined, FAILURE_LINES.storageFull, "no storage left"],
    ["rate_limited", undefined, FAILURE_LINES.tooFrequent, "Wait a minute"],
    ["no_access", undefined, FAILURE_LINES.noPermission, "cannot add material"],
    ["link", "source_unreachable", FAILURE_LINES.linkUnreachable, "The file at that address could not be saved (source_unreachable)"],
  ] as const)("says why a long recording behind a link could not be stored (%s), as saving a picture does (inner#1040)", async (kind, detail, line, words) => {
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("too-large", { declaredType: "video/mp4", limit: 20_000_000 }));
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");
    const { userKey, forModel } = await failureOf(execute({ items: [{ url: "https://example.com/long.mp4" }], question: "What happens?" }, toolOptions({ context: {
      usage: usageSpy().recorder, saveToStorage: async () => { throw new SaveRefused(kind, detail); }, resolveCanonicalMediaSource: async () => null,
    } }) as never) as Promise<unknown>);
    expect(userKey).toBe(line);
    expect(forModel).toContain(words);
  });

  it.each([
    ["storing it", async () => { throw new Error("ft_ errored"); }, async () => null],
    ["reading what was stored", async () => ({ url: "https://assets.test/long.mp4", mimeType: "video/mp4", width: null, height: null }), async (url: string) => {
      if (url.startsWith("https://assets.test")) throw new Error("connection lost");
      return null;
    }],
  ])("says a fault of ours as ours when %s fails for a long recording behind a link (inner#1040)", async (_step, saveToStorage, resolveCanonicalMediaSource) => {
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("too-large", { declaredType: "video/mp4", limit: 20_000_000 }));
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");
    const { userKey, forModel } = await failureOf(execute({ items: [{ url: "https://example.com/long.mp4" }], question: "What happens?" }, toolOptions({ context: {
      usage: usageSpy().recorder, saveToStorage, resolveCanonicalMediaSource,
    } }) as never) as Promise<unknown>);
    expect(userKey).toBe(FAILURE_LINES.ourFault);
    expect(forModel).toBe("Storing the file failed on our side. Trying once more may work.");
  });

  it("keeps the direct path available when the canonical source lookup fails", async () => {
    const resolveCanonicalMediaSource = vi.fn(async () => {
      throw new Error("The asset lookup is temporarily unavailable.");
    });
    understandMediaAtMock.mockResolvedValue({
      text: "A small landscape photograph.",
      finishReason: "stop",
      kind: "image",
      kinds: ["image"],
    });
    const execute = TOOL_MAP.understand_media?.().execute;
    if (!execute) throw new Error("understand_media has no execute");

    const answer = await execute(
      { items: [{ url: "https://example.com/small.png" }], question: "What is this?" },
      toolOptions({ context: {
        usage: usageSpy().recorder,
        resolveCanonicalMediaSource,
      } }) as never,
    );

    expect(answer).toBe("A small landscape photograph.");
    expect(resolveCanonicalMediaSource).toHaveBeenCalledWith("https://example.com/small.png");
    expect(understandMediaAtMock).toHaveBeenCalledOnce();
  });

  it("says the answer was cut short, and keeps what there was", async () => {
    understandMediaAtMock.mockResolvedValue({
      text: "The clip opens on a",
      finishReason: "length",
      kind: "video",
      });

    const answer = (await run({
      url: "https://example.com/clip.mp4",
      question: "What happens?",
    })) as string;

    expect(answer).toContain("The clip opens on a");
    expect(answer.toLowerCase()).toContain("cut off");
  });
});

describe("understand_media — one at a time within a turn", () => {
  /**
   * Make calls that hang until released, and count how many overlap.
   * @returns The peak overlap, and the release.
   */
  function hangingCalls(): { peak: () => number; release: () => void } {
    let running = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];

    understandMediaAtMock.mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => waiting.push(resolve));
      running -= 1;
      return { text: "ok", finishReason: "stop", kind: "video" as const };
    });

    return {
      peak: () => peak,
      release: () => {
        for (const resolve of waiting.splice(0)) resolve();
      },
    };
  }

  it("turns away a second call while the first is still running", async () => {
    // The model gets one address per call, so a message carrying several files
    // becomes several calls in one step, and this SDK runs a step's calls
    // together. Each one holds its file several times over on the way to a
    // request body, so several at once is several files this server carries.
    //
    // Turned away rather than queued: the model plans the step, and a refusal
    // naming what to wait for lets it come back for this one having read the
    // answer to the first.
    const overlap = hangingCalls();
    const call = turnCopy();

    const first = call({ url: "https://example.com/a.mp4", question: "What is this?" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const { kind, forModel } = await failureOf(
      call({ url: "https://example.com/b.mp4", question: "What is this?" }),
    );
    // Nothing failed: the model is steered, and the user is shown nothing.
    expect(kind).toBe("turned_away");
    // Both halves: why this one was turned away, and what to do about it. And
    // in the past tense — the sentence is stored on the call and read again by
    // every later turn, when nothing is running any more.
    expect(forModel.toLowerCase()).toContain("was already running");
    expect(forModel.toLowerCase()).toContain("read that answer");
    expect(forModel.toLowerCase()).not.toContain("is still running");

    overlap.release();
    expect(await first).toBe("ok");
    expect(overlap.peak()).toBe(1);
  });

  it("takes the next one once the running one is done", async () => {
    // The gate is about what overlaps, so a turn asking about ten files gets
    // all ten answered, one after another.
    const call = turnCopy();
    for (let i = 0; i < 3; i += 1) {
      expect(await call({ url: `https://example.com/${i}.mp4`, question: "What is this?" })).toBe(
        "A black Labrador retriever.",
      );
    }
  });

  it("takes the next one after the running one failed", async () => {
    // The other exit, and the common one: an address that answers 404, a file
    // over the limit, a format the endpoint will not take. A release that only
    // happens on the way out through success leaves the gate shut for the rest
    // of the turn, and every later address is told to wait for an answer that
    // is never coming.
    const call = turnCopy();
    understandMediaAtMock.mockRejectedValueOnce(
      new MediaUnavailable("unreachable", { status: 404 }),
    );

    await failureOf(call({ url: "https://example.com/gone.mp4", question: "What is this?" }));

    expect(await call({ url: "https://example.com/ok.mp4", question: "What is this?" })).toBe(
      "A black Labrador retriever.",
    );
  });

  it("holds the gate per turn, so one turn's call does not turn away another's", async () => {
    // A count kept once for the module would be shared by every user on this
    // server: one conversation reading a file would leave everyone else
    // refused. The turn is the scope because the turn is what carries the
    // files.
    const overlap = hangingCalls();
    const [callA, callB] = [turnCopy(), turnCopy()];

    const both = [
      callA({ url: "https://example.com/a.mp4", question: "What is this?" }),
      callB({ url: "https://example.com/b.mp4", question: "What is this?" }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(overlap.peak()).toBe(2);

    overlap.release();
    expect(await Promise.all(both)).toEqual(["ok", "ok"]);
  });

  it("asks the model to group media into one request", async () => {
    // The gate below is the backstop. This sentence is what keeps it off the
    // normal path, and it was measured against the live model: the same
    // message carrying three addresses produced three overlapping calls
    // without it and three sequential ones with it, twice.
    const build = TOOL_MAP.understand_media;
    if (!build) throw new Error("understand_media is not registered");

    // The SDK's type allows a function here, resolved per call. This one is a
    // plain sentence, and a function would reach the model as something else
    // entirely, so the shape is part of what is pinned.
    const { description } = build();
    if (typeof description !== "string") throw new Error("the description is not a string");
    expect(description.toLowerCase()).toContain("items");
    expect(description.toLowerCase()).toContain("question");
  });
});

describe("understand_media — a call that came back with nothing", () => {
  it.each([
    ["content-filter", FAILURE_LINES.declined],
    ["stop", FAILURE_LINES.badAnswer],
    ["error", FAILURE_LINES.badAnswer],
  ])("tells the model the answer was empty and that rewording may help, and the user why, when it stopped for %s", async (finishReason, line) => {
    understandMediaAtMock.mockResolvedValue({
      text: "",
      finishReason,
      kind: "video",
      });

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/talk.mp3", question: "Transcribe this word for word." }),
    );

    expect(forModel).toContain(finishReason);
    expect(forModel.toLowerCase()).toContain("differently");
    expect(userKey).toBe(line);
  });
});

describe("understand_media — a call that never reached the model", () => {
  it("passes on the size and the limit when the file is too big", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("too-large", { bytes: 26_000_000, limit: 20_000_000 }),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/big.mp4", question: "What is this?" }),
    );

    expect(forModel).toContain("26000000");
    expect(forModel).toContain("20000000");
    expect(userKey).toBe("chat.tool.failure.fileTooLarge");
    
  });

  it("names the type it saw when the address is not media", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unsupported-type", { declaredType: "application/pdf" }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/report.pdf", question: "What is this?" }),
    );

    expect(forModel).toContain("application/pdf");
    
  });

  it("says the address could not be had, with what the layer underneath said", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unreachable", { status: 404, detail: "Not Found" }),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/gone.mp4", question: "What is this?" }),
    );

    expect(forModel).toContain("404");
    expect(userKey).toBe("chat.tool.failure.linkUnreachable");
  });

  it("says the download ran out of time", async () => {
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("slow", { detail: "TimeoutError" }));

    const { forModel } = await failureOf(
      run({ url: "https://example.com/slow.mp4", question: "What is this?" }),
    );

    expect(forModel.toLowerCase()).toContain("too long");
  });
});

describe("understand_media — a call the service refused", () => {
  it("tells the model to stop sending a file the service will not take", async () => {
    understandMediaAtMock.mockRejectedValue(
      new UnderstandRefused(413, "Request body exceeds the provider maximum size", "media"),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/clip.mp4", question: "What is this?" }),
    );

    expect(forModel).toContain("exceeds the provider maximum size");
    // The move as well as the words: this is the one kind where sending the
    // same file again reaches the same answer.
    expect(forModel).toContain("do not send the same file again");
    expect(userKey).toBe("chat.tool.failure.fileTooLarge");
  });

  it("reports the provider's invalid-body refusal without deciding who caused it", async () => {
    // A provider's words are evidence of its refusal, not proof that our
    // server built an invalid body. Errors our own validators establish have
    // their own paths; this branch holds only the provider's reported facts.
    understandMediaAtMock.mockRejectedValue(new UnderstandRefused(400, "Invalid request body", "media"));

    const { forModel, userKey } = await failureOf(run({ url: "https://example.com/clip.mp4", question: "What is this?" }));

    expect(userKey).toBe(FAILURE_LINES.refused);
    expect(forModel).toContain("Invalid request body");
    expect(forModel).not.toMatch(/fault on our side|fault in the file|our fault|not in the file/i);
    expect(forModel).not.toMatch(/put the file somewhere|give another address|rehost/i);
    expect(forModel).not.toContain("do not send the same file again");
  });

  it("leaves a question the model may reword as one worth rewording", async () => {
    // Measured: the same audio asked to be transcribed word for word comes
    // back blocked, and asked what is being said comes back answered. The move
    // that clears it is another question about the same file, so a sentence
    // forbidding that file takes away the only move there was.
    understandMediaAtMock.mockRejectedValue(
      new UnderstandRefused(200, "Gemini blocked the request: SAFETY", "content-filter"),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/talk.mp3", question: "Transcribe this word for word." }),
    );

    expect(forModel).toContain("SAFETY");
    expect(forModel.toLowerCase()).toContain("asking differently");
    expect(forModel).not.toMatch(/do not send/i);
    expect(userKey).toBe("chat.tool.failure.declined");
  });

  it("says nothing about the user's file when the failure is ours", async () => {
    // A spent credit, a credential, a model id no longer served. Told the
    // service would not take this media, the model passes on an accusation
    // about a file that was never looked at.
    understandMediaAtMock.mockRejectedValue(
      new UnderstandRefused(402, "This request requires more credits", "deployment"),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/talk.mp3", question: "What is this?" }),
    );

    expect(forModel).not.toMatch(/would not take|do not send|this media|this file/i);
    expect(forModel.toLowerCase()).toContain("not available");
    expect(userKey).toBe("chat.tool.failure.unavailable");
  });

  it("tells the model to move a file the service could not reach", async () => {
    // An image travels as its address and the backend fetches it, so this
    // failure is about reaching that address rather than about the file. The
    // move it leaves is to host the file somewhere the service can get to;
    // "do not send the same file again" takes that move away and sends the
    // user off to convert something that was fine.
    understandMediaAtMock.mockRejectedValue(
      new UnderstandRefused(400, "Cannot fetch content", "unfetchable"),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/dog.jpg", question: "What is this?" }),
    );

    expect(forModel).toContain("Cannot fetch content");
    expect(forModel.toLowerCase()).toContain("reach");
    expect(forModel).not.toMatch(/do not send|convert/i);
    expect(userKey).toBe("chat.tool.failure.linkUnreachable");
  });

  it("does not call a missing answer a refusal by the model", async () => {
    // Rate limiting, a gateway's error page, a body that stopped part way:
    // none of them is the model declining, and the two point the model at
    // opposite next moves. Told it was refused, it asks differently or tells
    // the user this media cannot be looked at; told nothing came back, it
    // tries again.
    understandMediaAtMock.mockRejectedValue(
      new UnderstandRefused(429, "Rate limit exceeded", "transient"),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/talk.mp3", question: "What is this?" }),
    );

    expect(forModel).not.toMatch(/would not take|do not send/i);
    expect(forModel.toLowerCase()).toContain("again");
    expect(userKey).toBe("chat.tool.failure.busy");
  });
});

describe("understand_media — an answer that stopped before it finished", () => {
  it("says the provider stopped part way rather than passing half off as whole", async () => {
    // The same reason the length limit gets a note: a half description
    // presented as the whole is one the user acts on as if it were complete.
    understandMediaAtMock.mockResolvedValue({
      text: "A red car parked",
      finishReason: "error",
      kind: "image" as const,
    });

    const out = (await run({ url: "https://example.com/a.png", question: "What is this?" })) as string;

    expect(out).toContain("A red car parked");
    expect(out.toLowerCase()).toContain("stopped");
  });

  it("says a content filter withheld the rest", async () => {
    understandMediaAtMock.mockResolvedValue({
      text: "Two people are talking",
      finishReason: "content-filter",
      kind: "video" as const,
    });

    const out = (await run({ url: "https://example.com/a.mp4", question: "What happens?" })) as string;

    expect(out).toContain("Two people are talking");
    expect(out.toLowerCase()).toContain("withheld");
  });

  it("says the allowance ran out when nothing was written at all", async () => {
    // `length` with nothing written is the output budget spent before the
    // first word of the description — measured, this model produces reasoning
    // tokens against that same budget. Telling the model to ask differently
    // sends the whole file up again for a limit a different question does not
    // move; asking for less is what moves it.
    understandMediaAtMock.mockRejectedValue(undefined);
    understandMediaAtMock.mockReset();
    understandMediaAtMock.mockResolvedValue({
      text: "   ",
      finishReason: "length",
      kind: "audio" as const,
    });

    const { forModel } = await failureOf(
      run({ url: "https://example.com/a.mp3", question: "Transcribe this" }),
    );

    expect(forModel.toLowerCase()).toContain("allowance");
    expect(forModel).not.toMatch(/asking differently/i);
  });
});

describe("understand_media — stopping", () => {
  it("reports the turn ending rather than a failure", async () => {
    const controller = new AbortController();
    controller.abort();
    understandMediaAtMock.mockRejectedValue(
      Object.assign(new Error("This operation was aborted"), { name: "AbortError" }),
    );

    const { userKey } = await failureOf(
      run({ url: "https://example.com/dog.jpg", question: "What is this?" }, controller.signal),
    );

    expect(userKey).toBe("chat.tool.unfinished");
  });

  it("passes the turn's signal all the way down", async () => {
    const controller = new AbortController();
    await run({ url: "https://example.com/dog.jpg", question: "What is this?" }, controller.signal);

    expect(understandMediaAtMock).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });
});

describe("understand_media — saying only what was measured", () => {
  // The size failure comes in two shapes and only one of them carries a
  // figure: a server that states its length is refused on that statement, and
  // a server that states nothing is cut off while the bytes arrive — at which
  // point what is known is "more than the limit came", not how much.
  it("states the limit alone when the size was never stated", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("too-large", { limit: 20_000_000 }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/chunked.mp4", question: "What is this?" }),
    );

    expect(forModel).toContain("20000000");
    expect(forModel).not.toContain("undefined");
  });

  it("names no byte count for a download that ran out of time", async () => {
    // Nothing counted them: the read gives up on a budget, and how much had
    // arrived is not something this side comes away with.
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("slow", { detail: "TimeoutError" }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/slow.mp4", question: "What is this?" }),
    );

    expect(forModel.toLowerCase()).toContain("too long");
    expect(forModel).not.toMatch(/\d+ bytes/);
  });
});

describe("understand_media — naming the real reason", () => {
  // Audio this endpoint will not take is refused with the same kind as
  // "not media at all", because both mean the address cannot be carried. The
  // sentence cannot be the same: "that is not audio" is false about a voice
  // memo, and it leaves the model with no move — while "this model takes mp3
  // and wav" is something it can pass on as an action.
  it.each([
    ["an aiff", "audio/aiff"],
    ["an ogg", "audio/ogg"],
    ["a flac", "audio/flac"],
  ])("tells the model %s is audio it cannot be sent", async (_name, type) => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unsupported-type", { declaredType: type }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/memo", question: "What is said?" }),
    );

    expect(forModel).toContain(type);
    // Derived rather than spelled out here: the table in types.ts is the only
    // statement of which audio can be sent, and a second copy of the list
    // would go on saying "mp3 and wav" the day a third one is added.
    expect(forModel).toContain(`It takes ${AUDIO_FORMAT_NAMES}.`);
    expect(AUDIO_FORMAT_NAMES).toBe("MP3 / WAV / M4A / WebM");
    expect(forModel).not.toMatch(/not an image, a video or audio/i);
  });

  it("says neither the server nor the name settled a type, and names no format", async () => {
    // Reachable: a host that declines the HEAD, a GET that declares nothing and
    // an address with no extension leave the type unsettled, and the refusal
    // travels without one. Every other branch here names formats to convert
    // to; this one cannot, because nothing is known about what is there, and
    // telling the model to convert an unknown thing to mp3 is a guess it would
    // pass on to the user as fact.
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("unsupported-type", {}));

    const { forModel } = await failureOf(
      run({ url: "https://example.com/object", question: "What is this?" }),
    );

    expect(forModel).toContain("does not say what it holds");
    expect(forModel).not.toMatch(/It takes|convert/i);
    expect(forModel).not.toContain("undefined");
  });

  it("tells the model a video format it cannot be sent is video", async () => {
    // The same shape as the audio case above, and for the same reason: an avi
    // is a video, so saying it is not one is false and leaves the model with
    // nothing to pass on.
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unsupported-type", { declaredType: "video/x-msvideo" }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/clip.avi", question: "What happens here?" }),
    );

    expect(forModel).toContain("video/x-msvideo");
    expect(forModel).toContain(`It takes ${VIDEO_FORMAT_NAMES}.`);
    // Names a user can act on. The endpoint's own word for a .mov is
    // `video/mov`, which is not a type any converter knows; and the audio
    // sentence two branches over says mp3 and wav, so a list of MIME types
    // here would be two vocabularies for one user.
    expect(VIDEO_FORMAT_NAMES).toBe("MP4 / MPEG / WebM / MOV");
    expect(forModel).not.toMatch(/not an image, a video or audio/i);
  });

  it("tells the model an image format it cannot be sent is an image", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unsupported-type", { declaredType: "image/svg+xml" }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/diagram.svg", question: "What does it show?" }),
    );

    expect(forModel).toContain("image/svg+xml");
    expect(forModel).toContain(`It takes ${IMAGE_FORMAT_NAMES}.`);
    expect(IMAGE_FORMAT_NAMES).toBe("PNG / JPG / WebP / GIF");
    expect(forModel).not.toMatch(/not an image, a video or audio/i);
  });

  it("still says a pdf is not media", async () => {
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unsupported-type", { declaredType: "application/pdf" }),
    );

    const { forModel } = await failureOf(
      run({ url: "https://example.com/report.pdf", question: "What is this?" }),
    );

    expect(forModel).toMatch(/not an image, a video or audio/i);
  });
});

describe("understand_media — naming which side failed", () => {
  it("says the service did not answer when our own call is what failed", async () => {
    // Everything about the address arrives as MediaUnavailable, so this branch
    // is reached only by the model call. Reporting it as the address being
    // unreadable sends the model to blame a url that was fine, and it puts the
    // vendor endpoint into the conversation on its way to the user.
    understandMediaAtMock.mockRejectedValue(
      new UnderstandInterrupted("m", [], new Error("http request to https://openrouter.ai/api/v1/chat/completions timed out")),
    );

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/dog.jpg", question: "What is this?" }),
    );

    expect(forModel).not.toContain("openrouter");
    expect(forModel).not.toMatch(/that address/i);
    expect(userKey).toBe("chat.tool.failure.noConnection");
  });

  it("keeps what our own call threw, and what a passing refusal said, for the turn's log", async () => {
    // The model is told the fact without the vendor's words; the error the
    // turn logs is the one place left to tell a timeout from a dropped link.
    const dropped = new TypeError("fetch failed");
    const busy = new UnderstandRefused(503, "upstream overloaded", "transient");
    for (const thrown of [dropped, busy]) {
      understandMediaAtMock.mockRejectedValueOnce(thrown);
      const failed = await run({ url: "https://example.com/dog.jpg", question: "What is this?" }).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect((failed as Error).cause).toBe(thrown);
    }
  });

  it("says an empty file is empty, rather than that the address could not be reached", async () => {
    // The address answered: a HEAD, a GET, a content-type. What it holds is
    // nothing. Telling the model it could not be reached sends the user to
    // check an address that is fine, and the sentence contradicts itself in
    // the same breath.
    understandMediaAtMock.mockRejectedValue(new MediaUnavailable("empty", {}));

    const { forModel } = await failureOf(
      run({ url: "https://example.com/clip.mp4", question: "What is this?" }),
    );

    expect(forModel).not.toMatch(/could not be reached/i);
    expect(forModel.toLowerCase()).toContain("empty");
  });

  it("passes on that an address is not one we go to", async () => {
    // What the gate produces, verbatim: it refuses before a byte is sent, so
    // there is no status to report and the reason is the refusal itself. What
    // is listening there stays unsaid; that we declined to go does not.
    understandMediaAtMock.mockRejectedValue(
      new MediaUnavailable("unreachable", { detail: "it is not a public address" }),
    );

    const { forModel } = await failureOf(
      run({ url: "http://192.168.1.1/cam.jpg", question: "What is this?" }),
    );

    expect(forModel).not.toContain("no answer");
    expect(forModel.toLowerCase()).toContain("public");
  });
});

describe("understand_media — what a user is shown, and what the panel is told", () => {
  it("picks the line for a failure that is nobody's fault but the file's", async () => {
    // Three user lines carry the same sentence today and the panel renders
    // none of them, so nothing about the screen catches a wrong pick. It is
    // still recorded, because the pick is what the panel will read when it
    // starts telling them apart.
    understandMediaAtMock.mockRejectedValueOnce(
      new MediaUnavailable("unsupported-type", { declaredType: "application/pdf" }),
    );
    expect(
      (await failureOf(run({ url: "https://example.com/a.pdf", question: "What is this?" })))
        .userKey,
    ).toBe(FAILURE_LINES.unsupportedType);

    understandMediaAtMock.mockRejectedValueOnce(new MediaUnavailable("slow"));
    expect(
      (await failureOf(run({ url: "https://example.com/b.mp4", question: "What is this?" })))
        .userKey,
    ).toBe(FAILURE_LINES.tooSlow);

    understandMediaAtMock.mockRejectedValueOnce(new MediaUnavailable("empty"));
    expect(
      (await failureOf(run({ url: "https://example.com/c.mp4", question: "What is this?" })))
        .userKey,
    ).toBe(FAILURE_LINES.emptyFile);
  });

  it("shows the user nothing when this turn is the one holding the gate", async () => {
    // The call was turned away to steer the model, not failed: there is no
    // line for it.
    const call = turnCopy();
    understandMediaAtMock.mockImplementation(() => new Promise(() => {}));
    void call({ url: "https://example.com/a.mp4", question: "What is this?" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const refused = await failureOf(
      call({ url: "https://example.com/b.mp4", question: "What is this?" }),
    );
    expect(refused.kind).toBe("turned_away");
    expect(refused.userKey).toBeUndefined();
  });

  it("tells the panel which sentence to show while this one runs", () => {
    // The key travels on the call as `metadata`, and the panel feeds it to the
    // translator. Pinned because the panel has no table of tool names: the
    // wrong key here is a wrong sentence on screen with nothing to catch it.
    const build = TOOL_MAP.understand_media;
    if (!build) throw new Error("understand_media is not registered");

    expect(build().metadata).toEqual({ runningLine: "chat.tool.understanding" });
  });

  it("says something when it could not be reached and nothing said why", async () => {
    // The `??` right-hand side: no status, no detail. Without it the sentence
    // ends in a bare colon and a full stop.
    understandMediaAtMock.mockRejectedValueOnce(new MediaUnavailable("unreachable"));

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/gone.mp4", question: "What is this?" }),
    );
    expect(forModel).toContain("no answer");
    expect(forModel).not.toMatch(/: \.$/);
    expect(userKey).toBe(FAILURE_LINES.linkUnreachable);
  });

  it("says the deployment cannot do it, rather than calling the service silent, when no upstream can serve it", async () => {
    // `buildToolSet` leaves the tool out entirely when no upstream has its
    // key, so a turn should not reach this branch -- but the branch answers
    // the model.
    understandMediaAtMock.mockRejectedValue(new UnderstandRefused(0, "No upstream can serve google/gemini-3.8-flash", "deployment"));

    const { forModel, userKey } = await failureOf(
      run({ url: "https://example.com/a.jpg", question: "What is this?" }),
    );
    expect(forModel).toContain("not available");
    expect(forModel).toContain("do not blame anything they sent");
    expect(userKey).toBe(FAILURE_LINES.unavailable);
  });
});
