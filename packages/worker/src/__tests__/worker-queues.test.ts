// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The queues the worker process runs after breatic#1532 (design 4.11).
 *
 * The media-read and audio-peaks queues are gone (an up_ instance reads media
 * numbers and a pk_ instance reads peaks), and so is the long-media dispatch
 * sweep (the long-media Durable Object writes completion messages). Their
 * handlers are deleted, and `config/worker.yaml` names no figure for a queue
 * the process no longer runs.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertKnownQueues } from "@breatic/core";

const { WORKER_QUEUES } = await import("@worker/queues.js");

const HANDLERS = resolve(__dirname, "../handlers");

describe("WORKER_QUEUES", () => {
  it.each(["media-read", "audio-peaks", "long-media-dispatch"])("no longer runs %s", (queue) => {
    expect(WORKER_QUEUES).not.toContain(queue);
  });

  it.each(["tasks", "url-ingest", "upload-finish", "timeline"])("still runs %s", (queue) => {
    expect(WORKER_QUEUES).toContain(queue);
  });

  it("names every queue config/worker.yaml gives a figure for", () => {
    expect(() => assertKnownQueues(WORKER_QUEUES)).not.toThrow();
  });
});

describe("the deleted handlers", () => {
  it.each(["media-read.ts", "audio-peaks.ts", "long-media-dispatch.ts"])("%s is gone", (file) => {
    expect(existsSync(resolve(HANDLERS, file))).toBe(false);
  });
});
