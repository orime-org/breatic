// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MINI_TOOL_JOB_MAX_EXTRA_INPUTS } from "@breatic/shared";

import { getMiniToolsConfig, miniToolsConfigSchema } from "@core/config/mini-tools.js";
import { workerConcurrencyFor } from "@core/config/worker.js";

describe("getMiniToolsConfig", () => {
  // inner#1306 execution design §11.2, §11.5 (restored by inner#2048): the upstream every video mini-tool model call
  // takes, the one its models and recipes were measured on, is a deployment parameter frozen into each run's plan.
  it("names the upstream video mini-tool model calls take, and refuses a config without it", () => {
    expect((getMiniToolsConfig() as unknown as Record<string, unknown>).model_upstream).toBe("wavespeed");
    const { model_upstream: _named, ...rest } = getMiniToolsConfig() as unknown as Record<string, unknown>;
    expect(miniToolsConfigSchema.safeParse(getMiniToolsConfig()).success).toBe(true);
    expect(miniToolsConfigSchema.safeParse(rest).success).toBe(false);
  });

  // The Durable Object ends a job at its deadline; its last report may land this long after, and calls about the job
  // are bound by it.
  it("reads report_grace_ms, how long past its deadline a job's last report may still arrive", () => {
    expect(getMiniToolsConfig().report_grace_ms).toBe(10_000);
  });

  // Planned jobs report through completion messages, so no poll interval is configured.
  it("has no planned-job poll interval", () => {
    expect(getMiniToolsConfig()).not.toHaveProperty("poll_interval_ms");
    expect(miniToolsConfigSchema.shape).not.toHaveProperty("poll_interval_ms");
  });

  it("loads and defaults the durable settlement discovery and query settings", () => {
    const expected = { lease_ms: 60000, retry_ms: 30000, lookup_timeout_ms: 15000, discovery_interval_ms: 30000, discovery_page_size: 100 };
    const configured = getMiniToolsConfig() as unknown as Record<string, unknown>;
    expect(configured.settlement).toEqual(expected);
    const bare = structuredClone(configured); delete bare.settlement;
    expect((miniToolsConfigSchema.parse(bare) as unknown as Record<string, unknown>).settlement).toEqual(expected);
    const custom = { lease_ms: 70000, retry_ms: 20000, lookup_timeout_ms: 12000, discovery_interval_ms: 24000, discovery_page_size: 64 };
    expect((miniToolsConfigSchema.parse({ ...bare, settlement: custom }) as unknown as Record<string, unknown>).settlement).toEqual(custom);
  });

  it("uses the existing worker concurrency registry for settlement jobs", () => {
    expect(workerConcurrencyFor("mini-tool-settlement")).toBe(2);
  });
  it("loads and defaults the complete planned-process byte limits", () => {
    const expected = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
    const configured = getMiniToolsConfig() as unknown as Record<string, unknown>;
    expect(configured.plan_limits).toEqual(expected);
    const bare = structuredClone(configured);
    delete bare.plan_limits;
    expect((miniToolsConfigSchema.parse(bare) as unknown as Record<string, unknown>).plan_limits).toEqual(expected);
    const custom = { probeStdoutBytes: 2048, analysisStdoutBytes: 1024, stderrTailBytes: 256 };
    expect((miniToolsConfigSchema.parse({ ...bare, plan_limits: custom }) as unknown as Record<string, unknown>).plan_limits).toEqual(custom);
  });

  it.each([
    { probeStdoutBytes: 0, analysisStdoutBytes: 1024, stderrTailBytes: 256 },
    { probeStdoutBytes: 2048, analysisStdoutBytes: -1, stderrTailBytes: 256 },
    { probeStdoutBytes: 2048, analysisStdoutBytes: 1024, stderrTailBytes: 0.5 },
    { probeStdoutBytes: Number.POSITIVE_INFINITY, analysisStdoutBytes: 1024, stderrTailBytes: 256 },
    { probeStdoutBytes: 2048, analysisStdoutBytes: Number.MAX_SAFE_INTEGER + 1, stderrTailBytes: 256 },
  ])("rejects invalid planned-process byte limits %j", (plan_limits) => {
    expect(miniToolsConfigSchema.safeParse({ ...getMiniToolsConfig(), plan_limits }).success).toBe(false);
  });
  it("requires complete analysis profiles before accepting work", () => {
    const config = structuredClone(getMiniToolsConfig()) as Record<string, unknown>;
    delete config.analyses;
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(false);
  });

  it.each(["scene_cuts", "tracked_mask"])("requires the %s analysis profile", (kind) => {
    const config = structuredClone(getMiniToolsConfig());
    const analyses = config.analyses as Record<string, unknown>;
    expect(Object.keys(analyses)).toContain(kind);
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(true);
    delete analyses[kind];
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(false);
  });

  // inner#2403: lip-sync runs on sync-lipsync-3 alone, like every other video mini-tool's single model.
  it("runs lip-sync on the one configured model, sync-lipsync-3, with its crop size", () => {
    const lipSync = getMiniToolsConfig().executions["video.lip-sync"];
    expect(lipSync?.model).toEqual({ name: "sync-lipsync-3", crop_size: 512 });
    expect(lipSync).not.toHaveProperty("models");
  });

  it("refuses a lip-sync block that still lists models instead of one model", () => {
    const config = structuredClone(getMiniToolsConfig()) as unknown as { executions: Record<string, Record<string, unknown>> };
    const lipSync = config.executions["video.lip-sync"]!;
    lipSync["models"] = [lipSync["model"]];
    delete lipSync["model"];
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(false);
  });

  it("refuses an async rejection on the lip-sync model, which no lip-sync step reads", () => {
    const config = structuredClone(getMiniToolsConfig()) as unknown as { executions: Record<string, Record<string, unknown>> };
    config.executions["video.lip-sync"]!["model"] = { name: "sync-lipsync-3", crop_size: 512, async_rejection: { path: "code", equals: 1 } };
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(false);
  });

  it("loads every container operation from config/mini-tools.yaml", () => {
    const config = getMiniToolsConfig();
    expect(Object.keys(config.ops).sort()).toEqual(
      [
        "adjust",
        "audio_denoise",
        "crop",
        "cut",
        "hdr",
        "speed",
        "stabilize",
        // inner#1305: the ten audio edits.
        "audio_cut",
        "audio_speed",
        "compress",
        "denoise",
        "eq",
        "normalize",
        "pan",
        "pitch",
        "reverb",
        "voice",
        // inner#1825: joining clips, a video's and an audio's.
        "join",
        "audio_join",
      ].sort(),
    );
  });

  // inner#1825 §6.3: joining reads every clip and writes their sum, so it runs on the 20 GB disk.
  it("runs both join operations on MiniToolContainerStd4", () => {
    const ops = getMiniToolsConfig().ops as Record<string, { container_class: string; precheck_seconds: number } | undefined>;
    for (const op of ["join", "audio_join"]) {
      expect(ops[op]?.container_class, op).toBe("MiniToolContainerStd4");
      expect(ops[op]?.precheck_seconds, op).toBeGreaterThan(0);
    }
  });

  // inner#1825 §6.3: the most clips one join takes, source included.
  it("reads join_max_clips, defaulting to 20 when the yaml leaves it out", () => {
    const config = getMiniToolsConfig() as unknown as Record<string, unknown>;
    expect(config.join_max_clips).toBe(20);
    const bare = structuredClone(config);
    delete bare.join_max_clips;
    expect((miniToolsConfigSchema.parse(bare) as unknown as Record<string, unknown>).join_max_clips).toBe(20);
  });

  // inner#1825 §6.4: the job contract carries the source plus at most
  // MINI_TOOL_JOB_MAX_EXTRA_INPUTS clips, and the ingest Worker cannot read the
  // yaml, so a ceiling past the contract must stop the service at start.
  it("refuses a join_max_clips the job contract cannot carry", () => {
    expect(typeof MINI_TOOL_JOB_MAX_EXTRA_INPUTS).toBe("number");
    const config = structuredClone(getMiniToolsConfig()) as Record<string, unknown>;
    expect(miniToolsConfigSchema.safeParse({ ...config, join_max_clips: MINI_TOOL_JOB_MAX_EXTRA_INPUTS + 1 }).success).toBe(true);
    expect(miniToolsConfigSchema.safeParse({ ...config, join_max_clips: MINI_TOOL_JOB_MAX_EXTRA_INPUTS + 2 }).success).toBe(false);
  });

  // inner#1305 §4.4: the cut band's waveform ceilings, with defaults when the yaml leaves them out.
  it("reads the waveform ceilings, and defaults the ones the yaml leaves out", () => {
    const config = getMiniToolsConfig();
    expect(config.waveform_max_seconds).toBeGreaterThan(0);
    expect(config.waveform_max_bytes).toBeGreaterThan(0);
    const bare = structuredClone(config) as Record<string, unknown>;
    delete bare.waveform_max_seconds;
    delete bare.waveform_max_bytes;
    const parsed = miniToolsConfigSchema.parse(bare);
    // Decoding 600 s of 48 kHz stereo audio takes Chromium to about 650 MB (inner#1305 §4.4).
    expect(parsed.waveform_max_seconds).toBe(600);
    expect(parsed.waveform_max_bytes).toBe(200_000_000);
  });

  // #1580: a band past those ceilings reads peaks once more when the server announces them, never on a timer.
  it("G-10 holds no setting for reading peaks again on a timer", () => {
    const yaml = readFileSync(new URL("../../../../../config/mini-tools.yaml", import.meta.url), "utf8");
    expect(yaml).not.toMatch(/waveform_peaks_retry/);
    expect(Object.keys(miniToolsConfigSchema.shape)).not.toContain("waveform_peaks_retry_ms");
    expect(Object.keys(miniToolsConfigSchema.shape)).not.toContain("waveform_peaks_retry_max_ms");
  });

  // How long a run may take is the node task budget; an operation carries no
  // ceiling of its own.
  it("refuses an operation that names its own deadline", () => {
    const config = structuredClone(getMiniToolsConfig()) as Record<string, unknown> & { ops: Record<string, Record<string, unknown>> };
    config.ops.cut = { ...config.ops.cut, job_deadline_ms: 600_000 };
    expect(miniToolsConfigSchema.safeParse(config).success).toBe(false);
  });
});
