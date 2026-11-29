// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from "vitest";
import { TIMELINE_PREVIEW_DEFAULTS } from "@breatic/shared";

const MOCKED_POLL_INTERVAL_MS = vi.hoisted(() => 987_654);

vi.mock("@core/config/worker.js", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkerConfigModule>();
  return { ...actual, getWorkerConfig: () => ({ ...actual.getWorkerConfig(), poll_interval: MOCKED_POLL_INTERVAL_MS }) };
});

import { getTimelineConfig, timelineConfigSchema, timelineReportGraceMs, webAnimationEndsAt } from "@core/config/timeline.js";
import type * as WorkerConfigModule from "@core/config/worker.js";

/**
 * Parse a Timeline config whose only web-animation setting is the duration range.
 * @param durationSeconds The `web_animation.duration_seconds` block.
 * @returns Whether the schema accepts it.
 */
function acceptsDurations(durationSeconds: Record<string, number>): boolean {
  return timelineConfigSchema.safeParse({ web_animation: { duration_seconds: durationSeconds } }).success;
}

describe("web_animation.duration_seconds", () => {
  it("fills min, max and the dialog's opening duration when the block is absent", () => {
    expect(timelineConfigSchema.parse({}).web_animation.duration_seconds).toEqual({ min: 1, max: 60, default: 4 });
  });

  it("accepts an opening duration anywhere in min..max, its ends included", () => {
    expect(acceptsDurations({ min: 4, max: 4, default: 4 })).toBe(true);
    expect(acceptsDurations({ min: 2, max: 10, default: 2 })).toBe(true);
    expect(acceptsDurations({ min: 2, max: 10, default: 10 })).toBe(true);
  });

  it("refuses an opening duration outside min..max, so the dialog never opens on a value it would refuse", () => {
    expect(acceptsDurations({ min: 5, max: 10, default: 4 })).toBe(false);
    expect(acceptsDurations({ min: 1, max: 60, default: 61 })).toBe(false);
  });

  it("refuses a minimum above the maximum", () => {
    expect(acceptsDurations({ min: 11, max: 10, default: 10 })).toBe(false);
  });

  it("reads the tracked yaml with the approved four-second opening duration", () => {
    expect(getTimelineConfig().web_animation.duration_seconds.default).toBe(4);
  });
});

describe("web_animation.font_set_version", () => {
  it("defaults to 3, the set that carries Noto Sans JP and Noto Sans TC", () => {
    expect(timelineConfigSchema.parse({}).web_animation.font_set_version).toBe(3);
  });

  it("reads 3 from the tracked yaml, so new packages name the set with Japanese and Traditional Chinese glyphs", () => {
    expect(getTimelineConfig().web_animation.font_set_version).toBe(3);
  });
});

describe("web_animation preview instance pool (inner#1711 design §7.4, §10)", () => {
  it("defaults the premount lead to 2000 ms and the idle instance cap to 8", () => {
    const config = timelineConfigSchema.parse({}).web_animation;
    expect(config).toMatchObject({ preview_premount_ms: 2000, preview_idle_instances_max: 8 });
  });

  it("reads 2000 ms and 8 from the tracked yaml", () => {
    expect(getTimelineConfig().web_animation).toMatchObject({ preview_premount_ms: 2000, preview_idle_instances_max: 8 });
  });
});

describe("preview multi-video sync (#1410 design §6.4)", () => {
  const approved = {
    drift_steer_seconds: 0.04,
    drift_hard_sync_seconds: 0.5,
    drift_catastrophic_seconds: 3,
    resume_seek_seconds: 0.15,
    drift_steer_rate: 0.03,
  };

  it("defaults to the approved steering, hard-sync, catastrophic and resume thresholds and the steer rate", () => {
    expect(timelineConfigSchema.parse({}).preview).toEqual(approved);
  });

  it("takes its defaults from TIMELINE_PREVIEW_DEFAULTS, so web's pre-limits fallback is the same value", () => {
    expect(timelineConfigSchema.parse({}).preview).toEqual({
      drift_steer_seconds: TIMELINE_PREVIEW_DEFAULTS.driftSteerSeconds,
      drift_hard_sync_seconds: TIMELINE_PREVIEW_DEFAULTS.driftHardSyncSeconds,
      drift_catastrophic_seconds: TIMELINE_PREVIEW_DEFAULTS.driftCatastrophicSeconds,
      resume_seek_seconds: TIMELINE_PREVIEW_DEFAULTS.resumeSeekSeconds,
      drift_steer_rate: TIMELINE_PREVIEW_DEFAULTS.driftSteerRate,
    });
  });

  it("keeps values given in the yaml", () => {
    const given = { drift_steer_seconds: 0.02, drift_hard_sync_seconds: 0.4, drift_catastrophic_seconds: 2, resume_seek_seconds: 0.1, drift_steer_rate: 0.05 };
    expect(timelineConfigSchema.parse({ preview: given }).preview).toEqual(given);
  });

  it("reads the approved values from the tracked yaml", () => {
    expect(getTimelineConfig().preview).toEqual(approved);
  });
});

describe("defaults: a new Timeline's frame is one of the seven presets (#1502 design §2)", () => {
  const presets = [
    [1920, 1080], [1080, 1920], [1080, 1080], [1440, 1080], [1080, 1350], [1080, 1620], [2520, 1080],
  ] as const;

  it.each(presets)("accepts %ix%i", (width, height) => {
    expect(timelineConfigSchema.safeParse({ defaults: { width, height } }).success).toBe(true);
  });

  it("refuses 1280x720 and names every size it would accept", () => {
    const parsed = timelineConfigSchema.safeParse({ defaults: { width: 1280, height: 720 } });
    expect(parsed.success).toBe(false);
    const message = parsed.error!.issues.map((issue) => issue.message).join("\n");
    for (const [width, height] of presets) expect(message).toMatch(new RegExp(`${width}\\D{1,5}${height}`));
  });

  it("refuses 1620x1080, a 2:3 frame turned on its side, which is no preset", () => {
    expect(timelineConfigSchema.safeParse({ defaults: { width: 1620, height: 1080 } }).success).toBe(false);
  });
});

describe("media: a new picture's and text clip's length and a new text clip's size (inner#1709 design §3.4)", () => {
  it("defaults a picture and a text clip to five seconds and a text clip's size to 0.06 of the frame height", () => {
    expect(timelineConfigSchema.parse({}).media).toEqual({ image_duration_seconds: 5, text_duration_seconds: 5, text_size: 0.06 });
  });

  it("reads five seconds, five seconds and 0.06 from the tracked yaml", () => {
    expect(getTimelineConfig().media).toEqual({ image_duration_seconds: 5, text_duration_seconds: 5, text_size: 0.06 });
  });

  it("keeps values given in the yaml", () => {
    const given = { image_duration_seconds: 3, text_duration_seconds: 8, text_size: 0.1 };
    expect(timelineConfigSchema.parse({ media: given }).media).toEqual(given);
  });

  it.each([0, -1])("refuses a picture or text length of %i seconds", (seconds) => {
    expect(timelineConfigSchema.safeParse({ media: { image_duration_seconds: seconds } }).success).toBe(false);
    expect(timelineConfigSchema.safeParse({ media: { text_duration_seconds: seconds } }).success).toBe(false);
  });

  it("accepts a text size at either end of the clip format's 0.01..0.5 and refuses one outside it, so a new clip is always readable", () => {
    expect(timelineConfigSchema.safeParse({ media: { text_size: 0.01 } }).success).toBe(true);
    expect(timelineConfigSchema.safeParse({ media: { text_size: 0.5 } }).success).toBe(true);
    expect(timelineConfigSchema.safeParse({ media: { text_size: 0 } }).success).toBe(false);
    expect(timelineConfigSchema.safeParse({ media: { text_size: 0.009 } }).success).toBe(false);
    expect(timelineConfigSchema.safeParse({ media: { text_size: 0.51 } }).success).toBe(false);
  });
});

describe("web_animation.report_grace_ms", () => {
  it("defaults to 10000 ms", () => {
    expect(timelineConfigSchema.parse({}).web_animation.report_grace_ms).toBe(10_000);
  });

  it("keeps a value given in the yaml and refuses one that is not a positive integer", () => {
    expect(timelineConfigSchema.parse({ web_animation: { report_grace_ms: 25_000 } }).web_animation.report_grace_ms).toBe(25_000);
    expect(timelineConfigSchema.safeParse({ web_animation: { report_grace_ms: 0 } }).success).toBe(false);
    expect(timelineConfigSchema.safeParse({ web_animation: { report_grace_ms: 1.5 } }).success).toBe(false);
  });

  it("reads 10000 ms from the tracked yaml", () => {
    expect(getTimelineConfig().web_animation.report_grace_ms).toBe(10_000);
  });
});

describe("webAnimationEndsAt (inner#2072 design 4.8)", () => {
  // The Durable Object drains on the submitted request's call limit, never the yaml's, so a yaml change after the
  // submission cannot move the task's end before the drained report. The grace bounds how late the stop's report
  // lands, not how often the worker polls: the worker config is mocked with a poll interval no grace equals.
  it("adds twice the job's own call limit and the report grace to its deadline, whatever the yaml's call limit says", () => {
    const config = getTimelineConfig().web_animation;
    const callTimeoutMs = config.call_timeout_ms + 12_345;
    expect(webAnimationEndsAt(1_000_000, callTimeoutMs)).toBe(1_000_000 + 2 * callTimeoutMs + config.report_grace_ms);
  });
});

describe("timelineReportGraceMs (inner#2072 design 4.8, running slots)", () => {
  // The running-task count holds a running or cancelling execution past its deadline as long as its last report may
  // still come: the Durable Object's drain of a creation job's model calls plus the report grace, the same end a
  // creation task waits for. No poll interval enters it.
  it("is twice the call limit plus the report grace", () => {
    const config = getTimelineConfig().web_animation;
    expect(timelineReportGraceMs()).toBe(2 * config.call_timeout_ms + config.report_grace_ms);
  });
});
