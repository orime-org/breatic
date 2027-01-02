// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `/probe` tells a read that did not finish from a file with nothing to read
 * (inner#2379 design 5, acceptance 5 and 6): the first answers 500 with the
 * error's text, which the Worker tries again; the second answers 200 with an
 * empty report, which settles the read.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MEDIA_CONTAINER_ROUTES } from "@ingest/container/media-routes.js";
import { routeListener } from "@ingest/container/route-listener.js";
import { mediaNumbersFor } from "@ingest/media-metadata.js";
import { PROBE_PATH, readProbeAnswer, type ProbeRequest } from "@ingest/probe-answer.js";

let dir: string;
let film: Buffer;
const servers: Server[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "probe-route-"));
  const path = join(dir, "film.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:d=1:r=10",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", path]);
  film = readFileSync(path);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * Listen on a free local port until the case ends.
 * @param listener - What answers.
 * @returns The base address.
 */
async function listen(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * Serve an object without byte ranges, whose reads break off half way from
 * the given one on.
 * @param bytes - The object.
 * @param breaksFrom - The first read that breaks off, counted from 1.
 * @returns Its address.
 */
async function objectUrl(bytes: Buffer, breaksFrom = Infinity): Promise<string> {
  let reads = 0;
  const base = await listen((_request, response) => {
    reads += 1;
    response.writeHead(200, { "content-length": bytes.length });
    if (reads < breaksFrom) response.end(bytes);
    else response.write(bytes.subarray(0, bytes.length >> 1), () => response.destroy());
  });
  return `${base}/film.mp4`;
}

/**
 * Ask the container's `/probe` for one object.
 * @param url - The object.
 * @param asked - What else is asked; a film's cover when left out.
 * @returns The answer.
 */
async function probe(url: string, asked: Partial<ProbeRequest> = { wantCover: true }): Promise<Response> {
  const base = await listen(routeListener(MEDIA_CONTAINER_ROUTES));
  return fetch(`${base}${PROBE_PATH}`, {
    method: "POST",
    body: JSON.stringify({ objectUrl: url, ...asked, deadlineAt: Date.now() + 60_000 }),
  });
}

/**
 * A 64x32 JPEG, carrying an EXIF orientation when one is given.
 * @param orientation - The orientation.
 * @returns The bytes.
 */
function picture(orientation?: number): Buffer {
  const path = join(dir, "picture.jpg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x32", "-frames:v", "1", path]);
  const bytes = readFileSync(path);
  if (orientation === undefined) return bytes;
  const exif = Buffer.from([...Buffer.from("Exif\0\0MM"), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([bytes.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, bytes.subarray(2)]);
}

describe("/probe", () => {
  it("answers the numbers and the cover of a film read to its end", async () => {
    const answer = await readProbeAnswer(await probe(await objectUrl(film)));

    expect(answer.report.streams[0]).toMatchObject({ width: 320, height: 180 });
    expect(answer.cover?.byteLength).toBeGreaterThan(0);
    expect(answer.coverMissed).toBe(false);
  });

  it("answers 500 naming the reason when the source breaks off during the probe", async () => {
    const answer = await probe(await objectUrl(film, 1));

    expect(answer.status).toBe(500);
    expect(await answer.text()).toContain("The stream read failed");
  });

  it("answers 500 when the source breaks off while the cover is cut", async () => {
    const answer = await probe(await objectUrl(film, 2));

    expect(answer.status).toBe(500);
    expect(await answer.text()).toContain("The stream read failed");
  });

  /**
   * Encode a tone.
   * @param args - How ffmpeg writes it, its file name last.
   * @returns The bytes.
   */
  function tone(...args: string[]): Buffer {
    const path = join(dir, args.at(-1)!);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", ...args.slice(0, -1), path]);
    return readFileSync(path);
  }

  it.each([
    ["an M4A cut to a model's longest", 15, ["sine=f=440:sample_rate=48000:d=15", "-ac", "2", "-c:a", "aac", "-movflags", "+faststart", "whole.m4a"]],
    ["an M4A cut to a model's shortest", 2, ["sine=f=440:sample_rate=48000:d=2", "-c:a", "aac", "-movflags", "+faststart", "short.m4a"]],
    ["one of many channels at a rate MP3 has none of", 3.3, ["sine=f=440:sample_rate=96000:d=3.3", "-af", "pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0", "-c:a", "aac", "-movflags", "+faststart", "many.m4a"]],
    ["a narrow recording", 2, ["sine=f=440:sample_rate=8000:d=2", "-c:a", "pcm_s16le", "narrow.wav"]],
  ])("makes an MP3 of %s that plays exactly as long as it", async (_what, seconds, args) => {
    const answer = await readProbeAnswer(await probe(await objectUrl(tone(...args)), { modelAudio: { version: 1, kbps: 192 } }));

    const path = join(dir, "made.mp3");
    writeFileSync(path, answer.modelAudio!);
    const [codec, rate, duration] = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,sample_rate:format=duration", "-of", "csv=p=0", path], { encoding: "utf8" }).split(/[\n,]/);
    expect([codec, rate]).toEqual(["mp3", "44100"]);
    expect(Number(duration)).toBeCloseTo(seconds, 3);
  });

  it("keeps the whole sound of an MP3 that states no length and reads as a shorter one", async () => {
    const source = tone("anoisesrc=d=4:a=0.8:r=44100", "-af", "apad=whole_dur=12", "-c:a", "libmp3lame", "-q:a", "2", "-write_xing", "0", "unstated.mp3");
    const answer = await readProbeAnswer(await probe(await objectUrl(source), { modelAudio: { version: 1, kbps: 192 } }));

    const path = join(dir, "made.mp3");
    writeFileSync(path, answer.modelAudio!);
    expect(answer.report.durationSeconds).toBeLessThan(11);
    expect(Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], { encoding: "utf8" }))).toBeCloseTo(12, 1);
  });

  it("makes no MP3 of a file that holds no sound", async () => {
    const answer = await readProbeAnswer(await probe(await objectUrl(film), { modelAudio: { version: 1, kbps: 192 } }));

    expect(answer).toMatchObject({ answered: true, modelAudio: null });
  });

  it("answers 500, and no shortened MP3, when the source breaks off while it is made", async () => {
    const answer = await probe(await objectUrl(tone("sine=f=440:sample_rate=48000:d=30", "-c:a", "pcm_s16le", "long.wav"), 2), { modelAudio: { version: 1, kbps: 192 } });

    expect(answer.status).toBe(500);
  });

  /**
   * Have one tool killed as soon as it starts, as the kernel does when memory
   * runs out: the container itself stays up.
   * @param program - The tool.
   */
  function kill(program: string): void {
    const killed = join(dir, `killed-${program}`);
    mkdirSync(killed, { recursive: true });
    writeFileSync(join(killed, program), "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${killed}:${process.env.PATH}`);
  }

  it("answers 500 when the system kills ffprobe", async () => {
    const url = await objectUrl(film);
    kill("ffprobe");

    const answer = await probe(url);

    expect(answer.status).toBe(500);
    expect(await answer.text()).toContain("ffprobe");
  });

  it("answers the numbers, saying the cover was missed, when the system kills ffmpeg", async () => {
    const url = await objectUrl(film);
    kill("ffmpeg");

    const answer = await readProbeAnswer(await probe(url));

    expect(answer).toMatchObject({ answered: true, coverMissed: true, cover: null });
    expect(answer.report.streams[0]).toMatchObject({ width: 320, height: 180 });
    expect(answer.report.durationSeconds).toBe(1);
  });

  it.each([
    ["stored upright", undefined, { width: 64, height: 32 }],
    ["shown on its side", 6, { width: 32, height: 64 }],
  ])("sizes a picture %s off its header, and previews it, when the system kills ffprobe", async (_what, orientation, size) => {
    const url = await objectUrl(picture(orientation));
    kill("ffprobe");

    const answer = await readProbeAnswer(await probe(url, { wantPreview: true }));

    expect(mediaNumbersFor("image/jpeg", answer.report)).toEqual({ ...size, durationSeconds: null });
    expect(answer.preview?.byteLength).toBeGreaterThan(0);
  });

  it("answers 500 for a sound when the system kills ffprobe", async () => {
    const url = await objectUrl(film);
    kill("ffprobe");

    expect((await probe(url, {})).status).toBe(500);
  });

  it("writes a picture turned upright with its size when the system kills ffprobe", async () => {
    let written: IncomingHttpHeaders = {};
    const store = await listen((request, response) => {
      written = request.headers;
      request.resume().on("end", () => response.end());
    });
    const url = await objectUrl(picture(6));
    kill("ffprobe");

    const answer = await readProbeAnswer(await probe(url, {
      upright: { writeUrl: `${store}/upright.jpg`, contentType: "image/jpeg", lossless: false, quality: 90, maxBytes: 1 << 20 },
    }));

    expect(answer.upright).toEqual({ state: "written" });
    expect(written).toMatchObject({ "x-upright-width": "32", "x-upright-height": "64" });
  });

  // Half the width across and nothing down, so rolling it twice gives the picture back (inner#1696).
  it("rolls a picture half its width, and back when it is rolled again", async () => {
    const path = join(dir, "roll.png");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x32", "-frames:v", "1", path]);
    /**
     * Decode a PNG to its pixels.
     * @param bytes - The PNG.
     * @returns Three bytes a pixel, 64 pixels a row.
     */
    const pixels = (bytes: Buffer): Buffer => execFileSync("ffmpeg", ["-loglevel", "error", "-f", "png_pipe", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: bytes });
    /**
     * Have the container roll a PNG.
     * @param bytes - The PNG.
     * @returns The rolled PNG it wrote back.
     */
    const roll = async (bytes: Buffer): Promise<Buffer> => {
      const parts: Buffer[] = [];
      const store = await listen((request, response) => {
        request.on("data", (part: Buffer) => parts.push(part)).on("end", () => response.end());
      });
      const answer = await readProbeAnswer(await probe(await objectUrl(bytes), {
        rolled: { writeUrl: `${store}/rolled.png`, contentType: "image/png", lossless: false, quality: 90, maxBytes: 1 << 20 },
      }));
      expect(answer.upright).toEqual({ state: "written" });
      return Buffer.concat(parts);
    };
    const original = pixels(readFileSync(path));

    const once = await roll(readFileSync(path));

    const row = 64 * 3;
    const expected = Buffer.concat(Array.from({ length: 32 }, (_, y) =>
      Buffer.concat([original.subarray(y * row + row / 2, (y + 1) * row), original.subarray(y * row, y * row + row / 2)])));
    expect(pixels(once).equals(expected)).toBe(true);
    expect(pixels(await roll(once)).equals(original)).toBe(true);
  });

  it("lays a repaired picture into the one it was repaired from, at that one's size, and rolls the two back", async () => {
    /**
     * Encode a grey picture.
     * @param size - Its pixel size.
     * @param drawn - What is drawn on it.
     * @returns The PNG.
     */
    const grey = (size: string, drawn = "null"): Buffer => {
      const path = join(dir, `grey-${size}.png`);
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", `color=c=0x787878:s=${size},${drawn}`, "-frames:v", "1", path]);
      return readFileSync(path);
    };
    /**
     * Read one picture's middle row at its two edges and its middle.
     * @param png - The picture.
     * @returns The three levels.
     */
    const across = (png: Buffer): (number | undefined)[] => {
      const pixels = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "png_pipe", "-i", "-", "-vf", "scale=400:200", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
      return [0, 200, 399].map((x) => pixels[(100 * 400 + x) * 3]);
    };
    const [repaired, kept] = [grey("200x100", "drawbox=x=96:w=8:color=black:t=fill"), grey("400x200")];
    const parts: Buffer[] = [];
    const store = await listen((request, response) => {
      request.on("data", (part: Buffer) => parts.push(part)).on("end", () => response.end());
    });

    const answer = await readProbeAnswer(await probe(await objectUrl(repaired), {
      rolled: { writeUrl: `${store}/rolled.png`, contentType: "image/png", lossless: false, quality: 90, maxBytes: 1 << 20, repairOf: await objectUrl(kept) },
    }));

    expect(answer.upright).toEqual({ state: "written" });
    expect(answer.report.streams[0]).toMatchObject({ width: 400, height: 200 });
    // Rolled back, what the repair drew at the back is at the two edges and the picture kept is the front.
    expect(across(Buffer.concat(parts))).toEqual([across(repaired)[1], across(kept)[1], across(repaired)[1]]);
    expect(across(repaired)[1]).not.toBe(across(kept)[1]);
  });

  it("answers 200 with an empty report for a file nothing can read", async () => {
    const answer = await probe(await objectUrl(Buffer.alloc(4_096, 7)));

    expect(answer.status).toBe(200);
    expect(await readProbeAnswer(answer)).toMatchObject({ answered: true, report: { durationSeconds: null, streams: [] }, cover: null });
  });
});
