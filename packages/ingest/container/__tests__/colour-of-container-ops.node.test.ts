// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The colours the re-encoding container tools write, through a real FFmpeg (inner#1615): a result read as a player reads it
 * (its matrix tag, else BT.709 from 720 lines up and BT.601 below, and its range tag) shows the source's colours, whatever
 * the source's matrix, range or RGB encoding; an adjust means the same on a full-range source as on a limited-range one; and
 * an adjust of an HDR source works on the BT.709 picture the presentation's edit file holds, which is what the node plays.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { opSteps, outputFileName } from "@ingest/jobs/op-args.js";
import type { ProbeReport } from "@ingest/media-metadata.js";
import { coverArgs, probeArgs, readProbeOutput } from "@ingest/probe-command.js";
import type { ContainerOp } from "@shared/mini-tools/types.js";

import { editPicture } from "../edit-command.js";
import { decodedPicture, picture } from "../playback-command.js";
import { runSteps } from "../run-steps.js";

const dir = mkdtempSync(join(tmpdir(), "op-colours-"));
const COLOURS = ["C82828", "28A050", "2850C8"];

/**
 * Run one of the FFmpeg tools.
 * @param program - `ffmpeg` or `ffprobe`.
 * @param args - Its arguments.
 * @returns What it wrote to stdout.
 */
function run(program: string, args: readonly string[]): Buffer {
  return execFileSync(program, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/**
 * A file's probe, as the container reads one.
 * @param path - The file.
 * @returns The probe.
 */
function probe(path: string): ProbeReport {
  return { ...readProbeOutput(run("ffprobe", probeArgs(path, "own-file")).toString("utf8")), durationSeconds: 1 };
}

/**
 * The colour of a file's first frame at its middle, read as a player reads it.
 * @param path - The file.
 * @returns Red, green and blue.
 */
function shownColour(path: string): number[] {
  const out = JSON.parse(run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height,color_space,color_range", "-of", "json", path])
    .toString("utf8")) as { streams: { height: number; color_space?: string; color_range?: string }[] };
  const { height, color_space: tag, color_range: range } = out.streams[0]!;
  const matrix = tag === undefined || tag === "unknown" ? (height >= 720 ? "bt709" : "bt601") : tag === "smpte170m" || tag === "bt470bg" ? "bt601" : tag;
  const bytes = run("ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-vf",
    `scale=in_color_matrix=${matrix}:in_range=${range === "pc" ? "pc" : "tv"},format=rgb24,crop=2:2:iw/2:ih/2`, "-f", "rawvideo", "-"]);
  return [...bytes.subarray(0, 3)];
}

/**
 * Run one operation as the container does.
 * @param op - The operation.
 * @param params - Its params.
 * @param input - The source.
 * @param more - The files a join adds after it.
 * @returns The output's path.
 */
async function apply(op: ContainerOp, params: Record<string, unknown>, input: string, more: readonly string[] = []): Promise<string> {
  const work = mkdtempSync(join(dir, `${op}-`));
  const output = join(work, outputFileName(op, params));
  await runSteps(opSteps(op, params, input, output, work, probe(input), more.map((path) => ({ path, probe: probe(path) }))));
  return output;
}

/** How each source holds its picture: the filter that makes it and its encoder. */
const SOURCES: Record<string, { size: string; ext: string; args: string[] }> = {
  "BT.709 tagged 720p": { size: "1280x720", ext: "mp4", args: ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:range=tv", "-c:v", "libx264", "-crf", "0"] },
  "untagged 720p": { size: "1280x720", ext: "mp4", args: ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown", "-c:v", "libx264", "-crf", "0"] },
  "untagged 360p": { size: "640x360", ext: "mp4", args: ["-vf", "scale=out_color_matrix=bt601:out_range=tv,format=yuv420p,setparams=colorspace=unknown", "-c:v", "libx264", "-crf", "0"] },
  "full range 720p": { size: "1280x720", ext: "mp4", args: ["-vf", "scale=out_color_matrix=bt709:out_range=pc,format=yuv420p,setparams=colorspace=bt709:range=pc", "-c:v", "libx264", "-crf", "0", "-color_range", "pc"] },
  "RGB PNG 720p": { size: "1280x720", ext: "mov", args: ["-vf", "format=rgb24", "-c:v", "png"] },
  "RGB QuickTime Animation 720p": { size: "1280x720", ext: "mov", args: ["-vf", "format=rgb24", "-c:v", "qtrle"] },
  "RGB QuickTime Animation 360p": { size: "640x360", ext: "mov", args: ["-vf", "format=rgb24", "-c:v", "qtrle"] },
};

/**
 * Make a one-colour source.
 * @param kind - A key of {@link SOURCES}.
 * @param colour - Six hex digits.
 * @returns Its path.
 */
function source(kind: string, colour: string): string {
  const { size, ext, args } = SOURCES[kind]!;
  const path = join(mkdtempSync(join(dir, "source-")), `source.${ext}`);
  run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${colour}:s=${size}:r=10:d=0.4,format=gbrp`, ...args, path]);
  return path;
}

/** The matrices FFmpeg's scale converts no frame of, by the code H.264 names each with. */
const REFUSED_CODES = { ycgco: 8, bt2020c: 10, ictcp: 14 } as const;
const REFUSED = Object.keys(REFUSED_CODES) as (keyof typeof REFUSED_CODES)[];

/**
 * A one-colour BT.709 source tagged with a matrix FFmpeg's scale refuses; the node reads such a tag as BT.709.
 * @param matrix - The tag.
 * @param colour - Six hex digits.
 * @param format - Its pixel format.
 * @param pixel - Its sample aspect ratio.
 * @returns Its path.
 */
function refused(matrix: keyof typeof REFUSED_CODES, colour: string, format = "yuv420p", pixel = "1/1"): string {
  const path = join(mkdtempSync(join(dir, "source-")), "source.mp4");
  run("ffmpeg", ["-v", "error", "-y", "-i", source("BT.709 tagged 720p", colour), "-vf", `setsar=${pixel}`, "-c:v", "libx264", "-crf", "1", "-pix_fmt", format, "-bsf:v", `h264_metadata=matrix_coefficients=${REFUSED_CODES[matrix]}`, path]);
  return path;
}

/**
 * The largest difference between two colours.
 * @param a - One.
 * @param b - The other.
 * @returns The difference.
 */
function gap(a: readonly number[], b: readonly number[]): number {
  return Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));
}

// The container's FFmpeg is built with libvidstab; some local builds leave it out.
const HAS_VIDSTAB = run("ffmpeg", ["-hide_banner", "-filters"]).toString("utf8").includes("vidstabtransform");

/** Each tool that encodes a picture anew without meaning to change its colours. */
const TOOLS: [ContainerOp, Record<string, unknown>][] = [
  ["adjust", { value: {} }],
  // A warmth that changes nothing visible still sends the frame through RGB and back.
  ["adjust", { value: { temperature: 1 } }],
  ["speed", { rate: 2 }],
  ["crop", { rect: { x: 0, y: 0, w: 400, h: 300 } }],
  ...(HAS_VIDSTAB ? [["stabilize", { shakiness: 5, smoothing: 10 }] satisfies [ContainerOp, Record<string, unknown>]] : []),
];

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the colours a re-encoding container tool writes", () => {
  describe.each(Object.keys(SOURCES))("from a %s source", (kind) => {
    it.each(TOOLS)("%s with %o shows the source's own", async (op, params) => {
      for (const colour of COLOURS) {
        const input = source(kind, colour);
        // A source without sound has no track for a speed's sound filter.
        const output = await apply(op, params, op === "speed" ? withSound(input) : input);
        const want = [0, 2, 4].map((at) => parseInt(colour.slice(at, at + 2), 16));
        // Three levels for the source's own 8-bit encode and three for the 8-bit RGB round trip; a wrong matrix is 13 off.
        expect(gap(shownColour(output), want), `${colour} came out as ${shownColour(output).join(",")}`).toBeLessThanOrEqual(6);
      }
    }, 60_000);
  });

  it("lights a full-range source as it lights a limited-range one", async () => {
    const [full, limited] = await Promise.all(["full range 720p", "BT.709 tagged 720p"].map(async (kind) =>
      shownColour(await apply("adjust", { value: { exposure: 40 } }, source(kind, "808080")))));
    expect(gap(full!, limited!), `${full!.join(",")} against ${limited!.join(",")}`).toBeLessThanOrEqual(3);
  }, 60_000);

  it.each(["RGB QuickTime Animation 720p", "RGB QuickTime Animation 360p"])("keeps the colours of a transparent %s source", async (kind) => {
    const { size } = SOURCES[kind]!;
    const input = join(mkdtempSync(join(dir, "source-")), "source.mov");
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0xC82828@0.5:s=${size}:r=10:d=0.4,format=argb`, "-c:v", "qtrle", input]);
    const output = await apply("adjust", { value: {}, output_format: "webm", output_crf: 18 }, input);
    expect(gap(shownColour(output), [0xc8, 0x28, 0x28]), shownColour(output).join(",")).toBeLessThanOrEqual(5);
  }, 60_000);

  // The sliders preview a 4:2:0 frame, so a finer chroma would come out of a blur and a warmth with harder colour edges.
  it("grades a 4:4:4 source as the 4:2:0 picture the node plays", async () => {
    const [coarse, fine] = await Promise.all(["yuv420p", "yuv444p"].map(async (format) => {
      const input = join(mkdtempSync(join(dir, "source-")), "source.mp4");
      run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=10:d=0.4", "-vf", `scale=out_color_matrix=bt601:out_range=tv,format=yuv420p,format=${format},setparams=colorspace=smpte170m:range=tv`,
        "-c:v", "libx264", "-crf", "0", input]);
      return run("ffmpeg", ["-v", "error", "-i", await apply("adjust", { value: { noiseReduction: 100, temperature: 100 } }, input), "-frames:v", "1", "-vf", "scale=in_color_matrix=bt601:in_range=tv,format=rgb24", "-f", "rawvideo", "-"]);
    }));
    expect(fine!.reduce((sum, value, at) => sum + Math.abs(value - coarse![at]!), 0) / fine!.length).toBeLessThan(2);
  }, 60_000);

  // A crop changes no colour, so it leaves these codes and their tag as they are.
  it.each(REFUSED.flatMap((name) => [["yuv420p", "1/1"], ["yuv420p10le", "1/1"], ["yuv444p", "1/1"], ["yuv420p", "4/3"]].map(([format, pixel]) => [name, format!, pixel!] as const)))("crops a %s source in %s with %s pixels and keeps its tag", async (name, format, pixel) => {
    const tagged = refused(name, "C82828", format, pixel);
    const output = await apply("crop", { rect: { x: 0, y: 0, w: 400, h: 300 } }, tagged);
    expect(run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,pix_fmt,color_space", "-of", "csv=p=0", output]).toString("utf8").trim()).toBe(`400,300,yuv420p,${name}`);
    const levels = (path: string): number[] => [...run("ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-vf", "setparams=colorspace=bt709,format=yuv444p,crop=1:1:100:100", "-f", "rawvideo", "-"])];
    expect(gap(levels(output), levels(tagged))).toBeLessThanOrEqual(2);
  }, 60_000);

  describe.each(REFUSED)("from a source tagged %s", (matrix) => {
    const want = [200, 40, 40];

    it.each([...TOOLS.filter(([op]) => op !== "crop"), ["join", { crossfade: 0 }] satisfies [ContainerOp, Record<string, unknown>]])("%s with %o shows the colour the node does", async (op, params) => {
      for (const [format, pixel] of [["yuv420p", "1/1"], ["yuv420p10le", "4/3"]] as const) {
        const input = withSound(refused(matrix, "C82828", format, pixel));
        const output = await apply(op, params, input, op === "join" ? [input] : []);
        expect(gap(shownColour(output), want), `${format}: ${shownColour(output).join(",")}`).toBeLessThanOrEqual(6);
      }
    }, 60_000);

    it("turns into HDR", async () => {
      const [got, plain] = await Promise.all([refused(matrix, "C82828"), source("BT.709 tagged 720p", "C82828")].map(async (input) =>
        [...run("ffmpeg", ["-v", "error", "-i", await apply("hdr", { transfer: "pq" }, input), "-frames:v", "1", "-vf", "zscale=m=gbr:r=full,format=gbrp10le,format=rgb24,crop=2:2:100:100", "-f", "rawvideo", "-"]).subarray(0, 3)]));
      expect(gap(got!, plain!)).toBeLessThanOrEqual(3);
    }, 60_000);

    it("shows it on its cover", () => {
      const input = refused(matrix, "C82828");
      const png = execFileSync("ffmpeg", coverArgs(input, "own-file", probe(input)), { maxBuffer: 1 << 26 });
      expect(gap([...execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-vf", "format=rgb24,crop=2:2:100:100", "-f", "rawvideo", "-"], { input: png }).subarray(0, 3)], want)).toBeLessThanOrEqual(6);
    });

    const target = { width: 320, height: 180, displayRect: null, colorMatrix: "bt709", toneMap: "none", crf: 18, preset: "medium" } as const;
    const colours = { matrix: "bt709", transfer: "bt709", primaries: "bt709", range: "tv", chromaLocation: "left" } as const;
    it.each([
      ["an opaque playback file", picture({ ...target, alpha: "none" }, "tv", "p"), 100],
      ["a padded playback file", picture({ ...target, height: 200, displayRect: { x: 0, y: 0, width: 320, height: 180 }, alpha: "none" }, "tv", "p"), 100],
      ["a packed playback file", picture({ ...target, width: 720, alpha: "packed" }, "tv", "p"), 100],
      ["a transparent split output", picture({ ...target, format: "webm-vp9", alpha: "straight" }, "tv", "p"), 100],
      ["a still", decodedPicture("bt709", "tv", 320, 180, { format: "rgb24" }), 100],
      ["an edit file", editPicture(colours, "none", "edit_h264_intra_8bit_420", false), 100],
      ["a transparent edit file", editPicture(colours, "none", "edit_prores", false), 100],
    ] as const)("shows it in %s", (_name, chain, at) => {
      const bytes = run("ffmpeg", ["-v", "error", "-i", refused(matrix, "C82828"), "-frames:v", "1", "-filter_complex", `[0:v]${chain},scale=in_color_matrix=bt709:in_range=tv,format=rgb24,crop=2:2:${at}:${at}[v]`, "-map", "[v]", "-f", "rawvideo", "-"]);
      expect(gap([...bytes.subarray(0, 3)], want), [...bytes.subarray(0, 3)].join(",")).toBeLessThanOrEqual(6);
    });

    it.each(["edit_h264_intra_8bit_420", "edit_prores"] as const)("tone maps it into an HDR source's %s file", (tier) => {
      const chain = editPicture({ ...colours, transfer: "smpte2084", primaries: "bt2020" }, "sdr-bt709", tier, false);
      const [got, plain] = [refused(matrix, "C82828", "yuv420p10le"), source("BT.709 tagged 720p", "C82828")].map((input) =>
        [...run("ffmpeg", ["-v", "error", "-i", input, "-frames:v", "1", "-vf", `${chain},scale=in_color_matrix=bt709:in_range=tv,format=rgb24,crop=2:2:100:100`, "-f", "rawvideo", "-"]).subarray(0, 3)]);
      expect(gap(got!, plain!)).toBeLessThanOrEqual(3);
    });
  });

  // An untagged 360p source is BT.601 on the node; HDR read it as BT.709.
  it("reads an untagged small source as the node does when it turns it into HDR", async () => {
    const [untagged, rgb] = await Promise.all(["untagged 360p", "RGB QuickTime Animation 360p"].map(async (kind) => {
      const output = await apply("hdr", { transfer: "pq" }, source(kind, "C82828"));
      return [...run("ffmpeg", ["-v", "error", "-i", output, "-frames:v", "1", "-vf", "zscale=m=gbr:r=full,format=gbrp10le,format=rgb48le,crop=2:2:100:100", "-f", "rawvideo", "-"]).subarray(0, 6)]
        .filter((_, index) => index % 2 === 1);
    }));
    expect(gap(untagged!, rgb!), `${untagged!.join(",")} against ${rgb!.join(",")}`).toBeLessThanOrEqual(2);
  }, 60_000);
});

/**
 * A source with a silent track beside its picture.
 * @param path - The source.
 * @returns The new file's path.
 */
function withSound(path: string): string {
  const out = path.replace(/source\.(\w+)$/u, "sound.$1");
  run("ffmpeg", ["-v", "error", "-y", "-i", path, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-shortest", "-c:v", "copy", "-c:a", "aac", out]);
  return out;
}

// A cut-out holds any colour under its transparent pixels, mostly black; nobody sees it, so a tool that reads a pixel's
// neighbours, or halves the chroma, weighs each as much as it is opaque, as the adjust's preview does (inner#1615).
describe("the edge of a cut-out", () => {
  /** The last opaque column, the first of a chroma pair, so the pair is half transparent. */
  const EDGE = 320;
  const RED = [216, 26, 26];

  /**
   * A cut-out, opaque up to {@link EDGE} and transparent black after it.
   * @param colour - Its red, green, blue and alpha, opaque without one.
   * @param encode - Its encoder; an RGB file by default.
   * @param size - Its size.
   * @returns Its path.
   */
  function cutOut(colour: readonly number[], encode: { ext: string; args: string[] } = { ext: "mov", args: ["-c:v", "qtrle"] }, size = "640x360"): string {
    const path = join(mkdtempSync(join(dir, "source-")), `source.${encode.ext}`);
    const plane = (value: number): string => `'if(lte(X,${EDGE}),${value},0)'`;
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=${size}:r=10:d=0.4,format=argb,geq=r=${plane(colour[0]!)}:g=${plane(colour[1]!)}:b=${plane(colour[2]!)}:a=${plane(colour[3] ?? 255)}`,
      ...encode.args, path]);
    return path;
  }

  /**
   * The pixels of one row of a result.
   * @param path - The result.
   * @param from - The first column.
   * @param count - How many.
   * @param at - The second it is read at.
   * @returns Each one's red, green, blue and alpha.
   */
  function row(path: string, from: number, count: number, at = 0): number[][] {
    // One value of chroma to each pair of pixels, as the presentation's decoder and players read a 4:2:0 frame.
    const bytes = run("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", path, "-ss", String(at), "-frames:v", "1", "-vf", `scale=in_color_matrix=bt601:in_range=tv:flags=neighbor,format=rgba,crop=${count}:2:${from}:170`, "-f", "rawvideo", "-"]);
    return Array.from({ length: count }, (_, x) => [...bytes.subarray(x * 4, x * 4 + 4)]);
  }

  /**
   * Check that every pixel up to the edge has the colour of the one furthest inside.
   * @param seen - The pixels, from the inside out.
   * @param faint - The alpha a pixel needs to count.
   */
  function expectOneColour(seen: readonly number[][], faint = 64): void {
    const held = seen.filter((pixel) => pixel[3]! > faint);
    expect(held.length, JSON.stringify(seen)).toBeGreaterThanOrEqual(16);
    for (const pixel of held) expect(gap(pixel.slice(0, 3), held[0]!.slice(0, 3)), JSON.stringify(held)).toBeLessThanOrEqual(12);
  }

  /**
   * How much a file's opaque middle varies: the standard deviation of one plane's codes.
   * @param path - The file.
   * @param decoder - Decoder options before the input.
   * @param plane - The plane.
   * @returns The deviation.
   */
  function contrast(path: string, decoder: readonly string[], plane: "y" | "u" = "y"): number {
    const bytes = run("ffmpeg", ["-v", "error", ...decoder, "-i", path, "-frames:v", "1", "-vf", `extractplanes=${plane},crop=${plane === "y" ? "200:200:50:80" : "100:100:25:40"}`, "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
    const mean = bytes.reduce((sum, value) => sum + value, 0) / bytes.length;
    return Math.sqrt(bytes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / bytes.length);
  }

  /**
   * A result's picture stream as ffprobe reads it.
   * @param path - The result.
   * @returns The stream's facts.
   */
  function streamOf(path: string): Record<string, string | number> {
    const out = JSON.parse(run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,sample_aspect_ratio,color_space,color_transfer,color_primaries,color_range", "-of", "json", path])
      .toString("utf8")) as { streams: Record<string, string | number>[] };
    return out.streams[0]!;
  }

  /**
   * Run one operation on a cut-out as the container does.
   * @param op - The operation.
   * @param params - Its params.
   * @param input - The source.
   * @param extra - A join's further clips.
   * @returns The output's path.
   */
  async function transparent(op: ContainerOp, params: Record<string, unknown>, input: string, extra: readonly string[] = []): Promise<string> {
    const work = mkdtempSync(join(dir, `${op}-`));
    const all = { ...params, output_format: "webm", output_crf: 4 };
    const output = join(work, outputFileName(op, all));
    await runSteps(opSteps(op, all, input, output, work, probe(input), extra.map((path) => ({ path, probe: probe(path) }))));
    return output;
  }

  const FILTERS = [{}, { noiseReduction: 100 }, { sharpness: 100 }, { clarity: 100 }, { temperature: 1 }, { noiseReduction: 50, sharpness: 60, clarity: 60 }];
  const EDITS: [ContainerOp, Record<string, unknown>][] = [
    ...FILTERS.map((value) => ["adjust", { value }] satisfies [ContainerOp, Record<string, unknown>]),
    ["speed", { rate: 2, output_fps: 10 }],
    ["cut", { range: { start: 0, end: 0.3 } }],
    ...(HAS_VIDSTAB ? [["stabilize", { shakiness: 5, smoothing: 10 }] satisfies [ContainerOp, Record<string, unknown>]] : []),
  ];

  it.each(EDITS)("keeps its colour through %s with %o", async (op, params) => {
    const input = cutOut(RED);
    expectOneColour(row(await transparent(op, params, op === "adjust" || op === "stabilize" ? input : withSound(input)), EDGE - 20, 32));
  }, 60_000);

  it("keeps its colour through a crop that leaves the edge on an odd column", async () => {
    expectOneColour(row(await transparent("crop", { rect: { x: 20, y: 0, w: 600, h: 300 } }, cutOut(RED)), EDGE - 40, 32));
  }, 60_000);

  // `crop` starts on an odd column here: the picture moves by one pixel under the chroma grid.
  it("keeps its colour through a crop that starts on an odd column", async () => {
    expectOneColour(row(await transparent("crop", { rect: { x: 21, y: 0, w: 600, h: 300 } }, cutOut(RED)), EDGE - 41, 32));
  }, 60_000);

  it.each([
    ["an odd size", "641x361", []],
    ["pixels that are not square", "480x360", ["-vf", "setsar=4/3"]],
  ])("keeps its colour, square pixels and an even size from a source with %s", async (_name, size, args) => {
    const output = await transparent("adjust", { value: { exposure: 10 } }, cutOut(RED, { ext: "mov", args: [...args, "-c:v", "qtrle"] }, size));
    expect(streamOf(output)).toMatchObject({ width: 640, height: 360, sample_aspect_ratio: "1:1" });
    const edge = size === "480x360" ? Math.round((EDGE * 4) / 3) : EDGE;
    expectOneColour(row(output, edge - 24, 36), 16);
  }, 60_000);

  it.skipIf(!HAS_VIDSTAB)("moves a shaking cut-out's colour and alpha together", async () => {
    const input = join(mkdtempSync(join(dir, "source-")), "source.mov");
    const plane = (value: number): string => `'if(lte(X,${EDGE}+6*mod(N,2)),${value},0)'`;
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=640x360:r=10:d=1,format=argb,geq=r=${plane(RED[0]!)}:g=${plane(RED[1]!)}:b=${plane(RED[2]!)}:a=${plane(255)}`, "-c:v", "qtrle", input]);
    const output = await transparent("stabilize", { shakiness: 5, smoothing: 10 }, input);
    for (const at of [0.3, 0.4]) expectOneColour(row(output, EDGE - 24, 40, at));
  }, 60_000);

  it("makes a one-pixel side two", async () => {
    expect(streamOf(await transparent("adjust", { value: { exposure: 10 } }, cutOut(RED, undefined, "1x360")))).toMatchObject({ width: 2, height: 360 });
  }, 60_000);

  // A 16-bit edge on a picture whose colour is 10 bits deep: dither on the way down would leave its middle at 253 and 254.
  it.each([["adjust", { value: { exposure: 10 } }], ["adjust", { value: { grain: 50 } }], ["crop", { rect: { x: 0, y: 0, w: 600, h: 300 } }]] as const)("keeps the middle of a 10-bit source opaque through %s", async (op, params) => {
    const deep = { ext: "mov", args: ["-vf", "scale=out_color_matrix=bt601:out_range=tv,format=yuva444p10le,setparams=colorspace=smpte170m:range=tv", "-c:v", "prores_ks", "-profile:v", "4444"] };
    const bytes = run("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", await transparent(op, params, cutOut(RED, deep)), "-frames:v", "1", "-vf", "alphaextract,crop=100:100:100:100", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
    expect(Math.min(...bytes)).toBe(255);
  }, 60_000);

  // FFmpeg 8.0.1's `unsharp` does next to nothing above 8 bits, which an edge alone does not show.
  it.each([{ sharpness: 100 }, { clarity: 100 }])("sharpens its middle as much as an opaque video's, %o", async (value) => {
    const input = join(mkdtempSync(join(dir, "source-")), "source.webm");
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=640x360:r=10:d=0.4,format=yuva420p,geq=lum='125+30*sin(X*0.9)*cos(Y*0.7)':cb=128:cr=128:a='if(lte(X,320),255,0)'",
      "-c:v", "libvpx-vp9", "-lossless", "1", "-auto-alt-ref", "0", input]);
    const work = mkdtempSync(join(dir, "opaque-"));
    const opaque = join(work, "out.mp4");
    await runSteps(opSteps("adjust", { value }, input, opaque, work, probe(input)));
    const vp9 = ["-c:v", "libvpx-vp9"];
    const [plain, want, got] = [contrast(input, vp9), contrast(opaque, []), contrast(await transparent("adjust", { value }, input), vp9)];
    expect(want).toBeGreaterThan(plain * 1.15);
    expect(Math.abs(got - want), `${got} against ${want}, ${plain} before`).toBeLessThanOrEqual((want - plain) * 0.15);
  }, 60_000);

  it("takes as much colour noise out of its middle as out of an opaque video's", async () => {
    const input = join(mkdtempSync(join(dir, "source-")), "source.webm");
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=640x360:r=10:d=0.4,format=yuva420p,geq=lum=125:cb='128+40*sin(X*0.9)*cos(Y*0.7)':cr=128:a='if(lte(X,320),255,0)'",
      "-c:v", "libvpx-vp9", "-lossless", "1", "-auto-alt-ref", "0", input]);
    const work = mkdtempSync(join(dir, "opaque-"));
    const opaque = join(work, "out.mp4");
    const value = { noiseReduction: 50 };
    await runSteps(opSteps("adjust", { value }, input, opaque, work, probe(input)));
    const vp9 = ["-c:v", "libvpx-vp9"];
    const [plain, want, got] = [contrast(input, vp9, "u"), contrast(opaque, [], "u"), contrast(await transparent("adjust", { value }, input), vp9, "u")];
    expect(want).toBeLessThan(plain * 0.6);
    expect(Math.abs(got - want), `${got} against ${want}, ${plain} before`).toBeLessThanOrEqual(plain * 0.1);
  }, 60_000);

  it("keeps its colour when a join fits it into another clip's frame", async () => {
    const first = withSound(cutOut(RED, undefined, "480x270"));
    // The second clip, from the first's probed second on, is the one made smaller.
    const output = await transparent("join", { crossfade: 0, output_fps: 10 }, first, [withSound(cutOut(RED, undefined, "640x360"))]);
    for (const at of [0, 1.2]) expectOneColour(row(output, EDGE * (at === 0 ? 1 : 0.75) - 24, 36, at));
  }, 60_000);

  // The result names one matrix, the first clip's; an RGB clip of another height would have been written with its own.
  it("shows a second clip's own colour when its height stands for another matrix", async () => {
    const output = await transparent("join", { crossfade: 0, output_fps: 10 }, withSound(cutOut(RED)), [withSound(cutOut([40, 160, 80], undefined, "1280x720"))]);
    expect(gap(row(output, 60, 1, 1.2)[0]!.slice(0, 3), [40, 160, 80])).toBeLessThanOrEqual(6);
  }, 60_000);

  // Halfway through, one clip shows and the other is transparent black, which must not darken it.
  it("keeps its colour while a join fades it into a transparent clip", async () => {
    const [first, second] = [cutOut(RED), cutOut([0, 0, 0, 0])].map(withSound);
    const output = await transparent("join", { crossfade: 0.2, output_fps: 10 }, first!, [second!]);
    const [before, during] = [0, 0.9].map((at) => row(output, 100, 1, at)[0]!);
    expect(during![3]).toBeGreaterThan(60);
    expect(during![3]).toBeLessThan(200);
    expect(gap(during!.slice(0, 3), before!.slice(0, 3)), `${during!.join(",")} against ${before!.join(",")}`).toBeLessThanOrEqual(6);
  }, 60_000);

  // A resize with negative weights overshoots at an edge between a colour and nothing.
  it.each(["an odd size", "a join"])("grows no rim of another colour around a round cut-out through %s", async (way) => {
    const joined = way === "a join";
    const [width, height] = joined ? [640, 360] : [641, 361];
    const input = join(mkdtempSync(join(dir, "source-")), "source.mov");
    const disc = (level: number): string => `'if(lt(hypot(X-320.5,Y-180.5),120),${level},0)'`;
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=${width}x${height}:r=10:d=0.4,format=argb,geq=r=${disc(214)}:g=${disc(120)}:b=${disc(60)}:a=${disc(255)}`, "-c:v", "qtrle", input]);
    const output = joined ? await transparent("join", { crossfade: 0, output_fps: 10 }, withSound(cutOut(RED, undefined, "480x270")), [withSound(input)]) : await transparent("adjust", { value: {} }, input);
    const { width: across, height: down } = streamOf(output) as { width: number; height: number };
    const bytes = run("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", output, "-ss", joined ? "1.2" : "0", "-frames:v", "1", "-vf", "scale=in_color_matrix=bt601:in_range=tv:flags=neighbor,format=rgba", "-f", "rawvideo", "-"]);
    const pixel = (at: number): number[] => [...bytes.subarray(at * 4, at * 4 + 4)];
    const middle = pixel((down / 2) * across + across / 2);
    const off = Array.from({ length: across * down }, (_, at) => pixel(at)).filter((seen) => seen[3]! > 64 && gap(seen.slice(0, 3), middle.slice(0, 3)) > 12);
    expect(off.length, JSON.stringify(off.slice(0, 5))).toBeLessThanOrEqual(8);
  }, 60_000);

  // Drawn over black, no pixel is brighter than the flat picture: a sharpen that reads the hidden colour rings at the edge.
  it.each([{ noiseReduction: 100 }, { sharpness: 100 }, { clarity: 100 }])("grows no bright rim on a compressed round cut-out, and keeps its middle opaque, %o", async (value) => {
    const input = join(mkdtempSync(join(dir, "source-")), "source.webm");
    const disc = (level: number): string => `'if(lt(hypot(X-320.5,Y-180.5),120),${level},0)'`;
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=640x360:r=10:d=0.4,format=argb,geq=r=${disc(160)}:g=${disc(130)}:b=${disc(100)}:a=${disc(255)}`,
      "-vf", "scale=out_color_matrix=bt601:out_range=tv,format=yuva420p,setparams=colorspace=smpte170m:range=tv", "-c:v", "libvpx-vp9", "-crf", "18", "-b:v", "0", "-auto-alt-ref", "0", input]);
    const bytes = run("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", await transparent("adjust", { value }, input), "-frames:v", "1", "-vf", "scale=in_color_matrix=bt601:in_range=tv,format=rgba", "-f", "rawvideo", "-"]);
    const light = Array.from({ length: 640 * 360 }, (_, i) => ((0.299 * bytes[i * 4]! + 0.587 * bytes[i * 4 + 1]! + 0.114 * bytes[i * 4 + 2]!) * bytes[i * 4 + 3]!) / 255);
    const flat = light[180 * 640 + 320]!;
    expect(light.filter((level) => level > flat + 12).length).toBeLessThanOrEqual(8);
    expect(bytes[(180 * 640 + 320) * 4 + 3]).toBe(255);
  }, 60_000);

  it("keeps a dark, partly transparent colour dark under a noise reduction", async () => {
    const input = cutOut([20, 20, 160, 200]);
    const [plain, soft] = await Promise.all([{ exposure: -50 }, { exposure: -50, noiseReduction: 100 }].map(async (value) => row(await transparent("adjust", { value }, input), 100, 1)[0]!));
    expect(gap(soft!, plain!), `${soft!.join(",")} against ${plain!.join(",")}`).toBeLessThanOrEqual(3);
  }, 60_000);

  // `vignette` darkens RGB codes after a mix of channels and YUV ones without it, as it does on an opaque video.
  it.each([{ vignette: 100 }, { temperature: 40, vignette: 100 }])("grades its middle as an opaque video's, %o", async (value) => {
    const input = cutOut([200, 120, 60]);
    const work = mkdtempSync(join(dir, "opaque-"));
    const opaque = join(work, "out.mp4");
    await runSteps(opSteps("adjust", { value }, input, opaque, work, probe(input)));
    const bytes = run("ffmpeg", ["-v", "error", "-i", opaque, "-frames:v", "1", "-vf", "scale=in_color_matrix=bt601:in_range=tv:flags=neighbor,format=rgba,crop=32:2:10:180", "-f", "rawvideo", "-"]);
    for (const [x, pixel] of row(await transparent("adjust", { value }, input), 10, 32).entries()) {
      expect(gap(pixel.slice(0, 3), [...bytes.subarray(x * 4, x * 4 + 3)]), `${pixel.join(",")} at ${x}`).toBeLessThanOrEqual(6);
    }
  }, 60_000);

  it.each([["adjust", { value: {} }], ["adjust", { value: { noiseReduction: 30 } }], ["adjust", { value: { sharpness: 30 } }], ["crop", { rect: { x: 0, y: 0, w: 600, h: 300 } }]] as const)("keeps its colour tags, %s %o", async (op, params) => {
    const tagged = { ext: "mov", args: ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv", "-c:v", "prores_ks", "-profile:v", "4444"] };
    expect(streamOf(await transparent(op, params, cutOut(RED, tagged)))).toMatchObject({ color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" });
  }, 60_000);
});

describe("an adjust of an HDR source", () => {
  const CHART = "testsrc2=s=640x360:r=10:d=0.4";

  /**
   * An HDR source of the chart.
   * @param transfer - Its transfer.
   * @param alpha - Whether its right half is transparent, in ProRes.
   * @param primaries - Its primaries tag, null for none.
   * @returns Its path.
   */
  function hdrSource(transfer: "smpte2084" | "arib-std-b67", alpha: boolean, primaries: string | null): string {
    // MOV writes its colour tags together or not at all.
    const path = join(mkdtempSync(join(dir, "hdr-")), !alpha ? "source.mp4" : primaries === null ? "source.mkv" : "source.mov");
    const to = `zscale=min=709:pin=bt709:tin=bt709:t=linear:npl=203:p=bt709,format=${alpha ? "gbrapf32le" : "gbrpf32le"},zscale=p=bt2020:t=${transfer}:m=bt2020nc:r=tv:npl=203,setparams=color_primaries=${primaries ?? "unknown"}`;
    const video = alpha
      ? ["-vf", `format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lt(X,320),255,0)',${to},format=yuva444p10le`, "-c:v", "prores_ks", "-profile:v", "4444"]
      : ["-vf", `format=yuv420p,${to},format=yuv420p10le`, "-c:v", "libx265", "-x265-params", "log-level=none:lossless=1"];
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", CHART, ...video, "-color_primaries", primaries ?? "unknown", "-color_trc", transfer, "-colorspace", "bt2020nc", path]);
    return path;
  }

  /**
   * A file's first frame as RGB.
   * @param path - The file.
   * @param filter - What turns its frame into the picture shown.
   * @returns The left half's bytes.
   */
  function leftHalf(path: string, filter: string): Buffer {
    return run("ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-vf", `${filter},scale=in_color_matrix=bt709:in_range=tv,format=rgb24,crop=320:360:0:0`, "-f", "rawvideo", "-"]);
  }

  it.each([
    ["smpte2084", false, "bt2020"], ["arib-std-b67", false, "bt2020"], ["smpte2084", true, "bt2020"], ["smpte2084", false, null], ["arib-std-b67", true, null],
  ] as const)("works on the picture the node plays, %s, transparent %s, primaries %s", async (transfer, alpha, primaries) => {
    const input = hdrSource(transfer, alpha, primaries);
    expect(probe(input).streams[0]!.colorPrimaries ?? "unknown").toBe(primaries ?? "unknown");
    const output = await apply("adjust", { value: {}, ...(alpha && { output_format: "webm", output_crf: 10 }) }, input);
    const played = editPicture({ matrix: "bt2020nc", transfer, primaries, range: "tv", chromaLocation: "left" }, "sdr-bt709", alpha ? "edit_prores" : "edit_h264_intra_8bit_420", false);
    const [got, want] = [leftHalf(output, "null"), leftHalf(input, played)];
    expect(got.length).toBe(want.length);
    expect(got.reduce((sum, value, index) => sum + Math.abs(value - want[index]!), 0) / got.length).toBeLessThan(3);
    const tags = JSON.parse(run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_space,color_transfer,color_primaries,color_range", "-of", "json", output])
      .toString("utf8")) as { streams: Record<string, string>[] };
    expect(tags.streams[0]).toMatchObject({ color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" });
  }, 60_000);

  // Sides made even before the tone map mix the transparent half's black into the last opaque columns.
  it.each([["adjust", { value: {}, output_format: "webm", output_crf: 4 }], ["hdr", { transfer: "hlg", output_format: "mov" }]] as const)("keeps the edge of an odd-sized cut-out through %s", async (op, params) => {
    const input = join(mkdtempSync(join(dir, "hdr-")), "source.mov");
    run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0xD81A1A:s=641x361:r=10:d=0.4", "-vf",
      "format=gbrap,geq=r='if(lte(X,320),r(X,Y),0)':g='if(lte(X,320),g(X,Y),0)':b='if(lte(X,320),b(X,Y),0)':a='if(lte(X,320),255,0)',zscale=tin=bt709:pin=bt709:min=gbr:t=linear:npl=203:p=bt709,format=gbrapf32le," +
      "zscale=p=bt2020:t=smpte2084:m=bt2020nc:r=tv:npl=203,format=yuva444p10le",
      "-c:v", "prores_ks", "-profile:v", "4444", "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", input]);
    const output = await apply(op, params, input);
    const bytes = run("ffmpeg", ["-v", "error", ...(op === "adjust" ? ["-c:v", "libvpx-vp9"] : []), "-i", output, "-frames:v", "1", "-vf", "scale=flags=neighbor,format=yuva444p,format=rgba,crop=40:2:290:180", "-f", "rawvideo", "-"]);
    const seen = Array.from({ length: 40 }, (_, x) => [...bytes.subarray(x * 4, x * 4 + 4)]).filter((pixel) => pixel[3]! > 64);
    expect(seen.length).toBeGreaterThanOrEqual(28);
    for (const pixel of seen) expect(gap(pixel.slice(0, 3), seen[0]!.slice(0, 3)), JSON.stringify(seen)).toBeLessThanOrEqual(12);
  }, 60_000);
});
