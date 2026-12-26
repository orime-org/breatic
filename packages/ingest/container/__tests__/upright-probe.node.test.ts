// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One container run that turns a picture upright (inner#1367 §4.4): turn it,
 * probe and preview the turned picture where it lies, then write it back with
 * its pixel size. Writing last is what lets a re-delivery of the finish answer
 * from the object alone.
 */

import { describe, expect, it } from "vitest";

import { readPpm, writePpm } from "../seam-join.js";
import { runUpright, type UprightDeps } from "../upright-probe.js";
import type { UprightOrder, UprightWriteTarget } from "@ingest/upright-run.js";

const ORDER: UprightOrder = {
  writeUrl: "http://upright.local/image/2026-10-10/1_x_upright.jpg",
  contentType: "image/jpeg",
  lossless: false,
  quality: 90,
  maxBytes: 1024,
};

/** What ffprobe answers for a 3000x4000 picture. */
const PROBED = JSON.stringify({
  streams: [{ index: 0, codec_type: "video", codec_name: "mjpeg", width: 3000, height: 4000 }],
  format: {},
});

/** Deps that record every step and answer as told. */
function deps(over: Partial<{ turned: Buffer | null; writeStatus: number }> = {}): UprightDeps & {
  steps: string[];
  written: { url: UprightWriteTarget; headers: Record<string, string>; body: Uint8Array } | null;
} {
  const record = {
    steps: [] as string[],
    written: null as { url: UprightWriteTarget; headers: Record<string, string>; body: Uint8Array } | null,
  };
  const turned = "turned" in over ? over.turned! : Buffer.from("upright-bytes");
  return Object.assign(record, {
    openObject: async () => {
      record.steps.push("open");
      return new ReadableStream<Uint8Array>();
    },
    runTool: async (program: string, args: string[], run: { maxBytes: number }) => {
      if (program === "vips" && (args[0] === "autorot" || args[0] === "wrap")) {
        record.steps.push(`${args[0] === "wrap" ? "roll" : "turn"}:${run.maxBytes}`);
        return turned;
      }
      if (program === "ffprobe") {
        record.steps.push(`probe:${args.at(-1) ?? ""}`);
        return Buffer.from(PROBED);
      }
      record.steps.push("preview");
      return Buffer.from("webp");
    },
    writeTemp: async () => {
      record.steps.push("temp");
      return { path: "/tmp/upright/picture", remove: async () => { record.steps.push("cleanup"); } };
    },
    put: async (url: UprightWriteTarget, headers: Record<string, string>, body: Uint8Array) => {
      record.steps.push("write");
      record.written = { url, headers, body: new Uint8Array(body) };
      return over.writeStatus ?? 200;
    },
  });
}

/** A run whose deadline is well ahead. */
const AHEAD = { wantPreview: true, deadlineAt: Date.now() + 60_000 };

describe("turning a picture upright in the container", () => {
  it("turns it, probes and previews the turned picture, and writes it back last", async () => {
    const d = deps();

    const ran = await runUpright("http://r2.local/k.jpg", ORDER, AHEAD, AbortSignal.timeout(60_000), d);

    expect(d.steps).toEqual([
      "open",
      `turn:${ORDER.maxBytes}`,
      "temp",
      "probe:/tmp/upright/picture",
      "preview",
      "write",
      "cleanup",
    ]);
    expect(ran.outcome).toEqual({ state: "written" });
    expect(ran.preview).toEqual(new Uint8Array(Buffer.from("webp")));
  });

  it("writes the turned bytes with the pixel size it measured on them", async () => {
    const d = deps();

    await runUpright("http://r2.local/k.jpg", ORDER, AHEAD, AbortSignal.timeout(60_000), d);

    expect(d.written).toEqual({
      url: ORDER.writeUrl,
      headers: { "x-upright-width": "3000", "x-upright-height": "4000" },
      body: new Uint8Array(Buffer.from("upright-bytes")),
    });
  });

  it("rolls it half its width instead when that is what was ordered", async () => {
    const d = deps();

    const ran = await runUpright("http://r2.local/k.jpg", ORDER, { ...AHEAD, roll: true }, AbortSignal.timeout(60_000), d);

    expect(d.steps).toContain(`roll:${ORDER.maxBytes}`);
    expect(d.steps).not.toContain(`turn:${ORDER.maxBytes}`);
    expect(ran.outcome).toEqual({ state: "written" });
  });

  // inner#1696: the model that closed the seam redrew the whole picture, so only its middle is taken.
  it("lays a repaired picture into the one it was repaired from before rolling it", async () => {
    /**
     * A grey wall as vips hands it over.
     * @param post - The level of what stands in the middle of it.
     * @returns The PPM.
     */
    const wall = (post: number): Buffer =>
      writePpm({ width: 400, height: 200, data: Uint8Array.from({ length: 400 * 200 * 3 }, (_, i) => (Math.abs((Math.floor(i / 3) % 400) - 200) < 5 ? post : 100)) });
    const d = deps();
    const opened: string[] = [];
    const runs: { args: string[]; input: unknown }[] = [];
    d.openObject = async (url) => {
      opened.push(url);
      return new ReadableStream<Uint8Array>();
    };
    const { runTool } = d;
    d.runTool = async (program, args, run) => {
      runs.push({ args, input: run.input });
      if (args[2] !== ".ppm") return runTool(program, args, run);
      // The picture it was repaired from is read first, at its own size.
      return args.includes("force") ? wall(20) : wall(100);
    };

    const ran = await runUpright("http://r2.local/repaired.png", ORDER, { ...AHEAD, roll: { repairOf: "http://r2.local/first.png" } }, AbortSignal.timeout(60_000), d);

    expect(ran.outcome).toEqual({ state: "written" });
    expect(opened).toEqual(["http://r2.local/first.png", "http://r2.local/repaired.png"]);
    expect(runs[1]!.args).toEqual(expect.arrayContaining(["400", "200", "force"]));
    const rolled = readPpm(runs.find(({ args }) => args[0] === "wrap")!.input as Buffer)!;
    const middleRow = rolled.data.subarray(100 * 400 * 3, 101 * 400 * 3);
    expect([middleRow[0], middleRow[200 * 3], middleRow[399 * 3]]).toEqual([100, 20, 100]);
  });

  it.each([
    ["the picture it was repaired from is gone", "http://r2.local/first.png"],
    ["the repaired one is", "http://r2.local/repaired.png"],
  ])("answers a failed turn when %s", async (_what, gone) => {
    const d = deps();
    d.openObject = async (url) => (url === gone ? null : new ReadableStream<Uint8Array>());
    const { runTool } = d;
    d.runTool = async (program, args, run) =>
      args[2] === ".ppm" ? writePpm({ width: 400, height: 200, data: new Uint8Array(400 * 200 * 3) }) : runTool(program, args, run);

    const ran = await runUpright("http://r2.local/repaired.png", ORDER, { ...AHEAD, roll: { repairOf: "http://r2.local/first.png" } }, AbortSignal.timeout(60_000), d);

    expect(ran.outcome).toEqual({ state: "failed", step: "turn" });
    expect(d.written).toBeNull();
  });

  it("answers a failed turn, and writes nothing", async () => {
    const d = deps({ turned: null });

    const ran = await runUpright("http://r2.local/k.jpg", ORDER, AHEAD, AbortSignal.timeout(60_000), d);

    expect(ran.outcome).toEqual({ state: "failed", step: "turn" });
    expect(d.written).toBeNull();
  });

  it("answers a failed write when the write-back is refused", async () => {
    const d = deps({ writeStatus: 413 });

    const ran = await runUpright("http://r2.local/k.jpg", ORDER, AHEAD, AbortSignal.timeout(60_000), d);

    expect(ran.outcome).toEqual({ state: "failed", step: "write" });
  });

  it("leaves the preview out when the deadline has come, and still writes the picture", async () => {
    const d = deps();

    const ran = await runUpright(
      "http://r2.local/k.jpg",
      ORDER,
      { wantPreview: true, deadlineAt: Date.now() - 1 },
      AbortSignal.timeout(60_000),
      d,
    );

    expect(d.steps).not.toContain("preview");
    expect(ran.preview).toBeNull();
    expect(ran.outcome).toEqual({ state: "written" });
  });
});
