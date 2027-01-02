// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { getUnderstandConfig } from "@core/config/understand.js";
import { MONOREPO_ROOT } from "@core/config/env.js";
import { assertKnownQueues, getWorkerConfig, workerConcurrencyFor, workerConfigSchema, workerLockDurationFor } from "@core/config/worker.js";
import { MINI_TOOL_SETTLEMENT_QUEUE } from "@core/infra/mini-tool-settlement.js";

// A task waiting on an upstream is back on the queue between questions, so
// waiting holds no worker slot (inner#1337).
describe("worker concurrency", () => {
  it("gives the tasks queue the slots config/worker.yaml names for it", () => {
    expect(workerConcurrencyFor("tasks")).toBe(50);
  });

  it("gives the queues that start work on the ingest Worker as many places as tasks", () => {
    expect(workerConcurrencyFor("upload-finish")).toBe(50);
    expect(workerConcurrencyFor("url-ingest")).toBe(50);
  });

  it("gives every other queue the default", () => {
    expect(workerConcurrencyFor("mail")).toBe(5);
  });

  // A provider-sync job holds its place for the whole synchronous call (inner#2160).
  it("gives the provider-sync queue 200 places and a one-minute lock, every other queue the default lock", () => {
    expect(workerConcurrencyFor("provider-sync")).toBe(200);
    expect(workerLockDurationFor("provider-sync")).toBe(60_000);
    expect(workerLockDurationFor("tasks")).toBe(getWorkerConfig().lock_duration_ms);
  });

  it("has no per-round wait left: an upstream is asked once per pickup", () => {
    expect(getWorkerConfig()).not.toHaveProperty("poll_max_wait");
  });

  it("holds at most five media readings in memory at once", () => {
    expect(getUnderstandConfig().max_concurrent).toBe(5);
  });

  it("loads the approved long-media limits and source-file profile", () => {
    expect(getUnderstandConfig().long_media).toEqual({
      max_source_bytes: 2_147_483_648,
      max_sources: 10,
      max_segment_bytes: 20_000_000,
      audio_core_seconds: 300,
      max_active_leaves: 512,
      max_concurrent_encoders: 2,
      operation_lease_ms: 30_000,
      container_class: "LongMediaContainerStd4",
      container_max_instances: 2,
      profile_version: "source-file-v2",
      audio_codec: "libmp3lame",
      audio_bitrate: 128_000,
      video_codec: "libx264",
      video_crf: 23,
      video_audio_codec: "aac",
      video_audio_bitrate: 128_000,
      video_max_long_side: 1280,
      video_max_short_side: 720,
      video_max_bitrate: 2_000_000,
      video_buffer_bits: 4_000_000,
      segment_headroom_ratio: 0.05,
    });
  });
});

// inner#1617: how often the sweep looks for unsettled charges, how old one must
// be before the sweep takes it from the settle that follows its delivery, and
// how many it takes per round.
describe("credit charge sweep", () => {
  it("reads the sweep's interval, minimum age and batch from config/worker.yaml", () => {
    expect(getWorkerConfig().credit_charge_sweep).toEqual({ interval_ms: 60_000, min_age_ms: 30_000, batch_size: 100 });
  });
});

// inner#2379: when an object whose media could not be read is read again. One
// wait per read, so the list's length is how many reads a file gets.
describe("media read sweep", () => {
  it("reads the sweep's interval, batch and waits from config/worker.yaml", () => {
    expect(getWorkerConfig().media_read_sweep).toEqual({
      interval_ms: 60_000, batch_size: 2, retry_delays_ms: [600_000, 3_600_000, 21_600_000, 86_400_000, 86_400_000],
    });
  });

  it("refuses a schedule with no read in it", () => {
    expect(workerConfigSchema.safeParse({ media_read_sweep: { retry_delays_ms: [] } }).success).toBe(false);
  });
});

// A misspelt queue name would leave that queue at the default without a word.
describe("assertKnownQueues", () => {
  it("accepts per-queue figures that name the queues the worker runs", () => {
    expect(() => assertKnownQueues(["tasks", "upload-finish", "url-ingest", "provider-sync", "mail", MINI_TOOL_SETTLEMENT_QUEUE, "credit-charge-sweep", "commerce-lot-mirror", "enterprise-renewal-stop-sweep"])).not.toThrow();
  });

  it("refuses a per-queue figure for a queue the worker does not run", () => {
    expect(() => assertKnownQueues(["url-ingest", "mail"])).toThrow(/tasks/);
  });

  it("refuses a per-queue lock duration for a queue the worker does not run", () => {
    expect(() => assertKnownQueues(["tasks", "upload-finish", "url-ingest", "mail", MINI_TOOL_SETTLEMENT_QUEUE, "credit-charge-sweep", "commerce-lot-mirror"]))
      .toThrow(/lock_duration_per_queue_ms names provider-sync/);
  });
});

// A waiter is judged at most every slot_wait_max_delay_ms and its check time is
// rewritten only once older than a third of slot_wait_stale_ms, so its check
// stays within the stale window only while the two together fit inside it
// (inner#1968).
describe("running-task gate settings", () => {
  it("accepts the shipped settings", () => {
    expect(workerConfigSchema.safeParse(parse(readFileSync(resolve(MONOREPO_ROOT, "config/worker.yaml"), "utf-8"))).success).toBe(true);
  });

  it("refuses a longest delay that lets a waiter's check age past the stale window", () => {
    const result = workerConfigSchema.safeParse({ slot_wait_stale_ms: 120_000, slot_wait_max_delay_ms: 90_000 });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/slot_wait_max_delay_ms/);
  });
});

// #1580 test spec C-01: the deadline sweep's interval lives in config/worker.yaml.
describe("deadline sweep", () => {
  it("reads the sweep's interval from config/worker.yaml", () => {
    const shipped = parse(readFileSync(resolve(MONOREPO_ROOT, "config/worker.yaml"), "utf-8")) as { deadline_sweep: { interval_ms: number } };
    expect(getWorkerConfig().deadline_sweep.interval_ms).toBe(shipped.deadline_sweep.interval_ms);
  });

  it("defaults the interval to 30 seconds when the file leaves it out", () => {
    expect(workerConfigSchema.parse({}).deadline_sweep.interval_ms).toBe(30_000);
  });

  it("refuses an interval that is not a positive integer", () => {
    for (const interval_ms of [0, -1, 1.5]) {
      expect(workerConfigSchema.safeParse({ deadline_sweep: { interval_ms } }).success).toBe(false);
    }
  });
});

// inner#2287: at the shutdown deadline, putting the running jobs back to wait is bounded so a Redis that never answers
// cannot hold the exit.
describe("shutdown requeue timeout", () => {
  it("defaults to one second when the file leaves it out", () => {
    expect(workerConfigSchema.parse({}).shutdown_requeue_timeout_ms).toBe(1_000);
  });

  it("reads the shipped value from config/worker.yaml", () => {
    const shipped = parse(readFileSync(resolve(MONOREPO_ROOT, "config/worker.yaml"), "utf-8")) as { shutdown_requeue_timeout_ms?: unknown };
    expect(shipped.shutdown_requeue_timeout_ms).toEqual(expect.any(Number));
    expect(getWorkerConfig().shutdown_requeue_timeout_ms).toBe(shipped.shutdown_requeue_timeout_ms);
  });

  it("refuses a timeout that is not a positive integer", () => {
    for (const shutdown_requeue_timeout_ms of [0, -1, 1.5]) {
      expect(workerConfigSchema.safeParse({ shutdown_requeue_timeout_ms }).success).toBe(false);
    }
  });
});
