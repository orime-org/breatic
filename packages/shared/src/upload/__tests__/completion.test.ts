// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The completion-message contract (#1532 design 4.1, 4.2).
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

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const STORAGE_KEY = "1756555200000_0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f.png";
const TASK_ID = "0198f0c2-aaaa-7c3d-8e4f-5a6b7c8d9e01";
const AI_SOURCE = "ai_ba7816bf8f01cfea414140de5dae2223b00361a3";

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

/** An AIGC result body as the ai_ instance writes it (design 4.1, 4.9). */
function aigcResult(): Record<string, unknown> {
  return {
    kind: "aigc_result",
    waiter: queueWaiter,
    objectId: TASK_ID,
    source: AI_SOURCE,
    status: "done",
    outputs: [report],
    costs: [{ state: "known", usd: 0.04, source: "reported" }],
    passedOverCosts: [],
    pending: [{ state: "pending", lookup: { upstream: "fal", requestId: "r1" } }],
    servedBy: "fal",
    notice: "rig_failed",
    upstreamMessage: "ok",
    clones: [{ upstream: "fal", voiceId: "v1" }],
    retiredClones: [{ upstream: "fal", voiceId: "v0" }],
    warnings: ["trimmed extra outputs"],
  };
}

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
        "aigc_result",
        "aigc_cost",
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
        "instance_error",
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

describe("completionMessageSchema: AIGC kinds", () => {
  it("carries every provider field of a result message through unchanged", () => {
    const body = aigcResult();
    expect(completionMessageSchema.parse(body)).toMatchObject({
      outputs: [{ storageKey: STORAGE_KEY }],
      costs: body.costs,
      passedOverCosts: [],
      pending: body.pending,
      servedBy: "fal",
      notice: "rig_failed",
      upstreamMessage: "ok",
      clones: body.clones,
      retiredClones: body.retiredClones,
      warnings: body.warnings,
    });
  });

  it("rejects a result message with no waiter, since every AIGC task waits on its queue job", () => {
    const { waiter: _dropped, ...body } = aigcResult();
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
  });

  it("reads a cost message as the whole result plus the looked-up costs", () => {
    const looked = [{ state: "known", usd: 0.02, source: "billing" }];
    const body = { ...aigcResult(), kind: "aigc_cost", lookedUpCosts: looked };
    expect(completionMessageSchema.parse(body)).toMatchObject({
      kind: "aigc_cost",
      outputs: [{ storageKey: STORAGE_KEY }],
      lookedUpCosts: looked,
    });
  });

  it("rejects a cost message that carries no looked-up costs", () => {
    const body = { ...aigcResult(), kind: "aigc_cost" };
    expect(completionMessageSchema.safeParse(body).success).toBe(false);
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
        { lease_id: "l-1", id: "7", timestamp_ms: 1_763_500_000_000, attempts: 2, body: aigcResult() },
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
