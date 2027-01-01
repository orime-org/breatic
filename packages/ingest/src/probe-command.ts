// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the media container asks ffprobe, ffmpeg and vips (#209 + #210, design
 * §3.1; inner#1339).
 *
 * The argument lists live here, beside the Worker that starts the container,
 * because they are the whole of what happens to a user's bytes and they are
 * asserted without Docker. The container imports them and does nothing else to
 * decide what to run.
 */

import { AUDIO_PEAK_RATE } from "@shared/audio-peaks.js";
import type { AgentPictureSpec } from "@shared/upload/agent-picture-types.js";
import type { ModelAudioSpec } from "@shared/upload/model-audio-types.js";
import type { LongMediaJobRequest } from "@shared/media/long-media-job-types.js";

import { RGB_8_BIT, readableTag, shownFilters } from "@ingest/shown-picture.js";
import { NOTHING_FOUND, realVideoStream } from "@ingest/media-metadata.js";
import type { ProbeReport, ProbeStream } from "@ingest/media-metadata.js";

/**
 * The protocols ffmpeg may open.
 *
 * ffmpeg follows what a container format tells it to open — an HLS playlist, a
 * concat script, a subtitle path — so the input file decides what gets fetched
 * unless this says otherwise. The object is served over plain HTTP from the
 * Worker's own outbound handler, so that is the whole list (#215).
 */
const PROTOCOLS = "http,tcp";

/**
 * What a command reads: an object the Worker serves, or a file the container's
 * own ffmpeg just wrote. The second is opened through the file protocol and
 * nothing else; it never names a network address.
 */
export type ReadFrom = "object" | "own-file";

/**
 * Build the bounded one-file transcode for a planned long-media interval.
 * @param objectUrl - The exact immutable R2 source URL served by the Worker.
 * @param mediaKind - The source file's probed audio or video kind.
 * @param interval - The half-open source-time interval to encode.
 * @param profile - The encoding parameters frozen into this media job.
 * @param videoStreamIndex - The source's video stream the probe selected; null for an audio segment.
 * @param seekUs - Where the input seek opens, at or before the interval's start (`seekNotPastLanding`); the frames
 * between it and the start are decoded and dropped.
 * @param demuxer - The demuxer options its seek probe opened the source with (`landingDemuxer`), so the decode lands
 * where the probe judged.
 * @param colorSpace - The matrix that probe read off the source (`landingMatrix`).
 * @returns FFmpeg arguments that write one MP3 audio file or one fragmented MP4 video file to stdout.
 * @throws {RangeError} When the source-time interval is invalid or the seek is after its start.
 */
export function longMediaSegmentArgs(
  objectUrl: string,
  mediaKind: "audio" | "video",
  interval: { startUs: string; endUs: string },
  profile: LongMediaJobRequest["encodingProfile"],
  videoStreamIndex: number | null,
  seekUs: bigint = BigInt(interval.startUs),
  demuxer: readonly string[] = [],
  colorSpace?: string,
): string[] {
  const startUs = BigInt(interval.startUs);
  const durationUs = BigInt(interval.endUs) - startUs;
  if (durationUs <= 0n) throw new RangeError("A long-media segment interval must have positive duration.");
  if (seekUs > startUs) throw new RangeError("A long-media segment's seek must not be after its start.");
  const args = [
    "-v", "error",
    "-protocol_whitelist", PROTOCOLS,
    "-seek_timestamp", "1",
    "-ss", ffmpegSeconds(seekUs),
    ...demuxer,
    "-i", objectUrl,
    ...(seekUs < startUs ? ["-ss", ffmpegSeconds(startUs - seekUs)] : []),
    "-t", ffmpegSeconds(durationUs),
  ];
  // One video stream and the first audio track, the way the presentation recipes take a source's sound
  // (`[n:a:0]`): a segment's size is bounded only for one of each, and the MP3 muxer takes exactly one audio stream.
  if (mediaKind === "video") {
    if (videoStreamIndex === null) throw new RangeError("A long-media video segment needs the probe's video stream.");
    const { videoMaxLongSide: long, videoMaxShortSide: short } = profile;
    args.push(
      "-map", `0:${String(videoStreamIndex)}`,
      "-map", "0:a:0?",
      // Shrink, never enlarge, into a landscape box or, for a portrait frame, the same box turned.
      "-vf", `${readableTag(colorSpace)}scale='if(gte(iw,ih),min(${long},iw),min(${short},iw))':'if(gte(iw,ih),min(${short},ih),min(${long},ih))'` +
        ":force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", profile.videoCodec,
      "-crf", String(profile.videoCrf),
      "-maxrate", String(profile.videoMaxBitrate),
      "-bufsize", String(profile.videoBufferBits),
      "-c:a", profile.videoAudioCodec,
      "-b:a", String(profile.videoAudioBitrate),
    );
  } else {
    args.push(
      "-map", "0:a:0?",
      "-vn",
      "-c:a", profile.audioCodec,
      "-b:a", String(profile.audioBitrate),
    );
  }
  args.push("-sn", "-dn");
  if (mediaKind === "video") {
    args.push("-movflags", "+frag_keyframe+empty_moov", "-f", "mp4");
  } else {
    args.push("-f", "mp3");
  }
  args.push("pipe:1");
  return args;
}

/**
 * The mov demuxer's option to search a fragmented MP4 or MOV through its trailing mfra index. Without it the demuxer walks
 * every top-level moof from the start, which over HTTP reads the file up to the seek; without an mfra it changes nothing.
 * ffprobe accepts it for any input, ffmpeg only for an input the mov demuxer opens.
 */
export const MFRA: readonly string[] = ["-use_mfra_for", "pts"];

/**
 * The demuxer options ffmpeg opens an input with, by the format ffprobe named for it.
 * @param formatName - ffprobe's `format_name`, a comma-separated list of demuxer names.
 * @returns `MFRA` for an input the mov demuxer opens, otherwise none.
 * @throws {never} Any name gives a list.
 */
export function demuxerOptions(formatName: string): readonly string[] {
  return formatName.split(",").includes("mov") ? MFRA : [];
}

/**
 * The demuxer options a decode opens its input with to land where a seek probe (`seekLandingArgs`) judged.
 * @param answer - What `seekLandingArgs` printed; its format line names the demuxer.
 * @returns The options the probe searched with, as ffmpeg takes them.
 * @throws {never} An answer without a format line gives none.
 */
export function landingDemuxer(answer: string): readonly string[] {
  const format = namesOf(answer).at(-1);
  return format === undefined ? [] : demuxerOptions(format);
}

/**
 * The matrix a seek probe (`seekLandingArgs`) read off the source's video.
 * @param answer - What `seekLandingArgs` printed; the line before its format line names the matrix.
 * @returns The matrix as ffprobe names it, or undefined when the answer has no such line.
 * @throws {never} Never.
 */
export function landingMatrix(answer: string): string | undefined {
  return namesOf(answer).at(-2);
}

/**
 * The lines of a seek probe's answer that hold a name: the video's matrix, then the format.
 * @param answer - What `seekLandingArgs` printed.
 * @returns The names, unquoted.
 */
function namesOf(answer: string): string[] {
  return answer.split("\n").flatMap((line) => /^"?([a-z0-9_-]+(?:,[a-z0-9_-]+)*)"?$/u.exec(line.trim())?.[1] ?? []);
}

/**
 * Build the ffprobe call that reads the first video packet an input seek to a source time lands on, searched as FFmpeg's
 * own input seek searches it (an absolute stream time, as `-seek_timestamp 1`): that keyframe's presentation and decode
 * times, the video's matrix and the input's format. A fragmented MP4 is searched through its trailing mfra index (`MFRA`); the decode the
 * probe stands for opens the input with the same options (`landingDemuxer`), or the two land on different keyframes.
 * @param objectUrl - Where the container reads the object.
 * @param atUs - The seek time in microseconds.
 * @param from - Whether that is a served object or the container's own file.
 * @returns The argument list, without the program name; ffprobe prints `pts,dts` in seconds, then the matrix, then the format name.
 * @throws {never} Building the list cannot fail.
 */
export function seekLandingArgs(objectUrl: string, atUs: bigint, from: ReadFrom = "object"): string[] {
  return [
    "-v", "error",
    "-protocol_whitelist", protocolsFor(from),
    ...MFRA,
    "-select_streams", "v:0",
    "-read_intervals", `${ffmpegSeconds(atUs)}%+#1`,
    "-show_entries", "packet=pts_time,dts_time:stream=color_space:format=format_name",
    "-of", "csv=p=0",
    objectUrl,
  ];
}

/**
 * The next input seek for a decode that must start no later than a target. The mov demuxer of an MP4 with B-frames and
 * no edit list searches a seek time on the decode clock, which runs behind the presentation clock, so it can land on a
 * keyframe presented after the target. Such a landing moves the seek back by that keyframe's presentation lead, below its
 * decode time, so the next landing is an earlier keyframe.
 * @param targetUs - The first presentation time the decode must reach, in microseconds.
 * @param seekUs - The seek just probed.
 * @param answer - What `seekLandingArgs` printed for it.
 * @param lastDtsUs - The decode time of the keyframe the previous seek landed on, or null for the first probe.
 * @returns The earlier seek and the decode time of the keyframe this one landed on; null when this seek stands: it lands
 * at or before the target, on no video packet, or on the same keyframe as before (nothing earlier exists).
 * @throws {never} An answer it cannot read keeps the seek.
 */
export function seekBeforeLanding(targetUs: bigint, seekUs: bigint, answer: string, lastDtsUs: bigint | null): { seekUs: bigint; dtsUs: bigint } | null {
  // The answer's own line: a measuring step reads it from stderr, where an error line may come first.
  const times = answer.split("\n").map((line) => /^(-?\d+\.\d{6}),(-?\d+\.\d{6})$/u.exec(line.trim())).find((match) => match !== null);
  if (times === undefined) return null;
  const [ptsUs, dtsUs] = [microsecondsOf(times[1]!), microsecondsOf(times[2]!)];
  if (ptsUs <= targetUs || ptsUs <= dtsUs || (lastDtsUs !== null && dtsUs >= lastDtsUs)) return null;
  return { seekUs: seekUs - (ptsUs - dtsUs), dtsUs };
}

/**
 * The first line of an ffprobe answer that is one time in seconds with six decimals (`-show_entries format=start_time -of
 * csv=p=0`), as integer microseconds.
 * @param answer - What ffprobe printed.
 * @returns The microseconds, or null when no line is such a time (`N/A`).
 * @throws {never} An answer it cannot read gives null.
 */
export function readMicroseconds(answer: string): bigint | null {
  const line = answer.split("\n").map((text) => text.trim()).find((text) => /^-?\d+\.\d{6}$/u.test(text));
  return line === undefined ? null : microsecondsOf(line);
}

/**
 * Read seconds printed with six decimals as integer microseconds.
 * @param seconds - The printed time, such as `-0.080000`.
 * @returns The microseconds.
 * @throws {never} The caller passes only text its pattern matched.
 */
function microsecondsOf(seconds: string): bigint {
  const negative = seconds.startsWith("-");
  const [whole, fraction] = seconds.replace("-", "").split(".");
  const value = BigInt(whole!) * 1_000_000n + BigInt(fraction!);
  return negative ? -value : value;
}

/**
 * Format integer microseconds without converting source timestamps to floating point.
 * @param microseconds - The time.
 * @returns Seconds with six decimals, as FFmpeg reads a time.
 * @throws {never} Formatting cannot fail.
 */
export function ffmpegSeconds(microseconds: bigint): string {
  const sign = microseconds < 0n ? "-" : "";
  const absolute = microseconds < 0n ? -microseconds : microseconds;
  const whole = absolute / 1_000_000n;
  const fraction = String(absolute % 1_000_000n).padStart(6, "0");
  return `${sign}${whole}.${fraction}`;
}

/**
 * The protocols a command may open for what it reads.
 * @param from - What it reads.
 * @returns The whitelist.
 */
export function protocolsFor(from: ReadFrom): string {
  return from === "object" ? PROTOCOLS : "file";
}

/**
 * The one ffprobe call that covers image, video and audio.
 *
 * `stream_disposition` is a section name of its own: asked for inside
 * `stream=` it comes back empty, and an MP3's album art then reads as an
 * ordinary video stream (measured, `2026-09-10-ffprobe-attached-picture.sh`).
 *
 * The first frame is read as well, because a JPEG's EXIF orientation shows up
 * only on its decoded frame: the stream section of a phone photo taken upright
 * reports the sensor's landscape pair and no rotation. Its timestamp also
 * supplies the start of an audio stream when the demuxer omits `start_pts`, as
 * it does for WAV. `%+#1` stops after one packet, so a long video costs no more
 * than a photo.
 * @param objectUrl - Where the container reads the object.
 * @param from - Whether that is a served object or the container's own file.
 * @returns The argument list, without the program name.
 */
export function probeArgs(objectUrl: string, from: ReadFrom = "object"): string[] {
  return [
    "-v",
    "error",
    "-protocol_whitelist",
    protocolsFor(from),
    "-read_intervals",
    "%+#1",
    "-show_entries",
    "stream=index,codec_type,codec_name,width,height,sample_aspect_ratio,pix_fmt,color_transfer,color_primaries,color_space,avg_frame_rate,r_frame_rate,sample_rate,channels,channel_layout,start_pts,duration_ts,time_base:stream_side_data=rotation:stream_disposition=attached_pic:stream_tags=alpha_mode:format=duration:frame=stream_index,pts,best_effort_timestamp:frame_side_data=rotation",
    "-of",
    "json",
    objectUrl,
  ];
}

/**
 * What a cut frame is, decided by the arguments below.
 *
 * It is stored on the R2 object and filed on the cover's ledger row, so it is
 * named once here rather than written out at each of those.
 */
export const COVER_CONTENT_TYPE = "image/png";

/**
 * Decode on one thread, for a run that wants the first frame. Every decoding
 * thread holds frames of its own, and an 8K film's do not fit the media
 * container's 1 GiB together (inner#2379).
 */
export const ONE_DECODING_THREAD = ["-threads", "1"] as const;

/**
 * The one ffmpeg call that lifts a cover frame.
 *
 * PNG straight out, so the frame never passes through a lossy encode on its
 * way to becoming one (the earlier worker path went MJPEG then re-encoded).
 * @param objectUrl - Where the container reads the object.
 * @param from - Whether that is a served object or the container's own file.
 * @param report - The object's probe: the decoder options it needs (`coverDecoderArgs`), the picture it shows
 * (`shownFilters`) and how it is stored.
 * @returns The argument list, without the program name.
 */
export function coverArgs(objectUrl: string, from: ReadFrom = "object", report: ProbeReport = NOTHING_FOUND): string[] {
  const video = realVideoStream(report);
  const filters = [
    shownFilters(report),
    COVER_SCALE,
    // An 8-bit picture takes the conversion that overflows in 4:4:4 and at an odd width; a deeper one gives a 16-bit PNG,
    // and a full-range one (`yuvj`) holds no codes far enough outside RGB.
    /^yuva?4\d\dp$/u.test(video?.pixelFormat ?? "") ? RGB_8_BIT : null,
  ];
  return [
    "-v",
    "error",
    "-protocol_whitelist",
    protocolsFor(from),
    ...ONE_DECODING_THREAD,
    ...coverDecoderArgs(report),
    "-i",
    objectUrl,
    "-vframes",
    "1",
    "-vf",
    readableTag(video?.colorSpace, video?.height ?? undefined) + filters.filter((filter) => filter !== null).join(","),
    "-f",
    "image2",
    "-vcodec",
    "png",
    "pipe:1",
  ];
}

/**
 * The decoder options a VP9 or VP8 stream with alpha needs: FFmpeg's own vp8 and vp9 decoders skip the alpha plane, which
 * Matroska stores in BlockAdditional (`alpha_mode` 1); libvpx reads it.
 * @param codecName - The stream's codec.
 * @param alphaMode - Its `alpha_mode` tag.
 * @returns The options to put before `-i`.
 * @throws {never} Never.
 */
export function alphaDecoderArgs(codecName: string | null | undefined, alphaMode: string | null | undefined): string[] {
  if (alphaMode !== "1") return [];
  if (codecName === "vp9") return ["-c:v", "libvpx-vp9"];
  return codecName === "vp8" ? ["-c:v", "libvpx"] : [];
}

/**
 * The encoder options of every VP9 result, the counterpart of `alphaDecoderArgs`: 8-bit 4:2:0 at a constant quality; with
 * alpha, alt-ref frames off because libvpx cannot keep alpha with them.
 * @param crf - The quality.
 * @param alpha - Whether the result keeps alpha.
 * @returns The options to put before the output.
 * @throws {never} Never.
 */
export function vp9EncoderArgs(crf: number, alpha: boolean): string[] {
  return ["-c:v", "libvpx-vp9", "-pix_fmt", alpha ? "yuva420p" : "yuv420p", "-crf", String(crf), "-b:v", "0", "-deadline", "good", "-row-mt", "1",
    ...(alpha ? ["-auto-alt-ref", "0"] : [])];
}

/**
 * The decoder options for the video stream FFmpeg cuts a cover from: the first that is not attached art.
 * @param report - The object's probe report.
 * @returns The options to put before `-i`.
 * @throws {never} Never.
 */
export function coverDecoderArgs(report: ProbeReport): string[] {
  const video = report.streams.find((stream) => stream.codecType === "video" && !stream.attachedPic);
  return video === undefined ? [] : alphaDecoderArgs(video.codecName, video.alphaMode);
}

/**
 * How large a cut frame may be, on both edges.
 *
 * A PNG of a 4K frame runs past what the container may hand back, and a run
 * that exceeds the 10 MiB ceiling produces no cover at all. Measured on
 * ffmpeg 8.0.1 — the `~8.0` the Dockerfile pins on alpine:3.23, which is what
 * runs in the container — with grainy sources made by
 * `testsrc2=s=<size>,noise=alls=80:allf=t`: a 3840x2160 frame writes
 * 22,148,799 bytes unscaled and 5,269,284 under this filter.
 *
 * Both edges are bounded because bounding one leaves the other free, and with
 * it the frame's area. On the same binary and sources, already 1920 wide so
 * nothing is resampled away by a width bound: bounding only the width,
 * 1920x3840 writes 19,711,839 bytes and 1920x5000 writes 25,668,806, both past
 * the ceiling. Bounding both, the same two write 4,705,535 and 3,765,679.
 *
 * `force_original_aspect_ratio=decrease` fits the frame inside the box and
 * leaves anything already inside it alone.
 */
const COVER_SCALE =
  "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease";

/** What a peaks file is stored as. */
export const PEAKS_CONTENT_TYPE = "application/json";

/**
 * What ffmpeg writes to stderr when the object's stream ends before its
 * length, such as a read cut off mid-object. A damaged frame does not write it.
 */
export const SOURCE_BROKE_OFF = "Error during demuxing";

/**
 * The one ffmpeg call that reads an audio object's peaks (inner#1305 §4.4).
 *
 * The sound alone, mixed to mono at the peaks' rate, as 32-bit floats on
 * stdout for the reader to fold into stretches as they arrive. A damaged
 * frame is skipped, as players skip it; a source that breaks off still exits
 * 0, so the reader tells it apart by `SOURCE_BROKE_OFF` on stderr.
 * @param objectUrl - Where the container reads the object.
 * @returns The argument list, without the program name.
 */
export function peaksArgs(objectUrl: string): string[] {
  return [
    "-v",
    "error",
    "-protocol_whitelist",
    protocolsFor("object"),
    "-i",
    objectUrl,
    "-vn",
    "-ac",
    "1",
    "-ar",
    String(AUDIO_PEAK_RATE),
    "-f",
    "f32le",
    "pipe:1",
  ];
}

/** What vips writes a preview as. */
export const PREVIEW_CONTENT_TYPE = "image/webp";

/** The most ffprobe's report on one object may weigh. */
export const PROBE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The most a preview may weigh. The largest preview is 576x16383, and that
 * size cut from pure noise came to 5,176,264 bytes (inner#1320 round 5); an
 * ordinary 576-wide frame is around 100 KB.
 */
export const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The one vips call that writes a preview (inner#1320, inner#1339).
 *
 * The picture arrives on stdin — the stored object or a video's cover frame —
 * and vips decodes it a strip at a time, shrinking as it reads, so a 1080x64800
 * PNG peaks at 57 MiB where ffmpeg, which decodes the whole frame first, is
 * killed in a 256 MiB container.
 *
 * The box is 576 wide by WebP's side limit of 16383, and `--size down` leaves a
 * smaller picture at its own size. The page reads the width that comes out off
 * the loaded preview, so nothing elsewhere repeats this rule. vips turns a picture
 * by its EXIF orientation, so the preview comes out the way the picture is
 * shown. `keep=icc` carries the colour profile across: a Display P3 picture
 * without it is shown as sRGB, duller than the original.
 * @returns The argument list, without the program name.
 */
export function previewArgs(): string[] {
  return [
    "thumbnail_source",
    "[descriptor=0]",
    ".webp[Q=80,keep=icc]",
    "576",
    "--height",
    "16383",
    "--size",
    "down",
  ];
}

/**
 * Encode the first image frame as an upright sRGB JPEG on a white background.
 * @param spec - Versioned JPEG dimensions and quality.
 * @returns The vips arguments, reading stdin and writing JPEG to stdout.
 * @throws {never} Never.
 */
export function agentPictureArgs(spec: AgentPictureSpec): string[] {
  return [
    "thumbnail_source", "[descriptor=0]",
    `.jpg[Q=${spec.quality},keep=none,background=255]`,
    String(spec.longEdge), "--height", String(spec.longEdge), "--size", "down",
    "--output-profile", "srgb",
  ];
}

/** What an MP3 may add to the length of what it was made of: the encoder fills its last frame and its own delay. */
const MP3_ADDS_SECONDS = 0.06;

/**
 * Encode an object's sound as an MP3 that plays no longer than it, since an audio cut to exactly a model's longest
 * would otherwise come out past it.
 * @param objectUrl - Where the container reads the object.
 * @param spec - The bitrate.
 * @param durationSeconds - How long the object plays, when known.
 * @returns The ffmpeg arguments, writing the MP3 to stdout.
 * @throws {never} Never.
 */
export function modelAudioArgs(objectUrl: string, spec: ModelAudioSpec, durationSeconds: number | null): string[] {
  return [
    "-v", "error", "-nostdin",
    "-protocol_whitelist", protocolsFor("object"),
    "-i", objectUrl,
    "-map", "0:a:0", "-map_metadata", "-1",
    ...(durationSeconds !== null && durationSeconds > 2 * MP3_ADDS_SECONDS ? ["-t", (durationSeconds - MP3_ADDS_SECONDS).toFixed(3)] : []),
    "-ar", "44100", "-c:a", "libmp3lame", "-b:a", `${spec.kbps}k`, "-f", "mp3", "pipe:1",
  ];
}

/** One stream as ffprobe writes it. */
interface RawStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: { rotation?: unknown }[];
  sample_aspect_ratio?: string;
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
  pix_fmt?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  start_pts?: string;
  duration_ts?: string;
  time_base?: string;
}

/**
 * The sample rate and channel count an audio stream names, as numbers; a
 * field ffprobe could not read is left off.
 * @param raw - The stream as ffprobe wrote it.
 * @returns The fields it carries.
 */
function audioFieldsOf(raw: RawStream): { sampleRate?: number; channels?: number } {
  const rate = numberOrNull(raw.sample_rate);
  return {
    ...(rate === null || rate <= 0 ? {} : { sampleRate: rate }),
    ...(typeof raw.channels === "number" && raw.channels > 0 ? { channels: raw.channels } : {}),
  };
}

/**
 * One frame rate ffprobe wrote as a fraction (`30000/1001`).
 * @param raw - The field as written.
 * @returns Frames per second, or null for `0/0` or anything unreadable.
 */
function rateOf(raw: string | undefined): number | null {
  const match = raw === undefined ? null : /^(\d+)\/(\d+)$/.exec(raw);
  if (match === null) return null;
  const rate = Number(match[1]) / Number(match[2]);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * A video stream's frame rate: its average rate, or the base rate when
 * ffprobe could not average one (it writes `0/0`); left off when it read neither.
 * @param raw - The stream as ffprobe wrote it.
 * @returns The field to spread.
 */
function frameRateOf(raw: RawStream): { frameRate?: number } {
  if (raw.codec_type !== "video") return {};
  const rate = rateOf(raw.avg_frame_rate) ?? rateOf(raw.r_frame_rate);
  return rate === null ? {} : { frameRate: rate };
}

/**
 * Read one number ffprobe wrote as text.
 *
 * It writes `"N/A"` for anything it could not determine, which is not a
 * duration and is not zero either.
 * @param raw - The field as written.
 * @returns The number, or null when there is none.
 */
function numberOrNull(raw: unknown): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * The display matrix's rotation, when the stream carries one.
 *
 * It arrives in its own section: ffprobe writes a `side_data_list` per stream,
 * and a stream with no matrix has no list at all. Spread rather than set, so a
 * stream that carries none has no key instead of an undefined one.
 * @param raw - One stream or frame as ffprobe wrote it.
 * @returns The rotation to spread, or nothing.
 */
function spreadRotation(raw: {
  side_data_list?: { rotation?: unknown }[];
}): { rotation?: number } {
  const found = raw.side_data_list?.find(
    (side) => typeof side.rotation === "number",
  );
  return found === undefined ? {} : { rotation: found.rotation as number };
}

/** One frame as ffprobe writes it under `-read_intervals %+#1`. */
interface RawFrame {
  stream_index?: number;
  side_data_list?: { rotation?: unknown }[];
}

/**
 * The rotation a stream is shown at.
 *
 * One angle, taken once: the first frame of this stream when it reports one,
 * since that is where a JPEG's EXIF orientation appears, and otherwise the
 * stream's own display matrix. A rotated video reports the same angle in both
 * places, and reading both would turn it back.
 * @param raw - One stream as ffprobe wrote it.
 * @param frames - The frames ffprobe read.
 * @returns The rotation to spread, or nothing.
 */
function rotationOf(raw: RawStream, frames: RawFrame[]): { rotation?: number } {
  const frame = frames.find((f) => f.stream_index === (raw.index ?? 0));
  const fromFrame = frame === undefined ? {} : spreadRotation(frame);
  return "rotation" in fromFrame ? fromFrame : spreadRotation(raw);
}

/**
 * A stream's `alpha_mode` tag, whatever case its key is in.
 * @param raw - The stream.
 * @returns The tag as a field, or nothing.
 * @throws {never} Never.
 */
function alphaModeOf(raw: RawStream): { alphaMode?: string } {
  const found = Object.entries(raw.tags ?? {}).find(([key]) => key.toLowerCase() === "alpha_mode");
  return found === undefined ? {} : { alphaMode: found[1] };
}

/**
 * A video stream's sample aspect ratio when it is not square; 0:1 (unknown) reads as square.
 * @param raw - The stream.
 * @returns The ratio as a field, or nothing.
 * @throws {never} Never.
 */
function sampleAspectRatioOf(raw: RawStream): { sampleAspectRatio?: { numerator: number; denominator: number } } {
  const ratio = raw.codec_type === "video" ? /^(\d+):(\d+)$/u.exec(raw.sample_aspect_ratio ?? "") : null;
  if (ratio === null) return {};
  const [numerator, denominator] = [Number(ratio[1]), Number(ratio[2])];
  return numerator > 0 && denominator > 0 && numerator !== denominator ? { sampleAspectRatio: { numerator, denominator } } : {};
}

/**
 * Read ffprobe's JSON into the shape the container answers with.
 *
 * Output it cannot read answers as nothing found, which is what a medium with
 * no streams looks like too. Either is the answer about the file: the upload
 * stands without numbers and the file is not read again (inner#2379). A run of
 * ffprobe that ended without an answer throws before it gets here.
 * @param stdout - What ffprobe wrote.
 * @returns The normalised report.
 */
export function readProbeOutput(stdout: string): ProbeReport {
  let parsed: {
    streams?: RawStream[];
    frames?: RawFrame[];
    format?: { duration?: unknown };
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    return NOTHING_FOUND;
  }
  const frames = parsed.frames ?? [];
  const streams: ProbeStream[] = (parsed.streams ?? []).map((raw) => ({
    index: raw.index ?? 0,
    codecType: raw.codec_type ?? "",
    codecName: raw.codec_name ?? null,
    width: raw.width ?? null,
    height: raw.height ?? null,
    attachedPic: raw.disposition?.attached_pic === 1,
    ...alphaModeOf(raw),
    ...rotationOf(raw, frames),
    ...sampleAspectRatioOf(raw),
    ...(raw.color_transfer === undefined ? {} : { colorTransfer: raw.color_transfer }),
    ...(raw.color_primaries === undefined ? {} : { colorPrimaries: raw.color_primaries }),
    ...(raw.color_space === undefined ? {} : { colorSpace: raw.color_space }),
    ...(raw.pix_fmt === undefined ? {} : { pixelFormat: raw.pix_fmt }),
    ...audioFieldsOf(raw),
    ...frameRateOf(raw),
  }));
  return {
    streams,
    durationSeconds: numberOrNull(parsed.format?.duration),
  };
}
