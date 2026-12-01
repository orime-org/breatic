// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import {
  MAX_TIMELINE_ASSET_PAGE_SIZE, TIMELINE_FRAME_PRESETS, TIMELINE_PREVIEW_DEFAULTS, TimelineTextClipSchema, timelineFramePresetOf,
} from "@breatic/shared";
import { MONOREPO_ROOT } from "@core/config/env.js";

const positiveInt = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const viewport = z.object({ width: positiveInt, height: positiveInt });

/** Web-animation execution parameters (inner#1711 design §10). */
const webAnimationSchema = z.object({
  /** Longest prompt the creation dialog accepts, in characters after `extractPromptText`. */
  prompt_max_length: positiveInt.default(4000),
  /** The accepted range, and the duration the creation dialog opens at. */
  duration_seconds: z.object({ min: positiveInt.default(1), max: positiveInt.default(60), default: positiveInt.default(4) }).prefault({}),
  /** The source viewport of each aspect the dialog offers. */
  viewports: z.object({
    "16:9": viewport.default({ width: 1920, height: 1080 }),
    "9:16": viewport.default({ width: 1080, height: 1920 }),
    "1:1": viewport.default({ width: 1080, height: 1080 }),
  }).prefault({}),
  model: z.string().min(1).default("deepseek/deepseek-v4.1-flash-1017"),
  max_tokens: positiveInt.default(32_000),
  /**
   * One model call's limit, fixed into each job when it is first submitted. A cancel or the deadline drains the job's
   * calls for at most twice the job's own value, so its last report is due about that long past its deadline
   * (`webAnimationEndsAt`).
   */
  call_timeout_ms: positiveInt.default(300_000),
  /** How long past the drain a job's last report may still arrive, covering how late its stop's alarm may run. */
  report_grace_ms: positiveInt.default(10_000),
  max_package_bytes: positiveInt.default(5_000_000),
  font_set_version: positiveInt.default(3),
  /** How long a signed preview address stays readable. */
  preview_token_ttl_ms: positiveInt.default(3_600_000),
  /** How long the preview waits for a page's bridge-ready before it shows the copy unavailable. */
  player_load_timeout_ms: positiveInt.default(15_000),
  /** How far ahead of its first visible frame the preview loads a video clip's element or a web copy's page, hidden (inner#1711 design §7.4, #1410). */
  preview_premount_ms: positiveInt.default(2000),
  /** How many loaded preview pages no copy uses that the preview keeps for reuse before unloading the oldest. */
  preview_idle_instances_max: positiveInt.default(8),
  /** How often the worker sweeps executions that have not ended, and how many it reads per batch; a sweep reads them all. */
  sweep_interval_ms: positiveInt.default(30_000),
  sweep_batch_size: positiveInt.default(200),
  /** The container instance the cost of a run is computed for, priced by `config/mini-tools.yaml`. */
  container: z.object({
    vcpu: z.number().positive().default(1),
    memory_gib: z.number().positive().default(6),
    disk_gb: z.number().positive().default(12),
  }).prefault({}),
  /** The frame rate a create freezes (#1490); a modification and an export keep their base's. */
  fps: z.object({ num: positiveInt, den: positiveInt }).default({ num: 24, den: 1 }),
  /** The render container an export runs on and is billed for, priced by `config/mini-tools.yaml` (#1490). */
  render_container: z.object({
    vcpu: z.number().positive().default(4),
    memory_gib: z.number().positive().default(12),
    disk_gb: z.number().positive().default(20),
  }).prefault({}),
  /** The renderer's quality for an export. */
  render_quality: z.string().min(1).default("standard"),
}).superRefine((config, ctx) => {
  if (config.duration_seconds.min > config.duration_seconds.max) {
    ctx.addIssue({ code: "custom", path: ["duration_seconds", "min"], message: "duration_seconds.min exceeds max" });
  }
  const { min, max, default: initial } = config.duration_seconds;
  if (initial < min || initial > max) {
    ctx.addIssue({ code: "custom", path: ["duration_seconds", "default"], message: "duration_seconds.default lies outside min..max" });
  }
});

const positiveSeconds = z.number().positive().finite();

/** Multi-video preview sync thresholds (#1410 design §6.4); the defaults are the shared constant web falls back to. */
const previewSchema = z.object({
  drift_steer_seconds: positiveSeconds.default(TIMELINE_PREVIEW_DEFAULTS.driftSteerSeconds),
  drift_hard_sync_seconds: positiveSeconds.default(TIMELINE_PREVIEW_DEFAULTS.driftHardSyncSeconds),
  drift_catastrophic_seconds: positiveSeconds.default(TIMELINE_PREVIEW_DEFAULTS.driftCatastrophicSeconds),
  resume_seek_seconds: positiveSeconds.default(TIMELINE_PREVIEW_DEFAULTS.resumeSeekSeconds),
  drift_steer_rate: z.number().positive().lt(1).default(TIMELINE_PREVIEW_DEFAULTS.driftSteerRate),
});

/** New still-picture and text clips (inner#1709); the user may stretch either without limit. */
const mediaSchema = z.object({
  image_duration_seconds: positiveSeconds.default(5),
  text_duration_seconds: positiveSeconds.default(5),
  /** A new text clip's size as a share of the frame height, within the bounds the clip format accepts. */
  text_size: TimelineTextClipSchema.shape.text.shape.size.default(0.06),
});

/** Runtime creation defaults and Project media parameters for Timeline. */
export const timelineConfigSchema = z.object({
  defaults: z.object({
    width: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(1920),
    height: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(1080),
    fps: z.object({
      num: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(24),
      den: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(1),
    }).prefault({}),
  }).prefault({}),
  assets: z.object({
    page_size: z.number().int().positive().max(MAX_TIMELINE_ASSET_PAGE_SIZE).default(50),
    page_max: z.number().int().positive().max(MAX_TIMELINE_ASSET_PAGE_SIZE).default(100),
    backfill_batch_size: z.number().int().positive().default(200),
  }).prefault({}),
  web_animation: webAnimationSchema.prefault({}),
  preview: previewSchema.prefault({}),
  media: mediaSchema.prefault({}),
}).superRefine((config, ctx) => {
  if (config.assets.page_size > config.assets.page_max) ctx.addIssue({ code: "custom", path: ["assets", "page_size"], message: "page_size exceeds page_max" });
  // A new Timeline must open on one of the ratio control's presets (#1502).
  if (timelineFramePresetOf(config.defaults) === undefined) {
    const sizes = Object.values(TIMELINE_FRAME_PRESETS).map((size) => `${size.width}x${size.height}`).join(", ");
    ctx.addIssue({ code: "custom", path: ["defaults"], message: `defaults width and height must be one of ${sizes}` });
  }
});

/** Validated runtime Timeline settings. */
export type TimelineConfig = z.infer<typeof timelineConfigSchema>;
let cached: Readonly<TimelineConfig> | undefined;

/**
 * Read Timeline behavior configuration lazily after service bootstrap.
 * @returns The cached validated configuration.
 * @throws {Error} When the tracked YAML cannot be read or validated.
 */
export function getTimelineConfig(): Readonly<TimelineConfig> {
  if (cached !== undefined) return cached;
  cached = Object.freeze(timelineConfigSchema.parse(parse(readFileSync(resolve(MONOREPO_ROOT, "config/timeline.yaml"), "utf8"))));
  return cached;
}

/**
 * When a web-animation job's last report is due: its Durable Object stops the job no earlier than its deadline and
 * drains its model calls for at most twice the call limit the job was submitted with, and `report_grace_ms` covers how
 * late that stop's alarm may run, so the last read lands after the drained report. Every call about the job is bound by
 * it.
 * @param deadlineAt - The job's deadline, epoch ms.
 * @param callTimeoutMs - The job's own `callTimeoutMs`, the one its Durable Object drains on.
 * @returns The instant, epoch ms.
 * @throws {Error} When the tracked Timeline YAML cannot be read or validated.
 */
export function webAnimationEndsAt(deadlineAt: number, callTimeoutMs: number): number {
  return deadlineAt + 2 * callTimeoutMs + getTimelineConfig().web_animation.report_grace_ms;
}

/**
 * How long past a Timeline execution's deadline the running-task count still holds it (inner#1968; inner#2072 design 4.8):
 * a creation job's drain of its model calls plus the report grace, the same end its task waits for
 * (`webAnimationEndsAt` with the configured call limit). Every kind is held that long, an export included.
 * @returns The grace in milliseconds.
 * @throws {Error} When the tracked YAML cannot be read or validated.
 */
export function timelineReportGraceMs(): number {
  const { call_timeout_ms: callTimeoutMs, report_grace_ms: reportGraceMs } = getTimelineConfig().web_animation;
  return 2 * callTimeoutMs + reportGraceMs;
}
