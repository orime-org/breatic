// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Picking the three numbers out of what the media container reports
 * (#209 + #210, design §4.2).
 *
 * The container runs one ffprobe over whatever it was handed and returns every
 * stream, knowing nothing about what kind of media it is. Which stream carries
 * the pixel dimensions is this side's judgement, and it is not simply "the
 * first video stream": an MP3 with album art reports one, 300x300, and writing
 * that onto an audio asset would put the cover's size where the media's should
 * be.
 */

import { describe, it, expect } from "vitest";
import {
  hasPreviewableFrame,
  mediaNumbersFor,
  pickMediaMetadata,
} from "@ingest/media-metadata.js";
import type { ProbeReport } from "@ingest/media-metadata.js";

/**
 * Build a probe report around the streams a case cares about.
 * @param streams - The streams the container reported.
 * @param durationSeconds - What ffprobe read off the container format.
 * @returns The report shape the container answers with.
 */
function report(
  streams: ProbeReport["streams"],
  durationSeconds: number | null = null,
): ProbeReport {
  return { streams, durationSeconds };
}

const VIDEO_STREAM = {
  index: 0,
  codecType: "video" as const,
  codecName: "h264",
  width: 1280,
  height: 720,
  attachedPic: false,
};

const AUDIO_STREAM = {
  index: 1,
  codecType: "audio" as const,
  codecName: "aac",
  width: null,
  height: null,
  attachedPic: false,
};

const ALBUM_ART_STREAM = {
  index: 1,
  codecType: "video" as const,
  codecName: "png",
  width: 300,
  height: 300,
  attachedPic: true,
};

describe("the stream the dimensions come from", () => {
  it("reads them off a video stream", () => {
    expect(pickMediaMetadata(report([VIDEO_STREAM, AUDIO_STREAM], 60))).toEqual({
      width: 1280,
      height: 720,
      durationSeconds: 60,
    });
  });

  it("reads them off a still image, which probes as a single video stream", () => {
    expect(
      pickMediaMetadata(
        report([{ ...VIDEO_STREAM, codecName: "png", width: 800, height: 600 }]),
      ),
    ).toEqual({ width: 800, height: 600, durationSeconds: null });
  });

  it("leaves them empty for audio, which has no video stream at all", () => {
    expect(pickMediaMetadata(report([AUDIO_STREAM], 2.5))).toEqual({
      width: null,
      height: null,
      durationSeconds: 2.5,
    });
  });

  it("ignores album art, so an MP3 does not inherit the cover's size", () => {
    expect(
      pickMediaMetadata(report([AUDIO_STREAM, ALBUM_ART_STREAM], 5.04)),
    ).toEqual({ width: null, height: null, durationSeconds: 5.04 });
  });

  it("takes the real stream when art is listed before it", () => {
    expect(
      pickMediaMetadata(report([ALBUM_ART_STREAM, VIDEO_STREAM], 60)),
    ).toEqual({ width: 1280, height: 720, durationSeconds: 60 });
  });

  it("takes the first of several video streams", () => {
    expect(
      pickMediaMetadata(
        report([
          VIDEO_STREAM,
          { ...VIDEO_STREAM, index: 2, width: 640, height: 360 },
        ]),
      ),
    ).toEqual({ width: 1280, height: 720, durationSeconds: null });
  });

  it("leaves them empty when the video stream reports no dimensions", () => {
    expect(
      pickMediaMetadata(report([{ ...VIDEO_STREAM, width: null, height: null }])),
    ).toEqual({ width: null, height: null, durationSeconds: null });
  });

  it("leaves them empty when only one dimension came back", () => {
    expect(
      pickMediaMetadata(report([{ ...VIDEO_STREAM, height: null }])),
    ).toEqual({ width: null, height: null, durationSeconds: null });
  });
});

describe("the duration", () => {
  it("comes off the container format, not off any stream", () => {
    expect(pickMediaMetadata(report([AUDIO_STREAM], 12.34)).durationSeconds).toBe(
      12.34,
    );
  });

  it("stays empty when the format carried none", () => {
    expect(pickMediaMetadata(report([VIDEO_STREAM])).durationSeconds).toBeNull();
  });

  it("stays empty at zero, which is a still frame rather than a duration", () => {
    expect(pickMediaMetadata(report([VIDEO_STREAM], 0)).durationSeconds).toBeNull();
  });

  it("stays empty when the format reported a negative duration", () => {
    expect(pickMediaMetadata(report([VIDEO_STREAM], -1)).durationSeconds).toBeNull();
  });
});

describe("a report with nothing in it", () => {
  it("answers three empty values rather than throwing", () => {
    expect(pickMediaMetadata(report([]))).toEqual({
      width: null,
      height: null,
      durationSeconds: null,
    });
  });
});

// A portrait video shot on a phone is stored landscape with a display matrix
// saying to turn it. ffprobe's `stream=width,height` reports the stored pair;
// ffmpeg autorotates on decode, so the cover cut in the same run comes out the
// other way round. Measured on ffmpeg 8.0.1 — what the container ships — with
// the production argument list: a 320x240 stream with rotation 90 yields a
// 240x320 PNG.
describe("a stream the display matrix says to turn", () => {
  it.each([
    ["a quarter turn", 90],
    ["a quarter turn the other way", -90],
    ["three quarters", 270],
  ])("files %s the way it will be shown", (_case, rotation) => {
    const picked = pickMediaMetadata(
      report([{ ...VIDEO_STREAM, rotation }], 2),
    );

    expect(picked).toMatchObject({ width: 720, height: 1280 });
  });

  // An angle off a right angle cannot be judged from what ffprobe reports.
  // Measured on ffmpeg 8.0.1 — what the container ships — with fixtures made
  // by `ffmpeg -display_rotation <deg> -i base.mp4 -c copy`, read with the
  // production argument lists: 89.6 reports 89 and the cover comes out turned,
  // while 89.0 also reports 89 and the cover comes out unturned; 90.4 reports
  // 90 and is turned, 90.6 also reports 90 and is not. The reported number is
  // therefore ambiguous in both directions, and every recorder writes an exact
  // right angle. ffprobe never emits 270 or 180 either — it emits -90 and
  // -180, and the rule below is right for both.
  it.each([
    ["no rotation at all", undefined],
    ["zero", 0],
    ["a half turn, which keeps the pair", 180],
    ["an angle no recorder writes", 45],
    ["a hair off a right angle, which reads as no turn", 89],
  ])("leaves the pair alone for %s", (_case, rotation) => {
    const picked = pickMediaMetadata(
      report([{ ...VIDEO_STREAM, ...(rotation !== undefined && { rotation }) }], 2),
    );

    expect(picked).toMatchObject({ width: 1280, height: 720 });
  });
});

// A video is filed at its first decoded frame's square-pixel display (frames-split D07, `squareDisplay`): the container
// reads it off FFmpeg's default decode, container crop and display matrix applied. A report without it falls back to the
// stream: its sample aspect ratio widens (above 1) or heightens (below 1) the picture, rounded, and a quarter turn swaps
// the sides. A still image's pixel aspect is not shown by browsers.
describe("a video's filed size", () => {
  it("is the first decoded frame's display when the container read one", () => {
    const cropped = { ...report([{ ...VIDEO_STREAM, width: 160, height: 96 }], 2), display: { width: 156, height: 94 } };
    expect(pickMediaMetadata(cropped)).toMatchObject({ width: 156, height: 94 });
  });

  it("takes a decoded display as already turned", () => {
    const turned = { ...report([{ ...VIDEO_STREAM, width: 160, height: 96, rotation: 90 }], 2), display: { width: 94, height: 156 } };
    expect(pickMediaMetadata(turned)).toMatchObject({ width: 94, height: 156 });
  });

  it("is a still image's stored pixels even with a decoded display", () => {
    const still = { ...report([{ ...VIDEO_STREAM, width: 360, height: 240 }], 0.04), display: { width: 480, height: 240 } };
    expect(mediaNumbersFor("image/jpeg", still)).toMatchObject({ width: 360, height: 240 });
  });
});

describe("a video whose pixels are not square", () => {
  const ANAMORPHIC = { ...VIDEO_STREAM, width: 360, height: 240, sampleAspectRatio: { numerator: 4, denominator: 3 } };

  it("files the width the sample aspect ratio shows", () => {
    expect(pickMediaMetadata(report([ANAMORPHIC], 2))).toMatchObject({ width: 480, height: 240 });
  });

  it("files a turned picture with its sides swapped", () => {
    expect(pickMediaMetadata(report([{ ...ANAMORPHIC, rotation: 90 }], 2))).toMatchObject({ width: 240, height: 480 });
  });

  it.each([
    ["8:9 (NTSC 4:3), taller", { numerator: 8, denominator: 9 }, { width: 720, height: 540 }],
    ["10:11, taller and rounded", { numerator: 10, denominator: 11 }, { width: 720, height: 528 }],
    ["40:33, wider and rounded", { numerator: 40, denominator: 33 }, { width: 873, height: 480 }],
  ])("files 720x480 at SAR %s square", (_case, sampleAspectRatio, size) => {
    expect(pickMediaMetadata(report([{ ...VIDEO_STREAM, width: 720, height: 480, sampleAspectRatio }], 2))).toMatchObject(size);
  });

  // The double product is rounded: 102 · (13/12) is 110.49999999999999, so 110, though the exact product 110.5 would
  // round to 111.
  it.each([
    [102, 80, { numerator: 13, denominator: 12 }, { width: 110, height: 80 }],
    [120, 78, { numerator: 12, denominator: 17 }, { width: 120, height: 110 }],
  ])("files %ix%i at SAR %o with the double product rounded", (width, height, sampleAspectRatio, size) => {
    expect(pickMediaMetadata(report([{ ...VIDEO_STREAM, width, height, sampleAspectRatio }], 2))).toMatchObject(size);
  });

  it("files a still image at its stored pixels", () => {
    expect(mediaNumbersFor("image/jpeg", report([ANAMORPHIC], 0.04))).toMatchObject({ width: 360, height: 240 });
  });
});

// ffprobe answers a still photograph with the duration of one frame at the
// demuxer's default rate, and which demuxer it picks varies with the file:
// measured on ffmpeg 8.0.1 — what the container ships — one JPEG read as
// `image2` with duration 0.040000 and another as `jpeg_pipe` with none. The ticket's content type says what the
// bytes are, and it is the same authority that decides whether to cut a cover.
describe("how long the media runs", () => {
  it("answers no duration for an image, whatever ffprobe read", () => {
    const picked = mediaNumbersFor("image/jpeg", report([VIDEO_STREAM], 0.04));

    expect(picked).toMatchObject({
      width: 1280,
      height: 720,
      durationSeconds: null,
    });
  });

  it.each([
    ["a video", "video/mp4"],
    ["audio", "audio/mpeg"],
  ])("keeps what ffprobe read for %s", (_case, contentType) => {
    const picked = mediaNumbersFor(contentType, report([VIDEO_STREAM], 12.25));

    expect(picked.durationSeconds).toBe(12.25);
  });
});

// An APNG probes as `apng` and a still PNG as `png`; ffprobe reports no frame
// count for either. Measured on ffmpeg 8.0.1 — what the container ships.
// Cutting the first frame of an animation would turn it into a still on the
// canvas, so an APNG gets no preview and is shown whole.
describe("whether a stored picture gets a preview", () => {
  const still = {
    index: 0,
    codecType: "video",
    codecName: "png",
    width: 320,
    height: 240,
    attachedPic: false,
  };

  it("cuts one for a still picture", () => {
    expect(hasPreviewableFrame(report([still]))).toBe(true);
  });

  it("cuts none for an animated PNG", () => {
    expect(hasPreviewableFrame(report([{ ...still, codecName: "apng" }]))).toBe(false);
  });

  // A GIF of ours animates on the canvas, and a preview of its first frame would show it still (inner#2082).
  it("cuts none for a GIF", () => {
    expect(hasPreviewableFrame(report([{ ...still, codecName: "gif" }]))).toBe(false);
  });

  it("cuts none when nothing could be read", () => {
    expect(hasPreviewableFrame(report([]))).toBe(false);
  });

  it("cuts none from album art alone", () => {
    expect(
      hasPreviewableFrame(
        report([
          { ...still, attachedPic: true },
          { index: 1, codecType: "audio", codecName: "mp3", width: null, height: null, attachedPic: false },
        ]),
      ),
    ).toBe(false);
  });
});
