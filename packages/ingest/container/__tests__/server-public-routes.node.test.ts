// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media container's process answers main's routes as main's did
 * (inner#2181 design 4.15.3 row 5; private-repo split test spec PS-24). Layer
 * `unit`, on Node. That the public build has no `/invoke` entry is held in
 * `server-public-routes.public-edition.node.test.ts`.
 *
 * `container/server.ts` is loaded as the image runs it, with `createServer`
 * caught so its listener can be served on a free local port, and with the
 * work behind every route (ffprobe, the mini-tool runs, the long-media runs)
 * replaced by stand-ins. The expected answers are main's
 * (`container/server.ts:257-334`): only `POST` to a route path is served, a
 * `/run` body that is not JSON or names a schema version other than 2 is
 * refused, a v2 run is taken with 202, and a
 * long-media probe without `deadlineAt` is refused.
 */

import type * as NodeHttp from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The listener `server.ts` handed `createServer`. */
const caught = vi.hoisted(() => ({ listener: undefined as ((req: IncomingMessage, res: ServerResponse) => void) | undefined }));

vi.mock("node:http", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeHttp>();
  const createServer = ((listener: (req: IncomingMessage, res: ServerResponse) => void) => {
    caught.listener = listener;
    return { listen: () => undefined };
  }) as unknown as typeof actual.createServer;
  return { ...actual, default: { ...actual, createServer }, createServer };
});

/** The stand-ins for the work behind the routes. */
const standIns = vi.hoisted(() => ({
  runJob: vi.fn(async () => undefined),
  runPlanJob: vi.fn(async () => undefined),
  runLongMediaProbe: vi.fn(async () => undefined),
  runLongMediaSegment: vi.fn(async () => undefined),
  runTool: vi.fn(async () => {
    throw new Error("stand-in: no tool runs in this test");
  }),
  probeServedObject: vi.fn(async () => {
    throw new Error("stand-in: no served object is probed in this test");
  }),
}));

vi.mock("@ingest/container/mini-tool-run.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runJob: standIns.runJob,
}));
vi.mock("@ingest/container/plan-run.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runPlanJob: standIns.runPlanJob,
}));
vi.mock("@ingest/container/long-media-probe.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runLongMediaProbe: standIns.runLongMediaProbe,
}));
vi.mock("@ingest/container/long-media-segment.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runLongMediaSegment: standIns.runLongMediaSegment,
}));
vi.mock("@ingest/container/run-tool.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runTool: standIns.runTool,
}));
vi.mock("@ingest/container/served-object-read.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeServedObject: standIns.probeServedObject,
}));

/** The local server the caught listener is served on. */
let server: Server;
let base: string;

beforeAll(async () => {
  await import("@ingest/container/server.js");
  const listener = caught.listener;
  if (listener === undefined) throw new Error("container/server.ts handed createServer no listener");
  const http = await vi.importActual<typeof NodeHttp>("node:http");
  server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * Send one request to the container.
 * @param method - The method.
 * @param path - The path.
 * @param body - The body, if any.
 * @returns Its status and body text.
 */
async function send(method: string, path: string, body?: string): Promise<{ status: number; text: string }> {
  const response = await fetch(`${base}${path}`, { method, ...(body !== undefined && { body }) });
  return { status: response.status, text: await response.text() };
}

/** A legal v2 run body (`PlanRunBody`). */
const V2_RUN = JSON.stringify({
  schemaVersion: 2,
  attemptId: "30000000-0000-4000-8000-000000000001",
  deadlineAt: Date.now() + 7_200_000,
  limits: { probeStdoutBytes: 1_048_576, analysisStdoutBytes: 1_048_576, stderrTailBytes: 4096 },
  inputs: [],
  outputs: [],
  reportUrl: "http://jobs.local/report",
});

describe("PS-24 the public media container serves main's routes", () => {
  it("PS-24 answers GET /probe with 404 and an empty body", async () => {
    expect(await send("GET", "/probe")).toEqual({ status: 404, text: "" });
  });

  it("PS-24 answers POST /run with a body that is not JSON with 400", async () => {
    expect((await send("POST", "/run", "not-json")).status).toBe(400);
  });

  it("PS-24 answers POST /run naming schema version 3 with 400", async () => {
    expect((await send("POST", "/run", JSON.stringify({ schemaVersion: 3 }))).status).toBe(400);
  });

  it("PS-24 answers POST /run with a legal v2 body with 202", async () => {
    expect((await send("POST", "/run", V2_RUN)).status).toBe(202);
  });

  it("PS-24 answers POST /long-media/probe without deadlineAt with 400", async () => {
    const body = JSON.stringify({ objectUrl: "http://media.local/source", reportUrl: "http://jobs.local/report" });
    expect((await send("POST", "/long-media/probe", body)).status).toBe(400);
  });
});
