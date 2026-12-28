// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the canvas's understand task runs (#2175).
 *
 * The capability lives in `@breatic/domain` and the agent's tool calls the
 * same one: getting the media and asking about it is one order of steps with
 * one set of limits, and a second assembly of it here would classify failures
 * its own way. So this path supplies the figures and hands over.
 *
 * What comes back is text, and text is what the node gets. Nothing about this
 * run produces an asset, so nothing here reaches for a URL.
 */

import { failedCallOf, UpstreamRequestRejected } from "@breatic/provider";
import { INTERFACE_LOCALES } from "@breatic/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

import type * as DomainModule from "@breatic/domain";
import type * as CoreModule from "@breatic/core";

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  return {
    ...actual,
    understandMediaAt: vi.fn(),
    understandMediaInBatches: vi.fn(),
    openLongMediaBatchOperation: vi.fn(async () => ({
      operationId: "operation-1",
      checkpoint: { load: async () => null, save: async () => undefined },
      complete: async () => undefined,
      release: async () => undefined,
    })),
    advanceLongMediaSegmentation: vi.fn(),
    handOffLookups: vi.fn(async () => undefined),
    assetRepo: { ...actual.assetRepo, findLiveByKeyInStudio: vi.fn() },
    assetService: { ...actual.assetService, resolveOwnerStudioId: vi.fn() },
  };
});
/**
 * What the deployment's multiplier is worth in these cases.
 *
 * `env` is a Proxy that refuses to be read before `initCore` has run, which
 * a test process never does. One is the schema's own default, so the
 * assertions below read as the plain dollars-to-cents conversion.
 *
 * Hoisted because the factory below is: `vi.mock` is lifted above every
 * import, and a plain `const` read from inside it is read before it exists.
 */
const MULTIPLIER = vi.hoisted(() => 1);

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => "audio/source.wav" })),
    env: { CREDIT_MULTIPLIER: MULTIPLIER },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
});

import {
  createUsageRecorder,
  handOffLookups,
  LongMediaBatchFailureError,
  LongMediaBatchIncompleteError,
  LongMediaProcessingFailed,
  MediaUnavailable,
  UnderstandRefused,
  understandMediaAt,
  understandMediaInBatches,
  advanceLongMediaSegmentation,
  assetRepo,
  assetService,
} from "@breatic/domain";
import type { UsageRecorder, UsageRow } from "@breatic/domain";

import { runUnderstand } from "@worker/handlers/dispatch.js";
import {
  AnsweredNothing,
  CutShort,
  settlesNow,
  StoppedPartWay,
  ReadingBlocked,
} from "@worker/handlers/understand-failure.js";

const PARAMS = {
  source_type: "image",
  source_url: "https://assets.invalid/image/a.png",
};

/** The rows the run's recorder wrote, and the ones it said lacked a cost. */
let rows: UsageRow[] = [];
let missing: UsageRow[] = [];

/**
 * The real recorder, writing into `rows` instead of the database.
 * @returns A recorder for one task.
 */
function recorder(): UsageRecorder {
  return createUsageRecorder({
    operationKey: "task:t-1",
    feature: "canvas_understand",
    actorUserId: "u-1",
    projectId: "p-1",
    pricing: {
      services: {
        brave_web_search: { per_request: 0.005 },
        brave_image_search: { per_request: 0.005 },
      },
    },
    multiplier: MULTIPLIER,
    write: async (row) => void rows.push(row),
    onMissingCost: (row) => void missing.push(row),
  });
}

/**
 * A capability that reports the answer billed, the way the real one does, and
 * then answers or fails.
 * @param costUsd - What the answer reported it cost; none reads as a missing cost.
 * @param then - What it does next.
 */
function billedThen(costUsd: number | undefined, then: () => unknown): void {
  vi.mocked(understandMediaAt).mockImplementation((async (request: {
    onBilled: (cost: unknown, upstream: string) => void;
  }) => {
    request.onBilled(
      costUsd === undefined ? { state: "missing", reason: "no cost" } : { state: "known", usd: costUsd, source: "reported" },
      "openrouter",
    );
    return then();
  }) as never);
}

/** When the reading's task runs out. */
const DEADLINE_AT = Date.now() + 3_600_000;

/** The running queue job a long-media round's completion message wakes. */
const WAITER = { queue: "tasks", jobId: "task-1" };

/** The run an oversized recording is read in. */
const LONG_RUN = { taskId: "task-1", projectId: "project-1", actorUserId: "user-1", waiter: WAITER };

/** Make the source an oversized recording already split into two parts. */
function longAudioIsSplit(): void {
  vi.mocked(assetService.resolveOwnerStudioId).mockResolvedValue("studio-1");
  vi.mocked(assetRepo.findLiveByKeyInStudio).mockResolvedValue({
    storageKey: "audio/source.wav",
    contentHash: "a".repeat(64),
    sizeBytes: 30_000_000,
    mimeType: "audio/wav",
  } as Awaited<ReturnType<typeof assetRepo.findLiveByKeyInStudio>>);
  vi.mocked(advanceLongMediaSegmentation).mockResolvedValue({
    kind: "ready",
    segments: [
      {
        url: "https://assets.invalid/audio/part-1.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 900,
        startUs: "0",
        endUs: "300000000",
      },
      {
        url: "https://assets.invalid/audio/part-2.mp3",
        ledgerType: "audio/mpeg",
        sizeBytes: 850,
        startUs: "300000000",
        endUs: "600000000",
      },
    ],
  });
}

describe("running one understand task", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rows = [];
    missing = [];
    vi.mocked(understandMediaAt).mockResolvedValue({
      text: "A red bicycle against a brick wall.",
      finishReason: "stop",
      kind: "image",
      kinds: ["image"],
    });
  });

  // The type the ledger read off the landed bytes travels with the request,
  // because the browser's own format gate judged by it: storage answers for
  // the same address with the type a ticket signed, guessed from a file name.
  // This is the middle of that chain — the end that judges is a package away.
  it("hands over the type the ledger judged, when the press knew it", async () => {
    await runUnderstand({ ...PARAMS, source_mime_type: "image/png" }, recorder(), DEADLINE_AT);

    expect(vi.mocked(understandMediaAt)).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ url: PARAMS.source_url, ledgerType: "image/png" }] }),
    );
  });

  // A node stored before the ledger reported its type carries none, and the
  // run judges by the address the way it did before.
  it("hands over no type when the press had none", async () => {
    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    const [args] = vi.mocked(understandMediaAt).mock.calls[0] ?? [];
    expect(args?.items).toEqual([{ url: PARAMS.source_url }]);
  });

  it("hands the address and the ceilings to the shared capability", async () => {
    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    // Every figure is what is left of the task (inner#1367).
    const left = DEADLINE_AT - Date.now();
    const [args] = vi.mocked(understandMediaAt).mock.calls[0] ?? [];
    expect(args?.fetchTimeoutMs).toBeLessThanOrEqual(left + 1000);
    expect(args?.fetchTimeoutMs).toBeGreaterThan(left - 5000);
    expect(args?.timeoutMs).toBe(args?.fetchTimeoutMs);
    expect(args?.signal).toBeInstanceOf(AbortSignal);
    expect(vi.mocked(understandMediaAt)).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ url: PARAMS.source_url }],
        maxBytes: expect.any(Number),
        maxOutputTokens: expect.any(Number),
        question: expect.any(String),
        model: expect.any(String),
      }),
    );
  });

  it("routes one oversized canonical audio file through registered segments and one shared batch path", async () => {
    longAudioIsSplit();
    vi.mocked(understandMediaInBatches).mockResolvedValue({
      text: "The ordered recording describes the meeting.",
      finishReason: "stop",
      kind: "audio",
      kinds: ["audio", "audio"],
    });

    await runUnderstand(
      { ...PARAMS, source_type: "audio", source_mime_type: "audio/wav", prompt: "Who speaks, and when?" },
      recorder(),
      DEADLINE_AT,
      LONG_RUN,
    );

    expect(advanceLongMediaSegmentation).toHaveBeenCalledWith(expect.objectContaining({
      source: expect.objectContaining({ key: "audio/source.wav", sizeBytes: 30_000_000 }),
      operationId: "task-1",
      projectId: "project-1",
      actorUserId: "user-1",
      waiter: WAITER,
    }));
    expect(understandMediaInBatches).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining("Who speaks, and when?"),
        maxBytes: expect.any(Number),
        maxItems: expect.any(Number),
        oneAnswer: true,
        maxOutputTokens: 65_536,
      }),
      expect.arrayContaining([
        expect.objectContaining({ url: "https://assets.invalid/audio/part-1.mp3" }),
        expect.objectContaining({ url: "https://assets.invalid/audio/part-2.mp3" }),
      ]),
    );
    expect(understandMediaAt).not.toHaveBeenCalled();
  });

  // A rerun reads back the answers the operation keeps, so only a direct reading gets a fresh one.
  it.each([
    ["settles a long recording that was answered with nothing", true],
    ["tries a short recording that was answered with nothing again", false],
  ])("%s", async (_what, long) => {
    const nothing = { text: "", finishReason: "stop", kind: "audio" as const, kinds: ["audio" as const] };
    if (long) longAudioIsSplit();
    vi.mocked(understandMediaInBatches).mockResolvedValue(nothing);
    vi.mocked(understandMediaAt).mockResolvedValue(nothing);

    const thrown = await runUnderstand({ ...PARAMS, source_type: "audio" }, recorder(), DEADLINE_AT, long ? LONG_RUN : undefined)
      .catch((err: unknown) => err);

    expect(thrown).toBeInstanceOf(AnsweredNothing);
    expect(settlesNow(thrown)).toBe(long);
  });

  it.each([
    ["a part", { startUs: "0", endUs: "300000000" }],
    ["the merge", undefined],
  ])("names the model and the upstream when a long recording's reading stopped at %s", async (_what, interval) => {
    longAudioIsSplit();
    vi.mocked(understandMediaInBatches).mockImplementation(async (request) => {
      request.onBilled({ state: "known", usd: 0.004, source: "reported" }, "orime");
      throw new LongMediaBatchFailureError([], interval, new LongMediaBatchIncompleteError("content-filter"));
    });

    const thrown = await runUnderstand({ ...PARAMS, source_type: "audio" }, recorder(), DEADLINE_AT, LONG_RUN).catch((err: unknown) => err);

    expect(failedCallOf(thrown)).toEqual({ model: "google/gemini-3.8-flash", upstream: "orime" });
  });

  it("keeps the upstream a refused part names over the one that answered the part before", async () => {
    longAudioIsSplit();
    vi.mocked(understandMediaInBatches).mockImplementation(async (request) => {
      request.onBilled({ state: "known", usd: 0.004, source: "reported" }, "orime");
      const refusal = new UpstreamRequestRejected("google/gemini-3.8-flash", "openrouter", "refused", [], { status: 403 });
      throw new LongMediaBatchFailureError([], undefined, new UnderstandRefused(403, "refused", "deployment", false, refusal));
    });

    const thrown = await runUnderstand({ ...PARAMS, source_type: "audio" }, recorder(), DEADLINE_AT, LONG_RUN).catch((err: unknown) => err);

    expect(failedCallOf(thrown)).toEqual({ model: "google/gemini-3.8-flash", upstream: "openrouter" });
  });

  it("inner#2457: lets a long-media processing failure through to be read as the node's reason, and keeps a failed call to ingest internal", async () => {
    vi.mocked(assetService.resolveOwnerStudioId).mockResolvedValue("studio-1");
    vi.mocked(assetRepo.findLiveByKeyInStudio).mockResolvedValue({
      storageKey: "audio/source.wav",
      contentHash: "a".repeat(64),
      sizeBytes: 30_000_000,
      mimeType: "audio/wav",
    } as Awaited<ReturnType<typeof assetRepo.findLiveByKeyInStudio>>);
    const execution = { taskId: "task-1", projectId: "project-1", actorUserId: "user-1", waiter: { queue: "tasks", jobId: "task-1" } };
    const failed = new LongMediaProcessingFailed("segment_failed");
    vi.mocked(advanceLongMediaSegmentation).mockRejectedValueOnce(failed);
    await expect(runUnderstand({ ...PARAMS, source_type: "audio", source_mime_type: "audio/wav" }, recorder(), DEADLINE_AT, execution))
      .rejects.toBe(failed);

    vi.mocked(advanceLongMediaSegmentation).mockRejectedValueOnce(new Error("Could not start long-media segments: ingest answered 503."));
    await expect(runUnderstand({ ...PARAMS, source_type: "audio", source_mime_type: "audio/wav" }, recorder(), DEADLINE_AT, execution))
      .rejects.toMatchObject({ name: "ContainerJobFailed", reason: "internal" });
  });

  it("names the upstream that billed the reading, which the charge names", async () => {
    billedThen(0.001, () => ({ text: "A cat.", finishReason: "stop", kind: "image", kinds: ["image"] }));

    const [, , servedBy] = await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(servedBy).toBe("openrouter");
  });

  it("carries the text back as the content one node gets", async () => {
    const [result] = await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(result).toMatchObject({
      outputs: [{ content: "A red bicycle against a brick wall." }],
    });
  });

  // An answer of nothing is a run that finished having put nothing on the
  // node. Writing it would replace whatever the user had with an empty
  // node while the count says the run succeeded.
  it("refuses an empty answer rather than writing it", async () => {
    vi.mocked(understandMediaAt).mockResolvedValue({
      text: "",
      finishReason: "stop",
      kind: "image",
      kinds: ["image"],
    });

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toThrow();
  });

  // The media was the prompt, so a call that wrote nothing was still paid
  // for. The run fails and charges nothing, and the row says what it cost.
  it("records what an empty answer cost before failing", async () => {
    billedThen(0.0041, () => ({ text: "", finishReason: "content-filter", kind: "image" }));

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toThrow();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "model", costUsd: 0.0041, costSource: "provider" });
  });

  // The run is gated on credits before it goes out, so it has to be charged
  // after. What it charges is what the service said it took, converted the
  // one way every other transport's cost is: dollars to cents, times the
  // deployment's multiplier.
  it("charges what the service said the call cost", async () => {
    billedThen(0.0037, () => ({ text: "A red bicycle.", finishReason: "stop", kind: "image" }));

    const [, credits] = await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(credits).toBeCloseTo(0.0037 * 100 * MULTIPLIER, 10);
  });

  // A service that answered without saying what it cost has not said zero.
  // Charging zero would be this path inventing a figure; the run is recorded
  // uncharged and reconciliation is where an unpriced run belongs.
  it("charges nothing when the service did not say what it cost", async () => {
    billedThen(undefined, () => ({ text: "A red bicycle.", finishReason: "stop", kind: "image" }));
    const [, credits] = await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(credits).toBe(0);
    // Recorded at zero and reported, so reconciliation can find it.
    expect(missing).toHaveLength(1);
    expect(rows[0]).toMatchObject({ costSource: "missing" });
  });

  it("records the call it charged for", async () => {
    billedThen(0.0037, () => ({ text: "A red bicycle.", finishReason: "stop", kind: "image" }));

    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(rows).toEqual([
      expect.objectContaining({
        operationKey: "task:t-1",
        feature: "canvas_understand",
        source: "model",
        provider: "openrouter",
        requestCount: 1,
        costUsd: 0.0037,
        costSource: "provider",
      }),
    ]);
  });

  // A refusal the service still billed was money spent. The run fails and
  // charges nothing, but the row is written before the failure goes on.
  it("records a refusal the service billed, then fails with it", async () => {
    billedThen(0.002, () => {
      throw new UnderstandRefused(200, "blocked", "content-filter");
    });

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(UnderstandRefused);

    expect(rows).toEqual([expect.objectContaining({ costUsd: 0.002, costSource: "provider" })]);
  });

  it("records nothing when the media never reached the service", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(new MediaUnavailable("too-large", {}));

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(MediaUnavailable);

    expect(rows).toEqual([]);
  });

  // The words this produces are the node's body, and a user opens that
  // node in the language they set. Nothing about the media says which that
  // is, so the run is told — and the telling has to reach the model, because
  // the model is what decides the language of the answer.
  it("asks in the language the user set", async () => {
    await runUnderstand({ ...PARAMS, user_locale: "zh-CN" }, recorder(), DEADLINE_AT);

    expect(vi.mocked(understandMediaAt)).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining("Simplified Chinese"),
      }),
    );
  });

  // Every language the interface offers is one a user can be waiting to read.
  it("names every interface language by its English name", async () => {
    for (const { code } of INTERFACE_LOCALES) {
      await runUnderstand({ ...PARAMS, user_locale: code }, recorder(), DEADLINE_AT);
    }

    expect(vi.mocked(understandMediaAt).mock.calls.map((call) => call[0].question)).toEqual(
      INTERFACE_LOCALES.map((locale) => `Describe this image. Answer in ${locale.englishName}, unless this request itself says which language to answer in or to keep the original language; the language it is written in does not count.`),
    );
  });

  // A job queued before #1378 was deployed carries only the old name, and it
  // has to ask word for word what it asked then: a long reading's digest
  // covers the question, and a different one no longer matches the record
  // the run already opened.
  it("asks the same question for a job queued before #1378 as for one queued after it", async () => {
    await runUnderstand({ ...PARAMS, reader_locale: "ja" }, recorder(), DEADLINE_AT);
    await runUnderstand({ ...PARAMS, user_locale: "ja", reader_locale: "ja" }, recorder(), DEADLINE_AT);
    await runUnderstand({ ...PARAMS, user_locale: "ja" }, recorder(), DEADLINE_AT);

    const asked = vi.mocked(understandMediaAt).mock.calls.map((call) => call[0].question);
    expect(asked[0]).toContain("Japanese");
    expect(new Set(asked).size).toBe(1);
  });

  // A run that named no locale, and one that named something this build does
  // not know, both reach the model the same way: asking for nothing in
  // particular, which is what every run did before the locale travelled.
  it("asks for no language in particular when none was named", async () => {
    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);
    await runUnderstand({ ...PARAMS, user_locale: "xx-YY" }, recorder(), DEADLINE_AT);

    for (const call of vi.mocked(understandMediaAt).mock.calls) {
      expect(call[0].question).toBe("Describe this image.");
    }
  });

  // A user who typed their own question gets asked that question. The
  // language line still rides along: they wrote it in their own language and
  // an answer in another one is not what they asked for.
  it("keeps the user's own question and still names the language", async () => {
    await runUnderstand(
      {
        ...PARAMS,
        prompt: "How many people are in this?",
        user_locale: "ja",
      },
      recorder(),
      DEADLINE_AT,
    );

    const asked = vi.mocked(understandMediaAt).mock.calls[0]?.[0].question;
    expect(asked).toContain("How many people are in this?");
    expect(asked).toContain("Japanese");
  });

  it("lets the capability's own failures through as they are", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(new MediaUnavailable("too-large", {}));

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(
      MediaUnavailable,
    );
  });
});

// inner#2234: a user who asked for a list reads a half one as the whole of it, so an answer that stopped part way
// fails the run, whatever was already written.
describe("an understanding whose answer stopped part way", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rows = [];
    missing = [];
  });

  it.each([
    ["length", CutShort],
    ["content-filter", ReadingBlocked],
    ["error", StoppedPartWay],
  ])("puts nothing on the node when it stopped for %s, and records what the call cost", async (finishReason, kind) => {
    for (const text of ["Shot 1: a street at night", ""]) {
      rows = [];
      billedThen(0.04, () => ({ text, finishReason, kind: "video", kinds: ["video"] }));

      await expect(runUnderstand({ ...PARAMS, source_type: "video" }, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(kind);

      expect(rows).toEqual([expect.objectContaining({ costUsd: 0.04, costSource: "provider" })]);
    }
  });

  it("may write as much as a transcription", async () => {
    billedThen(0.001, () => ({ text: "A cat.", finishReason: "stop", kind: "image", kinds: ["image"] }));

    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(vi.mocked(understandMediaAt).mock.calls[0]?.[0].maxOutputTokens).toBe(65_536);
  });
});

// inner#856: a transcription runs the same reading with its own question and
// allowance, and puts nothing on the node unless the model finished.
describe("running one transcription", () => {
  const TRANSCRIBE = {
    source_type: "audio",
    source_url: "https://assets.invalid/audio/a.m4a",
    reading: "transcribe",
    keep_fillers: true,
    user_locale: "zh-TW",
  };

  /**
   * Answer with this text and stop reason.
   * @param text - What the model wrote.
   * @param finishReason - Why it stopped.
   */
  function answers(text: string, finishReason: string): void {
    vi.mocked(understandMediaAt).mockResolvedValue({ text, finishReason, kind: "audio", kinds: ["audio"] });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    rows = [];
    missing = [];
    answers("大家好。\n你好。", "stop");
  });

  it("asks the transcription question with its own allowance", async () => {
    await runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT);

    const [args] = vi.mocked(understandMediaAt).mock.calls[0] ?? [];
    expect(args?.question).toContain("Transcribe the speech in this audio.");
    expect(args?.question).toContain("Traditional Chinese");
    expect(args?.question).toContain("Keep filler words");
    expect(args?.question).not.toMatch(/Answer in/);
    expect(args?.maxOutputTokens).toBe(65_536);
  });

  it("puts a finished transcript on the node", async () => {
    const [result] = await runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT);
    expect(result).toMatchObject({ outputs: [{ content: "大家好。\n你好。" }] });
  });

  describe.each(["audio", "video"])("normal %s responses", (sourceType) => {
    it.each([
      "The meeting starts now.\nPlease take a seat.",
      "  NO_SPEECH\n",
      "No one speaks in this recording.",
      "An incorrect transcript.",
      "",
    ])("preserves %j and settles the reported cost", async (text) => {
      billedThen(0.0037, () => ({ text, finishReason: "stop", kind: sourceType }));

      const [result, credits] = await runUnderstand(
        { ...TRANSCRIBE, source_type: sourceType }, recorder(), DEADLINE_AT,
      );

      expect(result).toEqual({ outputs: [{ content: text }], finish_reason: "stop" });
      expect(credits).toBeCloseTo(0.37, 10);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ costUsd: 0.0037, costSource: "provider" });
      expect(missing).toEqual([]);
    });
  });

  it("preserves arbitrary normal text independently of the reported charge", async () => {
    await fc.assert(fc.asyncProperty(
      fc.oneof(fc.string(), fc.constant(""), fc.constant("NO_SPEECH")),
      fc.integer({ min: 0, max: 10_000 }),
      async (text, creditCents) => {
        rows = [];
        const costUsd = creditCents / 10_000;
        billedThen(costUsd, () => ({ text, finishReason: "stop", kind: "audio" }));
        const [result, credits] = await runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT);
        expect(result).toEqual({ outputs: [{ content: text }], finish_reason: "stop" });
        expect(credits).toBeCloseTo(creditCents / 100, 10);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ costUsd, costSource: "provider" });
      },
    ));
  });

  it.each([
    ["length", CutShort],
    ["content-filter", ReadingBlocked],
    ["error", StoppedPartWay],
  ])("puts nothing on the node when it stopped for %s part way", async (reason, kind) => {
    answers("The first half of what was", reason);
    await expect(runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(kind);
  });

  it.each([
    ["length", CutShort],
    ["content-filter", ReadingBlocked],
    ["error", StoppedPartWay],
  ])("keeps an empty response stopped for %s on the error path", async (reason, kind) => {
    answers("", reason);
    await expect(runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(kind);
  });

  it("reads a refusal the upstream said was a content block as a block", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(new UnderstandRefused(403, "SAFETY", "deployment", true));
    await expect(runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(ReadingBlocked);
  });

  it("keeps the refusal under a block, so its log names the model and the upstream (inner#2417)", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(new UnderstandRefused(403, "SAFETY", "deployment", true, new UpstreamRequestRejected("google/gemini-3.8-flash", "orime", "SAFETY", [], { status: 403 })));
    const thrown = await runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ReadingBlocked);
    expect(failedCallOf(thrown)).toEqual({ model: "google/gemini-3.8-flash", upstream: "orime" });
  });

  it("lets any other refusal through as it is", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(new UnderstandRefused(403, "budget", "deployment"));
    await expect(runUnderstand(TRANSCRIBE, recorder(), DEADLINE_AT)).rejects.toBeInstanceOf(
      UnderstandRefused,
    );
  });

  it("lets an understanding's refusal through as it is, a content block included", async () => {
    vi.mocked(understandMediaAt).mockRejectedValue(
      new UnderstandRefused(403, "SAFETY", "deployment", true),
    );
    await expect(
      runUnderstand({ source_type: "image", source_url: "https://assets.invalid/image/a.png" }, recorder(), DEADLINE_AT),
    ).rejects.toBeInstanceOf(UnderstandRefused);
  });
});

describe("a reading that fails after an answer it could not price", () => {
  const LOOKUP = { upstream: "openrouter", generationId: "gen-failed" };

  /**
   * Have the reading billed a pending answer, then end as `then` says.
   * @param then - What the reading does after it was billed.
   */
  function billedPendingThen(then: () => unknown): void {
    vi.mocked(understandMediaAt).mockImplementation((async (request: { onBilled: (cost: unknown, upstream: string) => void }) => {
      request.onBilled({ state: "pending", lookup: LOOKUP }, "openrouter");
      return then();
    }) as never);
  }

  it("hands the answer to the lookup to be recorded, not charged, when the call fails", async () => {
    vi.mocked(handOffLookups).mockClear();
    billedPendingThen(() => {
      throw new Error("stream broke");
    });

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toThrow("stream broke");

    expect(handOffLookups).toHaveBeenCalledWith(
      [{ lookup: LOOKUP, source: "model", model: expect.any(String) }],
      expect.objectContaining({ operationKey: "task:t-1" }),
      expect.objectContaining({ charge: false }),
    );
  });

  it("hands it over when the reading answered nothing", async () => {
    vi.mocked(handOffLookups).mockClear();
    billedPendingThen(() => ({ text: "", finishReason: "stop", kind: "image", kinds: ["image"] }));

    await expect(runUnderstand(PARAMS, recorder(), DEADLINE_AT)).rejects.toThrow();

    expect(handOffLookups).toHaveBeenCalledWith([expect.objectContaining({ lookup: LOOKUP })], expect.anything(), expect.objectContaining({ charge: false }));
  });

  it("leaves a reading that succeeded to the task, which waits on the lookup", async () => {
    vi.mocked(handOffLookups).mockClear();
    billedPendingThen(() => ({ text: "A cat.", finishReason: "stop", kind: "image", kinds: ["image"] }));

    await runUnderstand(PARAMS, recorder(), DEADLINE_AT);

    expect(handOffLookups).not.toHaveBeenCalled();
  });
});
