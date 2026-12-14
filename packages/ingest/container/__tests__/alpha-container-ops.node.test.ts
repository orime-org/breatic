// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The container video tools on a transparent source, through a real FFmpeg (inner#2261): each writes the format its
 * frozen `output_format` names (VP9 WebM, or ProRes 4444 MOV for HDR) and keeps the alpha, transparent where the source
 * is transparent and opaque where it is opaque; an opaque source still writes H.264 MP4. The sources are a VP9 WebM with
 * alpha (what background removal writes) and a ProRes 4444 MOV with alpha; the transparent half of each hides a red
 * picture, so a lost alpha shows as a background that comes back.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { opSteps, outputFileName, type ExtraInput } from "@ingest/jobs/op-args.js";
import { probeArgs, readProbeOutput } from "@ingest/probe-command.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import type { ContainerOp } from "@shared/mini-tools/types.js";

import { runSteps } from "../run-steps.js";

const dir = mkdtempSync(join(tmpdir(), "alpha-ops-"));
const W = 320;
const H = 240;

/**
 * Run one of the FFmpeg tools.
 * @param program - `ffmpeg` or `ffprobe`.
 * @param args - Its arguments.
 * @returns What it wrote to stdout.
 */
function run(program: string, args: readonly string[]): Buffer {
  return execFileSync(program, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** Whether this FFmpeg carries the stabiliser (the image does; a developer's build may not). */
const HAS_VIDSTAB = run("ffmpeg", ["-hide_banner", "-filters"]).toString("utf8").includes("vidstabtransform");

// Left half transparent over a hidden red picture, right half opaque green.
const PICTURE = `color=red:s=${String(W)}x${String(H)}:r=25:d=2,format=yuva444p,geq=lum='if(lt(X,${String(W / 2)}),81,145)':cb='if(lt(X,${String(W / 2)}),90,54)':cr='if(lt(X,${String(W / 2)}),240,34)':a='if(lt(X,${String(W / 2)}),0,255)'`;

/**
 * Make a source.
 * @param name - Its file name.
 * @param video - The picture encoder's arguments.
 * @param audio - The sound encoder's arguments.
 * @returns Its path.
 */
function source(name: string, video: readonly string[], audio: readonly string[]): string {
  const path = join(dir, name);
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", PICTURE, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", ...video, ...audio, "-shortest", path]);
  return path;
}

/**
 * A file's probe, as the container reads one.
 * @param path - The file.
 * @returns The probe.
 */
function probe(path: string): ProbeReport {
  return readProbeOutput(run("ffprobe", probeArgs(path, "own-file")).toString("utf8"));
}

/**
 * The alpha of one pixel of the frame at a time, decoded with libvpx for a VP8 or VP9 picture (FFmpeg's own decoder
 * skips the alpha).
 * @param path - The file.
 * @param x - The column.
 * @param at - The seconds.
 * @returns The alpha, 0 to 255.
 */
function alphaAt(path: string, x: number, at = 0): number {
  const codec = probe(path).streams.find((stream) => stream.codecType === "video")?.codecName;
  const decoder = codec === "vp9" ? ["-c:v", "libvpx-vp9"] : codec === "vp8" ? ["-c:v", "libvpx"] : [];
  const raw = join(dir, `frame-${String(Math.random()).slice(2)}.rgba`);
  run("ffmpeg", ["-v", "error", "-y", "-ss", String(at), ...decoder, "-i", path, "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", raw]);
  const bytes = readFileSync(raw);
  const width = probe(path).streams.find((stream) => stream.codecType === "video")?.width ?? W;
  return bytes[(10 * width + x) * 4 + 3]!;
}

/**
 * The video stream's codec, pixel format and transfer, and the container's format name.
 * @param path - The file.
 * @returns The facts.
 */
function facts(path: string): { codec: string; format: string; transfer: string } {
  const out = JSON.parse(run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,color_transfer:format=format_name", "-of", "json", path]).toString("utf8")) as
    { streams: { codec_name: string; color_transfer?: string }[]; format: { format_name: string } };
  return { codec: out.streams[0]!.codec_name, format: out.format.format_name, transfer: out.streams[0]!.color_transfer ?? "" };
}

/**
 * Run one operation as the container does.
 * @param op - The operation.
 * @param params - Its params, with the frozen output format.
 * @param input - The source.
 * @param extra - A join's further clips.
 * @returns The output's path.
 */
async function apply(op: ContainerOp, params: Record<string, unknown>, input: string, extra: readonly string[] = []): Promise<string> {
  const work = mkdtempSync(join(dir, `${op}-`));
  const output = join(work, outputFileName(op, params));
  const clips: ExtraInput[] = extra.map((path) => ({ path, probe: { ...probe(path), durationSeconds: 2 } }));
  await runSteps(opSteps(op, params, input, output, work, { ...probe(input), durationSeconds: 2 }, clips));
  return output;
}

let vp9: string;
let prores: string;
let opaque: string;

beforeAll(() => {
  vp9 = source("vp9.webm", ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-crf", "20", "-b:v", "0"], ["-c:a", "libopus"]);
  prores = source("prores.mov", ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"], ["-c:a", "aac"]);
  opaque = source("opaque.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"], ["-c:a", "aac"]);
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Each re-encoding or copying operation on a transparent source, with its params. */
const OPS: { op: ContainerOp; params: Record<string, unknown> }[] = [
  { op: "cut", params: { range: { start: 0.2, end: 1.4 } } },
  { op: "crop", params: { rect: { x: 0, y: 0, w: 301, h: 201 } } },
  { op: "crop", params: { rect: null } },
  // Admission freezes a transparent speed-up's output rate (inner#2261).
  { op: "speed", params: { rate: 2, output_fps: 25 } },
  { op: "adjust", params: { value: { exposure: 10, contrast: 10, saturation: 10, temperature: 10, hue: 20, sharpness: 20, noiseReduction: 20, clarity: 20, vignette: 40, grain: 20 } } },
  { op: "audio_denoise", params: { intensity: 50 } },
  { op: "stabilize", params: { shakiness: 5, smoothing: 10 } },
];

describe.each([["a VP9 WebM", () => vp9], ["a ProRes 4444 MOV", () => prores]])("a transparent source in %s", (_name, src) => {
  for (const { op, params } of OPS) {
    it.skipIf(op === "stabilize" && !HAS_VIDSTAB)(`${op}${op === "crop" && params.rect === null ? " that keeps the frame" : ""} writes a VP9 WebM with its alpha`, async () => {
      const out = await apply(op, { ...params, output_format: "webm", output_crf: 18 }, src());
      expect(out.endsWith(".webm")).toBe(true);
      expect(facts(out)).toMatchObject({ codec: "vp9", format: expect.stringContaining("webm") });
      expect(alphaAt(out, 10)).toBeLessThan(16);
      expect(alphaAt(out, 200)).toBeGreaterThan(239);
    }, 120_000);
  }

  it("HDR writes a ProRes 4444 MOV with its alpha and the chosen transfer", async () => {
    const out = await apply("hdr", { transfer: "pq", output_format: "mov" }, src());
    expect(out.endsWith(".mov")).toBe(true);
    expect(facts(out)).toMatchObject({ codec: "prores", transfer: "smpte2084" });
    expect(alphaAt(out, 10)).toBeLessThan(16);
    expect(alphaAt(out, 200)).toBeGreaterThan(239);
  }, 120_000);
});

describe("a join with a transparent clip", () => {
  it("writes a VP9 WebM: the transparent clip stays transparent and the opaque clip opaque, through a crossfade", async () => {
    const out = await apply("join", { crossfade: 0.5, output_format: "webm", output_crf: 18, output_fps: 25 }, vp9, [opaque]);
    expect(facts(out)).toMatchObject({ codec: "vp9" });
    expect(alphaAt(out, 10, 0.2)).toBeLessThan(16);
    expect(alphaAt(out, 10, 3.2)).toBeGreaterThan(239);
  }, 120_000);
});

describe("a transparent HDR source through another tool", () => {
  it("keeps its alpha and its transfer tag in the WebM", async () => {
    const hdr = await apply("hdr", { transfer: "pq", output_format: "mov" }, vp9);
    const out = await apply("cut", { range: { start: 0, end: 1 }, output_format: "webm", output_crf: 18 }, hdr);
    expect(facts(out)).toMatchObject({ codec: "vp9", transfer: "smpte2084" });
    expect(alphaAt(out, 10)).toBeLessThan(16);
  }, 120_000);
});

describe("an opaque source", () => {
  it("still writes H.264 MP4 without a frozen format", async () => {
    const out = await apply("cut", { range: { start: 0, end: 1 } }, opaque);
    expect(out.endsWith(".mp4")).toBe(true);
    expect(facts(out)).toMatchObject({ codec: "h264" });
  }, 120_000);
});
