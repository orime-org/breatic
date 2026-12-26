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
import { probeArgs, readProbeOutput } from "@ingest/probe-command.js";
import type { ContainerOp } from "@shared/mini-tools/types.js";

import { editPicture } from "../edit-command.js";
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
 * @returns The output's path.
 */
async function apply(op: ContainerOp, params: Record<string, unknown>, input: string): Promise<string> {
  const work = mkdtempSync(join(dir, `${op}-`));
  const output = join(work, outputFileName(op, params));
  await runSteps(opSteps(op, params, input, output, work, probe(input)));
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

  // A cut-out holds any colour under its transparent pixels, mostly black; the preview leaves it out, as nobody sees it.
  it.each([{ noiseReduction: 100 }, { sharpness: 100 }, { clarity: 100 }, { noiseReduction: 50, sharpness: 60, clarity: 60 }])(
    "keeps the colour under the transparent pixels out of the edge of a cut-out, %o", async (value) => {
      const input = join(mkdtempSync(join(dir, "source-")), "source.mov");
      run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0xC89678:s=640x360:r=10:d=0.4,format=argb,geq=r='if(lt(X,320),200,0)':g='if(lt(X,320),150,0)':b='if(lt(X,320),120,0)':a='if(lt(X,320),255,0)'",
        "-c:v", "qtrle", input]);
      const output = await apply("adjust", { value, output_format: "webm", output_crf: 4 }, input);
      const row = run("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", output, "-frames:v", "1", "-vf", "scale=in_color_matrix=bt601:in_range=tv,format=rgba,crop=24:2:300:180", "-f", "rawvideo", "-"]);
      const pixels = Array.from({ length: 24 }, (_, x) => [...row.subarray(x * 4, x * 4 + 4)]);
      const seen = pixels.filter((pixel) => pixel[3]! > 64).map((pixel) => pixel.slice(0, 3));
      expect(seen.length).toBeGreaterThanOrEqual(18);
      for (const colour of seen) expect(gap(colour, seen[0]!), JSON.stringify(seen)).toBeLessThanOrEqual(8);
    }, 60_000);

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
});
