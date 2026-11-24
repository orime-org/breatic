// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A model run, a canvas generation or a model mini-tool, as it goes to Cloudflare (#1532 design 4.7, 4.9): the launch
 * spec provider gives for the task's model, params and outputs, with every candidate's key sealed. The in-process media
 * runner stays for the voice-samples maintenance script (design 4.10).
 */

import { getUnderstandConfig, getWorkerConfig } from "@breatic/core";
import { provider } from "@breatic/domain";
import { createMediaRunner, type MediaRunner } from "@breatic/provider/media";

import type { CatalogModality } from "@worker/handlers/model-params.js";

let runner: MediaRunner | undefined;

/**
 * This process's media runner, built once: it holds each upstream's concurrency.
 * @returns The runner.
 */
export function mediaRunner(): MediaRunner {
  runner ??= createMediaRunner(provider(), {
    mediaLimits: { maxMediaBytes: getUnderstandConfig().max_media_bytes },
    pollIntervalMs: getWorkerConfig().poll_interval,
  });
  return runner;
}

/** A model run to start on Cloudflare (#1532 design 4.7, 4.9). */
export interface LaunchRequest {
  taskId: string;
  modality: CatalogModality;
  model: string;
  /** The task's params as submitted, the prompt and the route among them. */
  params: Record<string, unknown>;
  /** The project, whose studio keys the clone cache; none leaves the cache alone. */
  projectId: string | undefined;
  /** How many outputs the task writes: 1 for a canvas generation, the tool's outputs for a mini-tool. */
  outputCount: number;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
}

/** What an ai_ instance is started with besides the task's grants. */
export interface LaunchSpec {
  /** provider's serializable launch spec; it holds no plain key. */
  spec: unknown;
  /** The candidate upstreams' keys, sealed for the instance. */
  sealedKeys: string;
}

/** The run cannot be launched: provider's launch-spec entry has not shipped. */
export class LaunchEntryUnavailable extends Error {
  /**
   * Name the missing entry.
   */
  constructor() {
    super("provider's launch-spec entry is not available (inner#2059)");
    this.name = "LaunchEntryUnavailable";
  }
}

/**
 * The launch spec of a model run and its sealed keys (design 4.9 Node side): our params laid out to send, the
 * sources' keys, clones and lengths, the cost window, and every candidate's key sealed.
 * @param request - The run.
 * @returns The spec and the sealed keys.
 * @throws {LaunchEntryUnavailable} Always, until provider ships the entry.
 * @throws {NoUpstreamAvailable} When no candidate upstream has its key (once provider ships the entry).
 */
export function launchSpecFor(request: LaunchRequest): Promise<LaunchSpec> {
  // Temporary until the provider work in inner#2059 ships: replace with provider's launch-spec entry.
  void request;
  return Promise.reject(new LaunchEntryUnavailable());
}
