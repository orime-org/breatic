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
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MEDIA_CONTAINER_ROUTES } from "@ingest/container/media-routes.js";
import { routeListener } from "@ingest/container/route-listener.js";
import { PROBE_PATH, readProbeAnswer } from "@ingest/probe-answer.js";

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
 * Ask the container's `/probe` for one object, wanting its cover.
 * @param url - The object.
 * @returns The answer.
 */
async function probe(url: string): Promise<Response> {
  const base = await listen(routeListener(MEDIA_CONTAINER_ROUTES));
  return fetch(`${base}${PROBE_PATH}`, {
    method: "POST",
    body: JSON.stringify({ objectUrl: url, wantCover: true, deadlineAt: Date.now() + 60_000 }),
  });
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
   * Probe the film with one tool killed as soon as it starts, as the kernel
   * does when memory runs out: the container itself stays up.
   * @param program - The tool.
   * @returns The answer.
   */
  async function probeWhileKilling(program: string): Promise<Response> {
    const killed = join(dir, `killed-${program}`);
    mkdirSync(killed);
    writeFileSync(join(killed, program), "#!/bin/sh\nkill -9 $$\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${killed}:${process.env.PATH}`);
    return probe(await objectUrl(film));
  }

  it("answers 500 when the system kills ffprobe", async () => {
    const answer = await probeWhileKilling("ffprobe");

    expect(answer.status).toBe(500);
    expect(await answer.text()).toContain("ffprobe");
  });

  it("answers the numbers, saying the cover was missed, when the system kills ffmpeg", async () => {
    const answer = await readProbeAnswer(await probeWhileKilling("ffmpeg"));

    expect(answer).toMatchObject({ answered: true, coverMissed: true, cover: null });
    expect(answer.report.streams[0]).toMatchObject({ width: 320, height: 180 });
    expect(answer.report.durationSeconds).toBe(1);
  });

  it("answers 200 with an empty report for a file nothing can read", async () => {
    const answer = await probe(await objectUrl(Buffer.alloc(4_096, 7)));

    expect(answer.status).toBe(200);
    expect(await readProbeAnswer(answer)).toMatchObject({ answered: true, report: { durationSeconds: null, streams: [] }, cover: null });
  });
});
