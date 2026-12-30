// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The segment retake composite (inner#2262 design §4.2, §4.4): the source's grid frames with the model's result laid over
 * the span. The model starts on the head still and ends on the tail still but returns both in slightly different colour,
 * so each end's colour is measured against its still and the correction runs from one end to the other. FFmpeg does the
 * whole chunk in one graph, so no decoded frame reaches the disk.
 */
import type { MiniToolPlanRetakeComposite } from "@shared/upload/mini-tool-plan-types.js";
import { runPlanCommand } from "@ingest/container/plan-command.js";
import { decodedPicture } from "@ingest/container/playback-command.js";
import { RGB_8_BIT } from "@ingest/shown-picture.js";
import {
  BT709_TAGS, HEAD, decodeGridWindow, local, picture, placement, probeModelResultDecode, readResultFrames, RecipeFailure, sourceFacts, videoOutput, type Run,
} from "@ingest/container/presentation-recipes.js";

/** One channel's correction: value x gain + offset, in 8-bit levels. */
interface Correction { gain: number; offset: number }
/** The corrections of red, green and blue. */
type ColourFit = readonly [Correction, Correction, Correction];
/** What a composite reads and writes. */
interface RetakeRequest { inputs: ReadonlyMap<string, string>; output: string; directory: string }

const IDENTITY: ColourFit = [{ gain: 1, offset: 0 }, { gain: 1, offset: 0 }, { gain: 1, offset: 0 }];
/** The width pictures are compared at: enough pixels for a fit, few enough to hold four of them. */
const FIT_WIDTH = 320;
const FIT_ROUNDS = 3;
/** The share of pixels a round keeps, so a detail the model drew differently does not bend the fit. */
const FIT_KEPT = 0.7;
/** The variance under which a channel is flat and only its offset can be measured. */
const FLAT_VARIANCE = 16;
/** The model returns a few levels of drift; a pair further apart than this shows two different pictures. */
const MAX_GAIN_CHANGE = 0.1;
const MAX_MID_SHIFT = 16;
/** The clock the two corrected copies are faded over, any constant rate. */
const FADE_FPS = 25;

/**
 * The line that brings one channel of a result frame to its still: least squares, refitted on the pixels it explains best.
 * @param result - The result frame's RGB.
 * @param still - The still's RGB, the same size.
 * @param channel - The channel.
 * @returns The correction, or null when the two are not the same picture.
 * @throws {never} Never.
 */
function fitChannel(result: Uint8Array, still: Uint8Array, channel: number): Correction | null {
  const count = result.length / 3;
  const errors = new Float32Array(count);
  const differences = Float32Array.from({ length: count }, (_unused, pixel) => still[pixel * 3 + channel]! - result[pixel * 3 + channel]!).sort();
  // The first pixels kept are those nearest the median shift, so a part the model drew differently never enters a fit.
  let line: Correction = { gain: 1, offset: differences[Math.floor(count / 2)]! };
  for (let round = 0; round < FIT_ROUNDS; round += 1) {
    for (let pixel = 0; pixel < count; pixel += 1) errors[pixel] = Math.abs(still[pixel * 3 + channel]! - (result[pixel * 3 + channel]! * line.gain + line.offset));
    const limit = Float32Array.from(errors).sort()[Math.min(count - 1, Math.floor(count * FIT_KEPT))]!;
    let [n, sx, sy, sxx, sxy] = [0, 0, 0, 0, 0];
    for (let pixel = 0; pixel < count; pixel += 1) {
      if (errors[pixel]! > limit) continue;
      const [x, y] = [result[pixel * 3 + channel]!, still[pixel * 3 + channel]!];
      n += 1; sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    const variance = sxx / n - (sx / n) ** 2;
    const gain = variance < FLAT_VARIANCE ? 1 : (sxy / n - (sx / n) * (sy / n)) / variance;
    line = { gain, offset: sy / n - gain * (sx / n) };
  }
  const same = Math.abs(line.gain - 1) <= MAX_GAIN_CHANGE && Math.abs(128 * line.gain + line.offset - 128) <= MAX_MID_SHIFT;
  return same ? line : null;
}

/**
 * The correction that brings a result frame to its still, none when the two are not the same picture.
 * @param result - The result frame's RGB.
 * @param still - The still's RGB, the same size.
 * @returns The three channels' corrections.
 * @throws {never} Never.
 */
function fitColour(result: Uint8Array, still: Uint8Array): ColourFit {
  const [red, green, blue] = [0, 1, 2].map((channel) => fitChannel(result, still, channel));
  return red == null || green == null || blue == null ? IDENTITY : [red, green, blue];
}

/**
 * The `lutrgb` filter of a correction on 16-bit RGB.
 * @param fit - The correction.
 * @returns The filter text.
 * @throws {never} Never.
 */
function lut(fit: ColourFit): string {
  return `lutrgb=${fit.map(({ gain, offset }, at) => `${"rgb"[at]!}=clip(val*${gain.toFixed(6)}+${(offset * 257).toFixed(3)}\\,minval\\,maxval)`).join(":")}`;
}

/**
 * Composite a retake's result over a chunk.
 * @param recipe - The composite.
 * @param request - Its inputs and where it writes.
 * @param run - The lifetime and IO bounds.
 * @returns Nothing once written.
 * @throws {RecipeFailure} `model_output_mismatch` when the result has fewer than two frames.
 * @throws {Error} When FFprobe or FFmpeg fails.
 */
export async function retakeComposite(recipe: MiniToolPlanRetakeComposite, request: RetakeRequest, run: Run): Promise<void> {
  const { target, range, grid, frames, head, tail } = recipe;
  const { rect } = placement(target);
  const count = frames.end - frames.start;
  const file = local(request.inputs, recipe.inputId);
  const facts = await sourceFacts(file, run);
  const onGrid = `settb=${grid.fps.denominator}/${grid.fps.numerator}`;
  const { video, muxer } = videoOutput(target, grid.fps);
  const first = Math.max(0, range.startFrame - frames.start);
  const last = Math.min(count, range.startFrame + range.frameCount - frames.start) - 1;
  const source = `[g]${decodedPicture(target.colorMatrix, facts.range, rect.width, rect.height, { format: "yuv444p", bt709: true })},${BT709_TAGS},${onGrid},setpts=N[v]`;
  const written = `trim=end_frame=${count},${picture({ ...target, colorMatrix: "bt709", toneMap: "none" }, "tv", "o")}[c]`;
  // A chunk that does not meet the span never opens the result.
  const span = last < first ? null : await spanGraph();
  await decodeGridWindow({ file, grid, source: recipe.source, frames }, facts, request.directory, run, (input, graph) => [
    ...input, ...(span === null ? [] : ["-i", local(request.inputs, recipe.result)]), "-filter_complex",
    [graph, source, ...(span === null ? [`[v]${written}`] : [span, `[v][r]overlay=format=yuv444:enable=between(n\\,${first}\\,${last}),${written}`])].join(";"),
    "-map", "[c]", ...video, "-an", ...muxer, request.output,
  ]);

  /**
   * The graph that turns the result into the corrected picture each chunk frame shows, `[1:v:0]` to `[r]`.
   * @returns The graph text.
   * @throws {RecipeFailure} `model_output_mismatch` when the result has fewer than two frames.
   * @throws {Error} When FFprobe or FFmpeg fails.
   */
  async function spanGraph(): Promise<string> {
    const result = local(request.inputs, recipe.result);
    const steps = await readResultFrames(result, run) - 1;
    if (!(steps >= 1)) throw new RecipeFailure("model_output_mismatch");
    const decode = await probeModelResultDecode(result, run);
    const size = { width: FIT_WIDTH, height: Math.max(1, Math.round((FIT_WIDTH * rect.height) / rect.width)) };
    const bytes = size.width * size.height * 3;
    /**
     * Pictures of a file at the comparison size.
     * @param path - The file.
     * @param filter - The filters before the scale, and the scale's decode options.
     * @param filter.before - The filters before it.
     * @param filter.options - Its options.
     * @returns Their RGB, one after the other.
     * @throws {Error} When FFmpeg fails.
     */
    const small = (path: string, filter: { before: string; options: string }): Promise<Buffer> => runPlanCommand("ffmpeg", [...HEAD, "-i", path, "-map", "0:v:0", "-fps_mode", "passthrough",
      "-vf", `${filter.before}scale=${size.width}:${size.height}:flags=area+accurate_rnd+full_chroma_int${filter.options},${RGB_8_BIT},format=rgb24`, "-f", "rawvideo", "pipe:1"], run);
    const ends = await small(result, { before: `select=eq(n\\,0)+eq(n\\,${steps}),`, options: `:${decode}` });
    if (ends.length !== 2 * bytes) throw new RecipeFailure("model_output_mismatch");
    const headFit = fitColour(ends.subarray(0, bytes), await small(local(request.inputs, head.inputId), { before: "", options: "" }));
    const tailFit = tail === undefined ? headFit : fitColour(ends.subarray(bytes), await small(local(request.inputs, tail.inputId), { before: "", options: "" }));
    const reach = (tail?.frameIndex ?? grid.frameCount - 1) - head.frameIndex;
    /**
     * The chunk frame from which a result frame shows: the first whose nearest result frame it is (`retakeFrameSlot`).
     * @param frame - The result frame, as FFmpeg expression text.
     * @returns The expression.
     * @throws {never} Never.
     */
    const from = (frame: string): string => `max(0\\,${head.frameIndex - frames.start}+ceil((2*${frame}-1)*${reach}/${2 * steps}-0.000001))`;
    return [
      `[1:v:0]scale=${rect.width}:${rect.height}:${decode},format=gbrp16le,settb=1/${FADE_FPS},setpts=N,fps=${FADE_FPS},split[h][t]`,
      `[h]${lut(headFit)}[hc]`, `[t]${lut(tailFit)}[tc]`,
      // A frame's correction lies as far between the two ends' as the frame does.
      `[hc][tc]xfade=transition=fade:duration=${(steps / FADE_FPS).toFixed(6)}:offset=0,scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,setsar=1,${BT709_TAGS},` +
        `${onGrid},setpts=${from("N")},select=gt(${from("(n+1)")}\\,${from("n")})[r]`,
    ].join(";");
  }
}
