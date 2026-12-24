// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The completion-message contract (inner#2072 design 4.1, 4.2).
 *
 * The ingest Worker writes these bodies into a `CompletionOutbox` Durable
 * Object; the worker service's pull loop and each server process's inbox loop
 * pull them back and read them with the same schema. Both sides import it from
 * here, so a drift between writer and reader cannot happen.
 */
import { describe, expect, it } from "vitest";

import {
  COMPLETION_KINDS,
  COMPLETION_STATUSES,
  SHARED_COMPLETION_OUTBOX,
  completionAckRequestSchema,
  completionMessageSchema,
  completionOutboxName,
  completionPullRequestSchema,
  completionPullResponseSchema,
  completionWaiterSchema,
  storageReportSchema,
} from "@shared/upload/completion.js";
import * as completion from "@shared/upload/completion.js";

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const STORAGE_KEY = "1756555200000_0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f.png";
const TASK_ID = "0198f0c2-aaaa-7c3d-8e4f-5a6b7c8d9e01";

const report = {
  storageKey: STORAGE_KEY,
  sha256: "a".repeat(64),
  sizeBytes: 2048,
  contentType: "image/png",
  width: 640,
  height: 480,
  durationSeconds: null,
  cover: null,
  upright: null,
};

const queueWaiter = { queue: "tasks", jobId: "42" };

describe("COMPLETION_KINDS / COMPLETION_STATUSES", () => {
  it("names one kind per source that writes a completion message", () => {
    expect([...COMPLETION_KINDS].sort()).toEqual(
      [
        "mini_tool",
        "web_animation",
        "long_media",
        "media_read",
        "page_read",
        "upload_finished",
        "upload_media",
        "fetch_finished",
        "peaks_ready",
        "asset_media",
      ].sort(),
    );
  });

  it("names the design's result statuses plus progress for non-terminal changes", () => {
    expect([...COMPLETION_STATUSES].sort()).toEqual(
      [
        "done",
        "failed",
        "cancelled",
        "expired",
        "stopped",
        "refused",
        "progress",
      ].sort(),
    );
  });
});

describe("completionWaiterSchema", () => {
  it("accepts a queue waiter {queue, jobId}", () => {
    expect(completionWaiterSchema.parse(queueWaiter)).toEqual(queueWaiter);
  });

  it("accepts an inbox waiter {inbox, key}", () => {
    const waiter = { inbox: INBOX, key: "turn-1:read-3" };
    expect(completionWaiterSchema.parse(waiter)).toEqual(waiter);
  });

  it("rejects a waiter that mixes a queue and an inbox", () => {
    const result = completionWaiterSchema.safeParse({ ...queueWaiter, inbox: INBOX, key: "k" });
    expect(result.success).toBe(false);
  });

  it("rejects a queue waiter without a jobId", () => {
    expect(completionWaiterSchema.safeParse({ queue: "tasks" }).success).toBe(false);
  });

  it("rejects an inbox that is not a process uuid, since it names a Durable Object", () => {
    expect(completionWaiterSchema.safeParse({ inbox: "../completions", key: "k" }).success).toBe(false);
  });
});

describe("completionOutboxName", () => {
  it("routes a message with no waiter to the shared outbox", () => {
    expect(completionOutboxName(undefined)).toBe("completions");
    expect(SHARED_COMPLETION_OUTBOX).toBe("completions");
  });

  it("routes a queue waiter to the shared outbox", () => {
    expect(completionOutboxName(queueWaiter)).toBe("completions");
  });

  it("routes an inbox waiter to that server process's inbox", () => {
    expect(completionOutboxName({ inbox: INBOX, key: "k" })).toBe(`completions:server:${INBOX}`);
  });
});

describe("storageReportSchema", () => {
  it("keeps the storage key beside the Worker's measurements", () => {
    expect(storageReportSchema.parse(report)).toMatchObject({
      storageKey: STORAGE_KEY,
      sha256: "a".repeat(64),
      sizeBytes: 2048,
      contentType: "image/png",
    });
  });

  it("rejects a report whose hash is not 64 hex characters", () => {
    expect(storageReportSchema.safeParse({ ...report, sha256: "xyz" }).success).toBe(false);
  });
});

describe("completionMessageSchema: container kinds", () => {
  it("reads a mini-tool done message with its waiter, object id and source", () => {
    const body = {
      kind: "mini_tool",
      waiter: queueWaiter,
      objectId: TASK_ID,
      source: "do:abc",
      status: "done",
    };
    expect(completionMessageSchema.parse(body)).toEqual(body);
  });

  it("keeps the reason of a failed message", () => {
    const body = {
      kind: "long_media",
      waiter: queueWaiter,
      objectId: "op-1",
      source: "do:lm",
      status: "failed",
      reason: "probe_failed",
    };
    expect(completionMessageSchema.parse(body)).toMatchObject({ reason: "probe_failed" });
  });

  it("reads a non-terminal progress message from the web-animation DO", () => {
    const body = {
      kind: "web_animation",
      waiter: { queue: "timeline", jobId: "exec-1" },
      objectId: "exec-1",
      source: "do:wa",
      status: "progress",
    };
    expect(completionMessageSchema.safeParse(body).success).toBe(true);
  });

  it("reads a page-read message addressed to a server inbox", () => {
    const body = {
      kind: "page_read",
      waiter: { inbox: INBOX, key: "turn-1:page-1" },
      objectId: "req-1",
      source: "do:reader:req-1",
      status: "cancelled",
    };
    expect(completionMessageSchema.safeParse(body).success).toBe(true);
  });

  it("rejects a container message with no waiter, since every container submission carries one", () => {
    const body = { kind: "mini_tool", objectId: TASK_ID, source: "do:abc", status: "done" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });

  it("rejects an unknown kind", () => {
    const body = { kind: "teleport", waiter: queueWaiter, objectId: "x", source: "s", status: "done" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });

  it("rejects an unknown status", () => {
    const body = { kind: "mini_tool", waiter: queueWaiter, objectId: "x", source: "s", status: "maybe" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });
});

describe("completionMessageSchema: peaks ready", () => {
  // A pk_ instance writes it once the waveform stands beside the audio (design
  // 4.1, 4.6, item 16): nobody waits on it, and the pull loop finds the asset
  // rows by the storage key it carries.
  const AUDIO_KEY = "audio/2026-11-19/1_0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f.mp3";
  const PEAKS_READY = {
    kind: "peaks_ready",
    objectId: AUDIO_KEY,
    source: "pk_0123456789abcdef0123456789abcdef01234567",
    status: "done",
  };

  it("reads a peaks-ready message with no waiter, keeping the audio's storage key", () => {
    // toEqual: no waiter is added, so it goes to the shared outbox.
    expect(completionMessageSchema.parse(PEAKS_READY)).toEqual(PEAKS_READY);
  });

});

describe("completionMessageSchema: a later media read (inner#2379)", () => {
  // An md_ instance writes it once the container answered a read our worker
  // asked for again: the rows under the key take the type, the numbers and the
  // cover it carries. Nobody waits on it.
  const ASSET_MEDIA = {
    kind: "asset_media",
    objectId: "video/2026-12-22/1_a.mp4",
    source: "md_0123456789abcdef0123456789abcdef01234567",
    status: "done",
    contentType: "video/mp4",
    media: { width: 1920, height: 1080, durationSeconds: 12.5 },
    cover: {
      storageKey: "video/2026-12-22/1_a_cover.png",
      sha256: "b".repeat(64),
      sizeBytes: 512,
      contentType: "image/png",
      width: 1280,
      height: 720,
    },
  };

  it("reads the type, the numbers and the cover, with no waiter", () => {
    expect(completionMessageSchema.parse(ASSET_MEDIA)).toEqual(ASSET_MEDIA);
  });

  it("reads one that found nothing in the file, which settles the read", () => {
    const nothing = { ...ASSET_MEDIA, media: { width: null, height: null, durationSeconds: null }, cover: null };
    expect(completionMessageSchema.parse(nothing)).toEqual(nothing);
  });

  it("keeps that the cover was missed, which leaves the read owed", () => {
    const missed = { ...ASSET_MEDIA, cover: null, coverMissed: true };
    expect(completionMessageSchema.parse(missed)).toEqual(missed);
  });

  // An animated WebP probes 0 by 0. A number the ledger cannot hold is no
  // number, as in an upload's report, so the message still settles the read.
  it.each([
    ["a size of 0 by 0", { width: 0, height: 0, durationSeconds: 0 }],
    ["numbers past their columns", { width: 2_147_483_648, height: 2_147_483_648, durationSeconds: 1_000_000_000 }],
  ])("reads %s as no number, in both messages that carry numbers", (_what, media) => {
    const none = { width: null, height: null, durationSeconds: null };
    expect(completionMessageSchema.parse({ ...ASSET_MEDIA, media })).toMatchObject({ media: none });
    expect(completionMessageSchema.parse({ kind: "upload_media", objectId: STORAGE_KEY, source: "up_x", status: "done", report, media }))
      .toMatchObject({ media: none });
  });
});

describe("storageReportSchema: whether the media was read (inner#2379)", () => {
  it.each(["read", "failed"])("keeps mediaRead %s", (mediaRead) => {
    expect(storageReportSchema.parse({ ...report, mediaRead })).toMatchObject({ mediaRead });
  });

  it("adds nothing for a report that does not say", () => {
    expect(storageReportSchema.parse(report)).not.toHaveProperty("mediaRead");
  });
});

describe("completionMessageSchema: upload and fetch kinds", () => {
  it("reads an upload-finished done message with no waiter and its storage report", () => {
    const body = {
      kind: "upload_finished",
      objectId: STORAGE_KEY,
      source: "up_0123456789abcdef0123456789abcdef01234567",
      status: "done",
      report,
    };
    expect(completionMessageSchema.parse(body)).toMatchObject({ report: { storageKey: STORAGE_KEY } });
  });

  it("rejects an upload-finished done message with no storage report", () => {
    const body = { kind: "upload_finished", objectId: STORAGE_KEY, source: "up_x", status: "done" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });

  it("rejects a refused fetch-finished message that names no reason", () => {
    const body = { kind: "fetch_finished", objectId: STORAGE_KEY, source: "ft_x", status: "refused" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });

  it("reads a refused fetch-finished message for an Agent inbox with its reason", () => {
    const body = {
      kind: "fetch_finished",
      waiter: { inbox: INBOX, key: "turn-2:save-1" },
      objectId: STORAGE_KEY,
      source: "ft_x",
      status: "refused",
      reason: "unsupported_type",
    };
    expect(completionMessageSchema.parse(body)).toMatchObject({ reason: "unsupported_type" });
  });

  it("reads an upload media-info message carrying the report and the media numbers", () => {
    const body = {
      kind: "upload_media",
      objectId: STORAGE_KEY,
      source: "up_x",
      status: "done",
      report,
      media: { width: 640, height: 480, durationSeconds: null },
    };
    expect(completionMessageSchema.parse(body)).toMatchObject({
      report: { storageKey: STORAGE_KEY },
      media: { width: 640, height: 480, durationSeconds: null },
    });
  });

  it("rejects an upload media-info message without the media numbers", () => {
    const body = { kind: "upload_media", objectId: STORAGE_KEY, source: "up_x", status: "done", report };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });
});

// inner#2048 (ingest completion design 4.15, F15): a pull that lands on a planned tool's model step carries
// `stepOutput: { kind, taskId, stepId }` in its request and back in its fetch_finished message: `derived` for an
// intermediate object pinned on the run, `staged` for a removal's product staged on its generate step.
describe("stepOutput: the model step a pulled link lands on", () => {
  const STEP_OUTPUT = { kind: "derived", taskId: TASK_ID, stepId: "0198f0c2-bbbb-7c3d-8e4f-5a6b7c8d9e02" };
  const FETCHED = { kind: "fetch_finished", waiter: { queue: "tasks", jobId: TASK_ID }, objectId: STORAGE_KEY, source: "ft_x", status: "done", report };

  /**
   * The schema of `stepOutput`, read by name so this file compiles before it exists.
   * @returns It.
   */
  function stepOutputSchema(): { safeParse: (value: unknown) => { success: boolean; data?: unknown } } {
    const schema = (completion as unknown as Record<string, unknown>).modelStepOutputSchema;
    expect(schema, "modelStepOutputSchema is exported").toBeDefined();
    return schema as { safeParse: (value: unknown) => { success: boolean; data?: unknown } };
  }

  it.each(["derived", "staged"])("accepts the %s kind with uuid task and step ids", (kind) => {
    expect(stepOutputSchema().safeParse({ ...STEP_OUTPUT, kind })).toEqual({ success: true, data: { ...STEP_OUTPUT, kind } });
  });

  it.each([
    ["another kind", { ...STEP_OUTPUT, kind: "registered" }],
    ["no kind", { taskId: STEP_OUTPUT.taskId, stepId: STEP_OUTPUT.stepId }],
    ["a task id that is not a uuid", { ...STEP_OUTPUT, taskId: "task-1" }],
    ["a step id that is not a uuid", { ...STEP_OUTPUT, stepId: "generate:0" }],
    ["an extra field", { ...STEP_OUTPUT, landing: "derived" }],
  ])("rejects %s", (_label, value) => {
    expect(stepOutputSchema().safeParse(value).success).toBe(false);
  });

  it.each(["derived", "staged"])("reads a fetch-finished done message carrying a %s stepOutput back unchanged", (kind) => {
    const body = { ...FETCHED, stepOutput: { ...STEP_OUTPUT, kind } };
    expect(completionMessageSchema.parse(body)).toMatchObject({ stepOutput: { ...STEP_OUTPUT, kind } });
  });

  it("keeps the stepOutput of a refused fetch-finished message, so the pull loop can fail that step", () => {
    const { report: _report, ...rest } = FETCHED;
    const body = { ...rest, status: "refused", reason: "source_unreachable", stepOutput: STEP_OUTPUT };
    expect(completionMessageSchema.parse(body)).toMatchObject({ status: "refused", stepOutput: STEP_OUTPUT });
  });

  it("reads a fetch-finished message without stepOutput as before, with none added", () => {
    expect(completionMessageSchema.parse(FETCHED)).not.toHaveProperty("stepOutput");
  });

  it.each([
    ["another kind", { ...STEP_OUTPUT, kind: "registered" }],
    ["a task id that is not a uuid", { ...STEP_OUTPUT, taskId: "task-1" }],
    ["a step id that is not a uuid", { ...STEP_OUTPUT, stepId: "generate:0" }],
  ])("rejects a fetch-finished message whose stepOutput has %s", (_label, stepOutput) => {
    expect(completionMessageSchema.safeParse({ ...FETCHED, stepOutput }).success).toBe(false);
  });

  it("does not read stepOutput on an upload-finished message: only a fetch lands on a model step", () => {
    const body = { ...FETCHED, kind: "upload_finished", source: "up_x", stepOutput: STEP_OUTPUT };
    const parsed = completionMessageSchema.safeParse(body);
    expect(parsed.success && "stepOutput" in parsed.data).toBe(false);
  });

  it("exports the stepOutput schema from @breatic/shared", async () => {
    const entry: Record<string, unknown> = await import("@shared/index.js");
    expect(entry.modelStepOutputSchema).toBeDefined();
  });
});

describe("completionPullRequestSchema", () => {
  const pull = { outbox: "completions", batch_size: 10, visibility_timeout_ms: 60_000, wait_ms: 20_000 };

  it("accepts a pull of the shared outbox", () => {
    expect(completionPullRequestSchema.parse(pull)).toEqual(pull);
  });

  it("accepts a pull of a server inbox", () => {
    const body = { ...pull, outbox: `completions:server:${INBOX}` };
    expect(completionPullRequestSchema.parse(body)).toEqual(body);
  });

  it("rejects an outbox name outside the two forms", () => {
    expect(completionPullRequestSchema.safeParse({ ...pull, outbox: "completions:other" }).success).toBe(false);
    expect(completionPullRequestSchema.safeParse({ ...pull, outbox: "anything" }).success).toBe(false);
  });

  it("rejects a batch size outside 1..100, as Cloudflare Queues pull does", () => {
    expect(completionPullRequestSchema.safeParse({ ...pull, batch_size: 0 }).success).toBe(false);
    expect(completionPullRequestSchema.safeParse({ ...pull, batch_size: 101 }).success).toBe(false);
  });

  it("rejects a negative wait", () => {
    expect(completionPullRequestSchema.safeParse({ ...pull, wait_ms: -1 }).success).toBe(false);
  });

  it("rejects a pull with no visibility timeout", () => {
    const { visibility_timeout_ms: _dropped, ...body } = pull;
    expect(completionPullRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe("completionPullResponseSchema", () => {
  it("reads leased messages with their lease id and attempts", () => {
    const answer = {
      messages: [
        { lease_id: "l-1", id: "7", timestamp_ms: 1_763_500_000_000, attempts: 2, body: { kind: "mini_tool", waiter: queueWaiter, objectId: TASK_ID, source: "do:abc", status: "done" } },
      ],
    };
    expect(completionPullResponseSchema.parse(answer)).toEqual(answer);
  });

  it("keeps an unreadable body as it came, so the loop can still acknowledge it", () => {
    const answer = {
      messages: [{ lease_id: "l-2", id: "8", timestamp_ms: 1, attempts: 1, body: { nonsense: true } }],
    };
    expect(completionPullResponseSchema.parse(answer).messages[0]?.body).toEqual({ nonsense: true });
  });

  it("rejects a leased message without a lease id", () => {
    const answer = { messages: [{ id: "9", timestamp_ms: 1, attempts: 1, body: {} }] };
    expect(completionPullResponseSchema.safeParse(answer).success).toBe(false);
  });
});

describe("completionAckRequestSchema", () => {
  it("accepts acks and retries with a delay", () => {
    const body = {
      outbox: "completions",
      acks: [{ lease_id: "l-1" }],
      retries: [{ lease_id: "l-2", delay_ms: 5_000 }],
    };
    expect(completionAckRequestSchema.parse(body)).toEqual(body);
  });

  it("accepts empty acks and retries", () => {
    const body = { outbox: `completions:server:${INBOX}`, acks: [], retries: [] };
    expect(completionAckRequestSchema.parse(body)).toEqual(body);
  });

  it("rejects a retry without a delay", () => {
    const body = { outbox: "completions", acks: [], retries: [{ lease_id: "l-2" }] };
    expect(completionAckRequestSchema.safeParse(body).success).toBe(false);
  });

  it("rejects a negative retry delay", () => {
    const body = { outbox: "completions", acks: [], retries: [{ lease_id: "l-2", delay_ms: -1 }] };
    expect(completionAckRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe("package entry", () => {
  it("exports the completion contract from @breatic/shared", async () => {
    const entry: Record<string, unknown> = await import("@shared/index.js");
    for (const name of [
      "COMPLETION_KINDS",
      "COMPLETION_STATUSES",
      "SHARED_COMPLETION_OUTBOX",
      "completionAckRequestSchema",
      "completionMessageSchema",
      "completionOutboxName",
      "completionPullRequestSchema",
      "completionPullResponseSchema",
      "completionWaiterSchema",
      "storageReportSchema",
    ]) {
      expect(entry[name], name).toBeDefined();
    }
  });
});
