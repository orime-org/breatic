// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Seeking to a grid slot of `elst.mp4`, whose edit list discards its first keyframe (helpers/frame-grid-seek.ts). */
import type * as planCommand from "@ingest/container/plan-command.js";
import { describe, expect, it, vi } from "vitest";
import { R03, r03Cases, useSeekSample } from "./helpers/frame-grid-seek.js";

const calls = vi.hoisted(() => [] as { program: string; args: string[] }[]);
vi.mock("@ingest/container/plan-command.js", async (original) => {
  const actual = await original<typeof planCommand>();
  return { ...actual, runPlanCommand: vi.fn(async (program: string, args: readonly string[], options: Parameters<typeof actual.runPlanCommand>[2]) => {
    calls.push({ program, args: [...args] });
    return actual.runPlanCommand(program, args, options);
  }) };
});

describe(R03, () => {
  const sample = useSeekSample("elst.mp4");

  it("R03 elst.mp4: a seek decodes no more than the largest keyframe interval before its slot, never from the discarded keyframe twice", async () => {
    const read = sample.facts();
    expect(read.source).toEqual({ kind: "original", keyframes: { earliestKeyframeTime: expect.closeTo(-0.36, 9), maxKeyframeInterval: expect.closeTo(0.48, 9), allKeyframes: false } });
    calls.length = 0;
    const slots = [0, 3, 4, 5, 15, 40, 77, read.grid.frameCount - 1];
    await sample.readFrames(slots);
    // The tool source is read through the loopback reader, so its decodes name a loopback URL as their input.
    const decodes = calls.filter((call) => call.program === "ffmpeg" && call.args.some((arg) => arg.startsWith("http://127.0.0.1:")));
    const fps = 25;
    const keyframes = [-0.36, 0.12, 0.6, 1.08, 1.56, 2.04, 2.52, 3.0, 3.48, 3.96];
    // The first decode of each output: where it starts decoding (the keyframe at or before -ss, or the first one without).
    const outputs = new Map<string, string[]>();
    for (const call of decodes) {
      const output = call.args.find((arg) => /output-\d+/u.test(arg)) ?? "";
      if (!outputs.has(output)) outputs.set(output, call.args);
    }
    expect(outputs.size, "one decode per frame read").toBe(slots.length);
    [...outputs.values()].forEach((args, at) => {
      const ss = args.includes("-ss") ? Number(args[args.indexOf("-ss") + 1]) : null;
      const start = ss === null ? keyframes[0]! : keyframes.filter((key) => key <= ss + 1e-9).at(-1)!;
      const target = slots[at]! / fps;
      expect(target - start, `frame ${slots[at]}: preroll from ${start} (-ss ${ss})`).toBeLessThanOrEqual(0.48 + 1 / fps + 1e-9);
    });
  }, 600_000);

  r03Cases("elst.mp4", sample);
});
