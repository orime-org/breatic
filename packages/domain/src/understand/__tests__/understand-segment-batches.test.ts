// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { failedCallOf, type KeySet } from "@breatic/provider";
import {
  LongMediaBatchFailureError,
  understandMediaInBatches,
} from "@domain/understand/understand-segment-batches.js";
import type { LongMediaBatchCheckpoint, LongMediaBatchStart } from "@domain/understand/understand-segment-batches.js";

const understandMediaAtMock = vi.fn();
vi.mock("@domain/understand/understand-at.js", () => ({
  understandMediaAt: (...args: unknown[]) => understandMediaAtMock(...args),
}));
/** The model asked with words alone, which is how the parts' answers are merged. */
const understandMediaMock = vi.fn();
vi.mock("@domain/understand/understand.js", () => ({
  understandMedia: (...args: unknown[]) => understandMediaMock(...args),
}));

const request = {
  question: "Describe the recording.",
  maxBytes: 5,
  fetchTimeoutMs: 30_000,
  minBytesPerSec: 65_536,
  readFloorMs: 5_000,
  timeoutMs: 180_000,
  model: "google/gemini-3.8-flash",
  backend: "google-vertex",
  apiKey: "unit-test-key",
  baseUrl: "https://openrouter.ai/api/v1",
  maxOutputTokens: 2048,
  maxItems: 2,
  onBilled: vi.fn(),
};

const segments = [
  { url: "https://media.example/0.mp3", ledgerType: "audio/mpeg", sizeBytes: 3, startUs: "-500000", endUs: "300000000" },
  { url: "https://media.example/1.mp3", ledgerType: "audio/mpeg", sizeBytes: 2, startUs: "300000000", endUs: "600000000" },
  { url: "https://media.example/2.mp3", ledgerType: "audio/mpeg", sizeBytes: 2, startUs: "600000000", endUs: "900000000" },
  { url: "https://media.example/3.mp3", ledgerType: "audio/mpeg", sizeBytes: 1, startUs: "900000000", endUs: "1200000000" },
];

beforeEach(() => {
  understandMediaAtMock.mockReset();
  understandMediaMock.mockReset();
});

describe("understandMediaInBatches", () => {
  it("understands several consecutive segments in each API call and returns batch results in order", async () => {
    understandMediaAtMock
      .mockResolvedValueOnce({ text: "First interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] })
      .mockResolvedValueOnce({ text: "Second interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] });

    const answer = await understandMediaInBatches(request, segments);

    expect(understandMediaAtMock).toHaveBeenCalledTimes(2);
    expect(understandMediaAtMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      maxBytes: 5,
      items: segments.slice(0, 2).map(({ url, ledgerType }) => ({ url, ledgerType })),
      question: expect.stringContaining("item 1: [-00:00:00.500000, 00:05:00.000000); item 2: [00:05:00.000000, 00:10:00.000000)"),
    }));
    expect(understandMediaAtMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      maxBytes: 5,
      items: segments.slice(2).map(({ url, ledgerType }) => ({ url, ledgerType })),
      question: expect.stringContaining("item 1: [00:10:00.000000, 00:15:00.000000); item 2: [00:15:00.000000, 00:20:00.000000)"),
    }));
    for (const [asked] of understandMediaAtMock.mock.calls as [{ question: string }][]) {
      expect(asked.question).toContain("Question: Describe the recording.");
    }
    expect(answer).toEqual({
      // The label the user reads: digits only, whole seconds, in any interface language (inner#2457).
      text: "[00:00–10:00]\nFirst interval.\n\n[10:00–20:00]\nSecond interval.",
      finishReason: "stop",
      kind: "audio",
      kinds: ["audio", "audio", "audio", "audio"],
    });
  });

  it("inner#2457: labels an interval past an hour with its hours, in whole seconds", async () => {
    understandMediaAtMock.mockResolvedValueOnce({ text: "Late.", finishReason: "stop", kind: "audio", kinds: ["audio"] });

    const answer = await understandMediaInBatches(request, [
      { url: "https://media.example/late.mp3", ledgerType: "audio/mpeg", sizeBytes: 1, startUs: "3599400000", endUs: "3723999999" },
    ]);

    expect(answer.text).toBe("[59:59–1:02:03]\nLate.");
  });

  it("stops after the first failed batch and propagates its failure", async () => {
    const failure = new Error("The second batch was refused.");
    understandMediaAtMock.mockResolvedValueOnce({
      text: "First interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"],
    }).mockRejectedValueOnce(failure);

    const thrown = await understandMediaInBatches(request, segments).then(() => null, (err: unknown) => err);
    if (!(thrown instanceof LongMediaBatchFailureError)) throw new Error("The batch failure lost its interval state.");
    expect(thrown.completedIntervals).toEqual([{ startUs: "-500000", endUs: "600000000" }]);
    expect(thrown.failedInterval).toEqual({ startUs: "600000000", endUs: "1200000000" });
    expect(thrown.cause).toBe(failure);
    expect(thrown.message).toContain("Completed intervals: [-00:00:00.500000, 00:10:00.000000)");
    expect(thrown.message).toContain("Failed interval: [00:10:00.000000, 00:20:00.000000)");
    expect(thrown.message).not.toContain("First interval.");
    expect(understandMediaAtMock).toHaveBeenCalledTimes(2);
  });

  it("reuses persisted answers but does not retry an unknown later batch", async () => {
    const states = new Map<string, {
      kind: "sending" | "unknown" | "ready";
      answer?: { text: string; kind: "audio"; kinds: Array<"audio"> };
    }>();
    const checkpoint = {
      begin: vi.fn(async (key: string) => {
        const current = states.get(key);
        if (current?.kind === "ready") return { kind: "ready" as const, answer: current.answer! };
        if (current?.kind === "unknown") return { kind: "unknown" as const };
        if (current?.kind === "sending") {
          states.set(key, { kind: "unknown" });
          return { kind: "unknown" as const };
        }
        states.set(key, { kind: "sending" });
        return { kind: "prepared" as const, attemptId: key };
      }),
      markSending: vi.fn(async () => undefined),
      saveAttempt: vi.fn(async (key: string, _inputDigest: string, _attemptId: string, answer: { text: string; kind: "audio"; kinds: Array<"audio"> }) => {
        states.set(key, { kind: "ready", answer });
      }),
      markUnknown: vi.fn(async (key: string) => {
        states.set(key, { kind: "unknown" });
      }),
    };
    understandMediaAtMock.mockResolvedValueOnce({
      text: "First interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"],
    }).mockRejectedValueOnce(new Error("The second batch was refused."));

    await expect(understandMediaInBatches({ ...request, checkpoint }, segments)).rejects.toThrow();
    understandMediaAtMock.mockClear();
    await expect(understandMediaInBatches({ ...request, checkpoint }, segments)).rejects.toMatchObject({
      completedIntervals: [{ startUs: "-500000", endUs: "600000000" }],
      failedInterval: { startUs: "600000000", endUs: "1200000000" },
    });

    expect(understandMediaAtMock).not.toHaveBeenCalled();
  });

  it("does not resend a batch when its prior model response was not durably saved", async () => {
    let attemptState: "pending" | "sending" | "unknown" = "pending";
    const checkpoint = {
      begin: vi.fn(async () => {
        if (attemptState === "pending") {
          attemptState = "sending";
          return { kind: "prepared" as const, attemptId: "attempt-1" };
        }
        if (attemptState === "sending") {
          attemptState = "unknown";
          return { kind: "unknown" as const };
        }
        return { kind: "unknown" as const };
      }),
      markSending: vi.fn(async () => undefined),
      saveAttempt: vi.fn(async () => {
        throw new Error("The answer checkpoint could not be committed.");
      }),
      markUnknown: vi.fn(async () => {
        attemptState = "unknown";
      }),
    };
    understandMediaAtMock.mockResolvedValueOnce({
      text: "The model answered before persistence failed.",
      finishReason: "stop",
      kind: "audio",
      kinds: ["audio", "audio"],
    });

    await expect(understandMediaInBatches({ ...request, checkpoint }, segments))
      .rejects.toMatchObject({ failedInterval: { startUs: "-500000", endUs: "600000000" } });
    await expect(understandMediaInBatches({ ...request, checkpoint }, segments))
      .rejects.toMatchObject({ failedInterval: { startUs: "-500000", endUs: "600000000" } });

    expect(checkpoint.begin).toHaveBeenCalledTimes(2);
    expect(understandMediaAtMock).toHaveBeenCalledTimes(1);
  });

  it("never resends an unknown batch across repeated retries", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 8 }), async (retryCount) => {
      understandMediaAtMock.mockReset().mockResolvedValueOnce({
        text: "The model answered before persistence failed.",
        finishReason: "stop",
        kind: "audio",
        kinds: ["audio", "audio"],
      });
      let state: "pending" | "sending" | "unknown" = "pending";
      const checkpoint = {
        begin: vi.fn(async () => {
          if (state === "pending") {
            state = "sending";
            return { kind: "prepared" as const, attemptId: "attempt-1" };
          }
          return { kind: "unknown" as const };
        }),
        markSending: vi.fn(async () => undefined),
        saveAttempt: vi.fn(async () => {
          throw new Error("The answer checkpoint could not be committed.");
        }),
        markUnknown: vi.fn(async () => {
          state = "unknown";
        }),
      };

      await expect(understandMediaInBatches({ ...request, checkpoint }, segments)).rejects.toThrow();
      for (let retry = 0; retry < retryCount; retry += 1) {
        await expect(understandMediaInBatches({ ...request, checkpoint }, segments)).rejects.toMatchObject({
          failedInterval: { startUs: "-500000", endUs: "600000000" },
        });
      }

      expect(understandMediaAtMock).toHaveBeenCalledTimes(1);
    }), { numRuns: 20 });
  });

  it("does not return partial text when a required batch stops before completion", async () => {
    understandMediaAtMock
      .mockResolvedValueOnce({ text: "First interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] })
      .mockResolvedValueOnce({ text: "Second interval is partial.", finishReason: "length", kind: "audio", kinds: ["audio", "audio"] });

    await expect(understandMediaInBatches(request, segments)).rejects.toMatchObject({
      completedIntervals: [{ startUs: "-500000", endUs: "600000000" }],
      failedInterval: { startUs: "600000000", endUs: "1200000000" },
      cause: expect.objectContaining({ message: "Long-media call stopped before completion (length)." }),
    });

    expect(understandMediaAtMock).toHaveBeenCalledTimes(2);
  });

  it("names the model and the upstream of a batch the model stopped", async () => {
    understandMediaAtMock.mockImplementationOnce(async ({ onBilled }: typeof request) => {
      onBilled({ state: "missing", reason: "no cost" }, "orime");
      return { text: "The", finishReason: "length", kind: "audio", kinds: ["audio", "audio"] };
    });

    const thrown = await understandMediaInBatches(request, segments).catch((err: unknown) => err);

    expect(failedCallOf(thrown)).toEqual({ model: request.model, upstream: "orime" });
  });

  it("rejects an empty segment list before calling the model", async () => {
    await expect(understandMediaInBatches(request, [])).rejects.toThrow(RangeError);
    expect(understandMediaAtMock).not.toHaveBeenCalled();
  });
});

// inner#2234: a user asks for one thing about the whole file, so a file read in several batches comes back as one answer.
describe("understandMediaInBatches asked for one answer", () => {
  const one = { ...request, oneAnswer: true };
  const ACCOUNT: KeySet = { owner: "account", keyOf: () => "sk-or-v1-acct" };

  /**
   * Answer both batches.
   */
  function bothBatchesAnswer(): void {
    understandMediaAtMock
      .mockResolvedValueOnce({ text: "First interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] })
      .mockResolvedValueOnce({ text: "Second interval.", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] });
  }

  /**
   * A checkpoint that keeps every step's answer, as the operation's rows do.
   * @returns The checkpoint and the keys of the steps it saved, in order.
   */
  function keepingCheckpoint(): { checkpoint: LongMediaBatchCheckpoint; saved: string[] } {
    const answers = new Map<string, Extract<LongMediaBatchStart, { kind: "ready" }>["answer"]>();
    const saved: string[] = [];
    return {
      saved,
      checkpoint: {
        begin: async (key) => {
          const answer = answers.get(key);
          return answer === undefined ? { kind: "prepared", attemptId: key } : { kind: "ready", answer };
        },
        markSending: async () => undefined,
        saveAttempt: async (key, _digest, _attempt, answer) => {
          answers.set(key, answer);
          saved.push(key);
        },
        markUnknown: async () => undefined,
      },
    };
  }

  it("asks once more with the question and every batch's answer, and returns that one answer", async () => {
    bothBatchesAnswer();
    const cost = { state: "known", usd: 0.002, source: "reported" };
    understandMediaMock.mockImplementationOnce(async ({ onBilled }: typeof request) => {
      onBilled(cost, "orime");
      return { text: "The whole recording.", finishReason: "stop" };
    });
    const onBilled = vi.fn();

    const answer = await understandMediaInBatches({ ...one, keys: ACCOUNT, onBilled }, segments);

    expect(answer).toEqual({
      text: "The whole recording.",
      finishReason: "stop",
      kind: "audio",
      kinds: ["audio", "audio", "audio", "audio"],
    });
    expect(understandMediaMock).toHaveBeenCalledTimes(1);
    const [asked] = understandMediaMock.mock.calls[0] as [{ question: string; media: unknown[] }];
    expect(asked).toMatchObject({ media: [], model: request.model, maxOutputTokens: request.maxOutputTokens, timeoutMs: request.timeoutMs, keys: ACCOUNT });
    expect(onBilled.mock.calls).toEqual([[cost, "orime"]]);
    expect(asked.question).toContain("Request: Describe the recording.");
    expect(asked.question).toContain("[00:00–10:00]\nFirst interval.\n\n[10:00–20:00]\nSecond interval.");
  });

  it("sends the batches' answers as the model wrote them, and the user's request cleaned", async () => {
    understandMediaAtMock
      .mockResolvedValueOnce({ text: '<nav class="top">Home</nav>', finishReason: "stop", kind: "video", kinds: ["video"] })
      .mockResolvedValueOnce({ text: "def f(x):\n    return List<String>", finishReason: "stop", kind: "video", kinds: ["video"] });
    understandMediaMock.mockResolvedValueOnce({ text: "Both.", finishReason: "stop" });

    await understandMediaInBatches({ ...one, question: "<p>Write out the code.</p>" }, segments);

    const [asked] = understandMediaMock.mock.calls[0] as [{ question: string }];
    expect(asked.question).toContain("Request: Write out the code.\n");
    expect(asked.question).toContain('[00:00\u201310:00]\n<nav class="top">Home</nav>\n\n[10:00\u201320:00]\ndef f(x):\n    return List<String>');
  });

  it("asks nothing more when no batch answered anything", async () => {
    understandMediaAtMock.mockResolvedValue({ text: "", finishReason: "stop", kind: "audio", kinds: ["audio", "audio"] });

    expect(await understandMediaInBatches(one, segments)).toMatchObject({ text: "", finishReason: "stop" });
    expect(understandMediaMock).not.toHaveBeenCalled();
  });

  it("returns a single batch's answer as it is, with no label and no second call", async () => {
    understandMediaAtMock.mockResolvedValueOnce({ text: "Short clip.", finishReason: "stop", kind: "video", kinds: ["video"] });

    const answer = await understandMediaInBatches(one, segments.slice(0, 1));

    expect(answer.text).toBe("Short clip.");
    expect(understandMediaMock).not.toHaveBeenCalled();
  });

  it.each([
    ["does not fit", { text: "The whole rec", finishReason: "length" }],
    ["is empty", { text: "", finishReason: "stop" }],
  ])("returns the batches' answers in time order when the one answer %s, and keeps none as the merge's", async (_when, merged) => {
    const { checkpoint } = keepingCheckpoint();
    bothBatchesAnswer();
    understandMediaMock.mockResolvedValueOnce(merged);

    const answer = await understandMediaInBatches({ ...one, checkpoint }, segments);
    const again = await understandMediaInBatches({ ...one, checkpoint }, segments);

    expect(await checkpoint.begin("merge", "", { startUs: "0", endUs: "1" })).toMatchObject({ kind: "ready", answer: { text: "" } });
    expect(again).toEqual(answer);
    expect(understandMediaMock).toHaveBeenCalledTimes(1);

    expect(answer).toMatchObject({
      text: "[00:00–10:00]\nFirst interval.\n\n[10:00–20:00]\nSecond interval.",
      finishReason: "stop",
    });
  });

  it.each([
    ["the call fails", (): unknown => understandMediaMock.mockRejectedValueOnce(new Error("The service is down.")), "The service is down."],
    ["the filter stops it", (): unknown => understandMediaMock.mockResolvedValueOnce({ text: "The", finishReason: "content-filter" }), "Long-media call stopped before completion (content-filter)."],
  ])("says the merge failed, not a batch, when %s", async (_when, arrange, message) => {
    bothBatchesAnswer();
    arrange();

    const thrown = await understandMediaInBatches(one, segments).then(() => null, (err: unknown) => err);

    expect(thrown).toBeInstanceOf(LongMediaBatchFailureError);
    expect(thrown).toMatchObject({
      completedIntervals: [{ startUs: "-500000", endUs: "600000000" }, { startUs: "600000000", endUs: "1200000000" }],
      failedInterval: undefined,
      message: "Long-media merge failed. Completed intervals: [-00:00:00.500000, 00:10:00.000000), [00:10:00.000000, 00:20:00.000000).",
      cause: expect.objectContaining({ message }),
    });
  });

  it("names the model and the upstream of a merge the filter stopped", async () => {
    bothBatchesAnswer();
    understandMediaMock.mockImplementationOnce(async ({ onBilled }: typeof request) => {
      onBilled({ state: "missing", reason: "no cost" }, "orime");
      return { text: "The", finishReason: "content-filter" };
    });

    const thrown = await understandMediaInBatches(one, segments).catch((err: unknown) => err);

    expect(failedCallOf(thrown)).toEqual({ model: request.model, upstream: "orime" });
  });

  it("keeps the one answer as its own step, so a rerun asks nothing again", async () => {
    const { checkpoint, saved } = keepingCheckpoint();
    bothBatchesAnswer();
    understandMediaMock.mockResolvedValueOnce({ text: "The whole recording.", finishReason: "stop" });

    const first = await understandMediaInBatches({ ...one, checkpoint }, segments);
    const again = await understandMediaInBatches({ ...one, checkpoint }, segments);

    expect(again).toEqual(first);
    expect(saved).toEqual(["0:-500000:600000000", "1:600000000:1200000000", "merge"]);
    expect(understandMediaAtMock).toHaveBeenCalledTimes(2);
    expect(understandMediaMock).toHaveBeenCalledTimes(1);
  });

  it("asks for the one answer after a run that ended once its batches were answered", async () => {
    const { checkpoint } = keepingCheckpoint();
    bothBatchesAnswer();
    await understandMediaInBatches({ ...request, checkpoint }, segments);
    understandMediaAtMock.mockClear();
    understandMediaMock.mockResolvedValueOnce({ text: "The whole recording.", finishReason: "stop" });

    const answer = await understandMediaInBatches({ ...one, checkpoint }, segments);

    expect(answer.text).toBe("The whole recording.");
    expect(understandMediaAtMock).not.toHaveBeenCalled();
  });

  it("gives every batch's answer to the one answer, in time order, however many there are", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 12 }), async (count) => {
      understandMediaAtMock.mockReset();
      understandMediaMock.mockReset().mockResolvedValueOnce({ text: "One.", finishReason: "stop" });
      for (let index = 0; index < count; index += 1) {
        understandMediaAtMock.mockResolvedValueOnce({ text: `Answer ${index}.`, finishReason: "stop", kind: "audio", kinds: ["audio"] });
      }
      const long = Array.from({ length: count }, (_, index) => ({
        url: `https://media.example/${index}.mp3`, ledgerType: "audio/mpeg", sizeBytes: 5,
        startUs: String(index * 60_000_000), endUs: String((index + 1) * 60_000_000),
      }));

      await understandMediaInBatches(one, long);

      const [{ question }] = understandMediaMock.mock.calls[0] as [{ question: string }];
      const places = long.map((_, index) => question.indexOf(`Answer ${index}.`));
      expect(places.every((at) => at >= 0)).toBe(true);
      expect(places).toEqual([...places].sort((a, b) => a - b));
    }), { numRuns: 20 });
  });
});
