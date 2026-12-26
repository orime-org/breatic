// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ffmpeg runs each mini-tool container operation makes (inner#888 §8.3).
 * Crop, speed, cut, adjust and audio denoise keep the filters the worker's
 * handlers used; stabilisation is two vidstab passes and HDR is zscale into
 * BT.2020 with PQ or HLG at 10 bits.
 */

import { describe, expect, it } from "vitest";
import { buildAdjustVideoFilter, defaultAdjustValue } from "@breatic/shared";

import { inputRefusal, opRuns, opSteps, outputRefusal, type RunStep } from "@ingest/jobs/op-args.js";
import { editPicture } from "@ingest/container/edit-command.js";
import type { ProbeReport } from "@ingest/media-metadata.js";

const IN = "/tmp/job/source";
const OUT = "/tmp/job/out.mp4";
const WORK = "/tmp/job";
const EVEN = "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
const YUV = "yuv420p|yuv422p|yuv444p|yuv420p10le|yuv422p10le|yuv444p10le|yuv420p12le|yuv422p12le|yuv444p12le";
const YUVA = "yuva420p|yuva422p|yuva444p|yuva420p10le|yuva422p10le|yuva444p10le|yuva422p12le|yuva444p12le";

/**
 * The first step of a run that encodes its picture anew: even sides, the source's own matrix at limited range, tagged.
 * @param matrix - The matrix, as `scale` names it.
 * @param tag - The same matrix as a colour tag.
 * @param formats - The formats the frames may leave in.
 * @returns The filter text.
 */
function pinned(matrix = "bt601", tag = "smpte170m", formats = YUV): string {
  return `scale=trunc(iw/2)*2:trunc(ih/2)*2:in_color_matrix=${matrix}:out_color_matrix=${matrix}:out_range=tv,format=${formats},setsar=1,setparams=colorspace=${tag}:range=tv`;
}
const PINNED = pinned();

/**
 * The value after a flag in one run.
 * @param args - The run's arguments.
 * @param flag - The flag.
 * @returns What follows it.
 */
function after(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
}

describe("opRuns", () => {
  it("crops to the rectangle on even sizes, keeping the sound", () => {
    const [run] = opRuns("crop", { aspect: "free", rect: { x: 11, y: 5, w: 641, h: 361 } }, IN, OUT, WORK, videoProbe());
    expect(after(run!, "-vf")).toBe(`crop=640:360:11:5,${PINNED}`);
    expect(after(run!, "-c:a")).toBe("copy");
    expect(run!.at(-1)).toBe(OUT);
  });

  it("changes speed on both tracks, chaining atempo past its range", () => {
    const [fast] = opRuns("speed", { rate: 2 }, IN, OUT, WORK, videoProbe());
    expect(after(fast!, "-filter:v")).toBe(`${PINNED},setpts=PTS/2.000000`);
    expect(after(fast!, "-filter:a")).toBe("atempo=2.000000");
    const [slow] = opRuns("speed", { rate: 0.25 }, IN, OUT, WORK, videoProbe());
    expect(after(slow!, "-filter:a")).toBe("atempo=0.500000,atempo=0.500000");
  });

  it("holds a transparent speed-up to the rate admission froze, and leaves a slow-down and an opaque run as they were", () => {
    const transparent = { output_format: "webm", output_crf: 18, output_fps: 30 };
    const [fast] = opRuns("speed", { rate: 4, ...transparent }, IN, OUT, WORK, videoProbe());
    expect(after(fast!, "-filter:v")).toBe(`${pinned("bt601", "smpte170m", YUVA)},setpts=PTS/4.000000,fps=30`);
    const [slow] = opRuns("speed", { rate: 0.5, ...transparent }, IN, OUT, WORK, videoProbe());
    expect(after(slow!, "-filter:v")).toBe(`${pinned("bt601", "smpte170m", YUVA)},setpts=PTS/0.500000`);
    const [opaque] = opRuns("speed", { rate: 4 }, IN, OUT, WORK, videoProbe());
    expect(after(opaque!, "-filter:v")).toBe(`${PINNED},setpts=PTS/4.000000`);
  });

  // A cut reads the file's start time, then where its seek lands, moving the seek back while it lands on a keyframe
  // presented after the cut's start (an MP4 with B-frames and no edit list), and drops the frames between them.
  it("cuts the range the panel set, from a seek that lands no later than its start", () => {
    const answers = (steps: RunStep[], ...stderr: string[]): RunStep[] => stderr.reduce((chain, text) => {
      const [step] = chain;
      expect(step!.kind).toBe("measure");
      return (step as Extract<RunStep, { kind: "measure" }>).then(text);
    }, steps);
    const start = opSteps("cut", { range: { start: 1.5, end: 4 } }, IN, OUT, WORK, videoProbe());
    const [first] = start as [Extract<RunStep, { kind: "measure" }>];
    expect([first.program, after(first.args, "-show_entries"), after(first.args, "-o")]).toEqual(["ffprobe", "format=start_time", "pipe:2"]);
    const [probe] = answers(start, "0.100000\n") as [Extract<RunStep, { kind: "measure" }>];
    expect([probe.program, after(probe.args, "-read_intervals")]).toEqual(["ffprobe", "1.600000%+#1"]);
    const [stands] = answers(start, "0.100000\n", "1.600000,1.520000\n") as [Extract<RunStep, { kind: "run" }>];
    expect(stands.args.filter((arg) => arg === "-ss")).toHaveLength(1);
    expect([after(stands.args, "-seek_timestamp"), after(stands.args, "-ss"), after(stands.args, "-t")]).toEqual(["1", "1.600000", "2.500000"]);
    const [moved] = answers(start, "0.100000\n", "1.680000,1.600000\n", "1.200000,1.120000\n") as [Extract<RunStep, { kind: "run" }>];
    expect(moved.args.slice(moved.args.indexOf("-ss"), moved.args.indexOf("-vf"))).toEqual(["-ss", "1.520000", "-protocol_whitelist", "file", "-i", IN, "-ss", "0.080000", "-t", "2.500000"]);
    expect(after(moved.args, "-vf")).toBe(PINNED);
    expect(moved.args.at(-1)).toBe(OUT);
  });

  it("adjusts with the filter the panel's sliders describe", () => {
    const value = { ...defaultAdjustValue, contrast: 20 };
    const [run] = opRuns("adjust", { value }, IN, OUT, WORK, videoProbe());
    expect(after(run!, "-vf")).toBe(`${PINNED},${buildAdjustVideoFilter(value)}`);
  });

  // The rule the presentation reads a source by (`resolveVideoColorMatrix`), so a result shows the colours the node played.
  it("keeps the source's own matrix, or the one its height stands for when it has no tag", () => {
    const filter = (tags: Parameters<typeof videoProbe>[0]): string => after(opRuns("adjust", { value: defaultAdjustValue }, IN, OUT, WORK, videoProbe(tags))[0]!, "-vf")!;
    expect(filter({ colorSpace: "bt709" }).startsWith(`${pinned("bt709", "bt709")},`)).toBe(true);
    expect(filter({ colorSpace: "bt2020nc" }).startsWith(`${pinned("bt2020", "bt2020nc")},`)).toBe(true);
    expect(filter({ colorSpace: "smpte240m" }).startsWith(`${pinned("smpte240m", "smpte240m")},`)).toBe(true);
    expect(filter({ height: 720 }).startsWith(`${pinned("bt709", "bt709")},`)).toBe(true);
    expect(filter({ height: 719 }).startsWith(`${PINNED},`)).toBe(true);
  });

  // Two chains, one picture: the edit file's, which the node's playback is made from, and the adjust's.
  it.each(["smpte2084", "arib-std-b67"])("tone maps a %s source as its edit file does before it adjusts", (transfer) => {
    const tags = { colorTransfer: transfer, colorPrimaries: "bt2020", colorSpace: "bt2020nc" };
    for (const [params, tier] of [[{}, "edit_h264_intra_8bit_420"], [{ output_format: "webm", output_crf: 18 }, "edit_prores"]] as const) {
      const chain = after(opRuns("adjust", { value: defaultAdjustValue, ...params }, IN, OUT, WORK, videoProbe(tags))[0]!, "-vf")!;
      const edit = editPicture({ matrix: "bt2020nc", transfer, primaries: "bt2020", range: "tv", chromaLocation: "left" }, "sdr-bt709", tier, false);
      // The frame itself carries the range and chroma location the plan names; `2020_ncl` and `bt2020nc` are one matrix to zscale.
      const toneMap = edit.slice(0, edit.indexOf("r=tv,format=") + "r=tv".length).replace(":rin=limited:cin=left", "").replace("min=2020_ncl", "min=bt2020nc");
      expect(toneMap).toContain("tonemap=tonemap=hable:desat=0");
      expect(chain.startsWith(`${EVEN},${toneMap},format=`)).toBe(true);
      expect(chain).toContain(edit.slice(edit.indexOf("setparams=")));
    }
  });

  // The slider is how many dB the noise comes down, as in Audacity, Audition
  // and RX; the floor sits where it catches common noise without touching
  // speech (measured on the media image, inner#1305).
  it("denoises the sound by the slider's amount in dB and copies the picture", () => {
    const [run] = opRuns("audio_denoise", { intensity: 50 }, IN, OUT, WORK, videoProbe());
    expect(after(run!, "-af")).toBe("afftdn=nf=-40:nr=20.00");
    expect(after(run!, "-c:v")).toBe("copy");
  });

  it("stabilises in two passes over one transform file", () => {
    const runs = opRuns("stabilize", { shakiness: 7, smoothing: 15 }, IN, OUT, WORK, videoProbe());
    expect(runs).toHaveLength(2);
    expect(after(runs[0]!, "-vf")).toBe(`${PINNED},vidstabdetect=shakiness=7:result=/tmp/job/transforms.trf`);
    expect(after(runs[1]!, "-vf")).toBe(`${PINNED},vidstabtransform=smoothing=15:input=/tmp/job/transforms.trf`);
    expect(runs[1]!.at(-1)).toBe(OUT);
  });

  it("converts to BT.2020 at 10 bits with the chosen transfer, tagged on the stream", () => {
    const [pq] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe());
    expect(after(pq!, "-vf")).toContain("zscale=p=bt2020:t=smpte2084:m=bt2020nc");
    expect(after(pq!, "-c:v")).toBe("libx265");
    expect(after(pq!, "-pix_fmt")).toBe("yuv420p10le");
    expect(after(pq!, "-color_trc")).toBe("smpte2084");
    expect(after(pq!, "-color_primaries")).toBe("bt2020");

    const [hlg] = opRuns("hdr", { transfer: "hlg" }, IN, OUT, WORK, videoProbe());
    expect(after(hlg!, "-vf")).toContain("t=arib-std-b67");
    expect(after(hlg!, "-color_trc")).toBe("arib-std-b67");
  });

  // An untagged source leaves the linear step's output primaries unknown, and
  // zimg then finds no path between colorspaces ("code 3074").
  it("names the primaries the linear step writes", () => {
    const [pq] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe());
    const linear = after(pq!, "-vf")!.split(",").find((step) => step.startsWith("zscale=tin="))!;
    expect(linear.split(":")).toContain("p=bt709");
  });
});

describe("inputRefusal", () => {
  const stream = (codecType: string) => ({
    index: 0,
    codecType,
    codecName: null,
    width: null,
    height: null,
    attachedPic: false,
  });
  const probe = (...types: string[]): ProbeReport => ({ streams: types.map(stream), durationSeconds: 3 });

  // §8.3: denoise works on the sound, so a video without one fails as such.
  it("refuses audio denoise on a source with no sound", () => {
    expect(inputRefusal("audio_denoise", probe("video"))).toBe("no_audio_track");
    expect(inputRefusal("audio_denoise", probe("video", "audio"))).toBeNull();
  });

  it("lets the picture operations run on a silent source", () => {
    for (const op of ["crop", "speed", "cut", "adjust", "stabilize", "hdr"] as const) {
      expect(inputRefusal(op, probe("video"))).toBeNull();
    }
  });
});

/** A probe of a video stream and an audio stream of the codecs given. */
function codecProbe(video: string, audio: string): ProbeReport {
  return {
    streams: [
      { index: 0, codecType: "video", codecName: video, width: 640, height: 360, attachedPic: false },
      { index: 1, codecType: "audio", codecName: audio, width: null, height: null, attachedPic: false },
    ],
    durationSeconds: 8,
  };
}

// The output is always an .mp4 a browser opens: a stream is copied only when
// that file can carry it and the browsers play it there, and re-encoded
// otherwise (ProRes and VP8 do not go into mp4; Vorbis in mp4 has no sound in
// Safari).
describe("streams copied into the output", () => {
  const copies = (run: readonly string[], kind: "v" | "a"): boolean =>
    after(run, `-c:${kind}`) === "copy" || after(run, "-c") === "copy";

  it("copies a browser-safe source and re-encodes the rest", () => {
    const safe = codecProbe("h264", "aac");
    const prores = codecProbe("prores", "pcm_s16le");
    const vp8 = codecProbe("vp8", "vorbis");
    for (const [op, params] of [
      ["crop", { rect: null }],
      ["audio_denoise", { intensity: 50 }],
    ] as const) {
      const [okRun] = opRuns(op, params, IN, OUT, WORK, safe);
      expect(copies(okRun!, "v"), op).toBe(true);
      for (const probe of [prores, vp8]) {
        const [run] = opRuns(op, params, IN, OUT, WORK, probe);
        expect(copies(run!, "v"), op).toBe(false);
        expect(after(run!, "-c:v"), op).toBe("libx264");
      }
    }
  });

  it("re-encodes sound an mp4 does not play to AAC, and copies the rest", () => {
    for (const [op, params] of [
      ["crop", { rect: { x: 0, y: 0, w: 320, h: 180 } }],
      ["crop", { rect: null }],
      ["adjust", { value: defaultAdjustValue }],
      ["stabilize", { shakiness: 5, smoothing: 10 }],
      ["hdr", { transfer: "pq" }],
    ] as const) {
      const last = (probe: ProbeReport): string[] => opRuns(op, params, IN, OUT, WORK, probe).at(-1)!;
      expect(copies(last(codecProbe("h264", "aac")), "a"), op).toBe(true);
      for (const audio of ["vorbis", "pcm_s16le", "flac"]) {
        expect(after(last(codecProbe("h264", audio)), "-c:a"), `${op} ${audio}`).toBe("aac");
      }
    }
  });

  // An HEVC stream copied into mp4 is tagged hev1 by default, which Safari does not open.
  it("tags a copied HEVC stream the way Safari opens", () => {
    const [run] = opRuns("audio_denoise", { intensity: 50 }, IN, OUT, WORK, codecProbe("hevc", "aac"));
    expect(after(run!, "-c:v")).toBe("copy");
    expect(after(run!, "-tag:v")).toBe("hvc1");
  });
});

/** A probe of one video stream, with the colour tags given. */
function videoProbe(tags: { colorTransfer?: string; colorPrimaries?: string; colorSpace?: string; height?: number } = {}): ProbeReport {
  return {
    streams: [{ index: 0, codecType: "video", codecName: "h264", width: 640, height: 360, attachedPic: false, ...tags }],
    durationSeconds: 8,
  };
}

describe("the runs every encoding operation shares", () => {
  const encoding = [
    ["speed", { rate: 2 }],
    ["adjust", { value: defaultAdjustValue }],
    ["stabilize", { shakiness: 5, smoothing: 10 }],
    ["hdr", { transfer: "pq" }],
  ] as const;

  // An odd-sized source is legal, and the encoders, vidstab and zscale all
  // refuse odd sides, so the rounding comes before every other filter.
  it("rounds the frame to even sides before any other filter", () => {
    for (const [op, params] of encoding) {
      for (const run of opRuns(op, params, IN, OUT, WORK, videoProbe())) {
        const filter = after(run, "-vf") ?? after(run, "-filter:v") ?? "";
        expect(filter.startsWith("scale=trunc(iw/2)*2:trunc(ih/2)*2"), `${op}: ${filter}`).toBe(true);
      }
    }
  });

  // The source is the copy the container downloaded first; nothing else is opened.
  it("reads the source as a local file alone", () => {
    for (const [op, params] of [...encoding, ["crop", { rect: null }], ["audio_denoise", { intensity: 50 }]] as const) {
      for (const run of opRuns(op, params, IN, OUT, WORK, videoProbe())) {
        if (!run.includes(IN)) continue;
        expect(run.indexOf("-protocol_whitelist"), op).toBeGreaterThanOrEqual(0);
        expect(after(run, "-protocol_whitelist"), op).toBe("file");
        expect(run.indexOf("-protocol_whitelist"), op).toBeLessThan(run.indexOf(IN));
      }
    }
  });
});

describe("HDR colour", () => {
  it("reads the source as its own tags say", () => {
    const [run] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe({ colorTransfer: "arib-std-b67", colorPrimaries: "bt2020", colorSpace: "bt2020nc" }));
    expect(after(run!, "-vf")).toContain(`${EVEN},zscale=tin=arib-std-b67:pin=bt2020:min=bt2020nc:`);
  });

  // An untagged matrix is the one the source's height stands for, as the node plays it.
  it("reads a transfer or primaries it lacks, or zscale does not know, as BT.709, and a matrix by the source's height", () => {
    const [run] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe({ colorTransfer: "gamma22" }));
    expect(after(run!, "-vf")).toContain(`${EVEN},zscale=tin=bt709:pin=bt709:min=smpte170m:`);
    const [tall] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe({ height: 720 }));
    expect(after(tall!, "-vf")).toContain(`${EVEN},zscale=tin=bt709:pin=bt709:min=bt709:`);
  });

  // SDR white lands at 203 nits; the HDR step is where zimg uses the peak.
  it("names the nominal peak on the step that writes the HDR transfer", () => {
    const [run] = opRuns("hdr", { transfer: "pq" }, IN, OUT, WORK, videoProbe());
    expect(after(run!, "-vf")).toContain("zscale=p=bt2020:t=smpte2084:m=bt2020nc:r=tv:npl=203");
  });
});

describe("outputRefusal", () => {
  it("fails a video output with no picture", () => {
    expect(outputRefusal({ streams: [{ index: 0, codecType: "audio", codecName: "aac", width: null, height: null, attachedPic: false }], durationSeconds: 1 }, "video")).toBe("tool_failed");
    expect(outputRefusal(videoProbe(), "video")).toBeNull();
  });
});
