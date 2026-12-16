// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The public page reader's process answers and starts Chromium as main's did
 * (inner#2181 design 4.15.1 ingest row, 4.15.3 row 5, 4.15.7 item 11;
 * private-repo split test spec PS-25). Layer `unit`, on Node.
 *
 * `server.ts` is loaded as the image runs it on Cloudflare
 * (`READER_EGRESS=platform`, `src/web-reader-container.ts`), with
 * `createServer` caught so its listener can be served on a free local port,
 * Chromium's launch recorded instead of run, and the page reading replaced by
 * a stand-in. Expected, from main (`web-reader/src/server.ts:48, 420-421`):
 * `GET /read` answers 404 with an empty body, and Chromium starts with
 * exactly `--no-sandbox`. That the public build has no `/invoke` entry is
 * held in `server-public-routes.public-edition.node.test.ts`.
 */

import type * as NodeHttp from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type * as Playwright from "playwright-core";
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

/** Chromium's launch, recorded. */
const launch = vi.hoisted(() => vi.fn(async (_options?: { args?: string[] }) => ({})));

vi.mock("playwright-core", async (importOriginal) => {
  const actual = await importOriginal<typeof Playwright>();
  return { ...actual, chromium: { ...actual.chromium, launch } };
});

/** The page reading, stood in for: no page is opened. */
vi.mock("../read-all.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAll: vi.fn(async () => []),
}));

/** The local server the caught listener is served on. */
let server: Server;
let base: string;

beforeAll(async () => {
  vi.stubEnv("READER_EGRESS", "platform");
  await import("../server.js");
  const listener = caught.listener;
  if (listener === undefined) throw new Error("web-reader/src/server.ts handed createServer no listener");
  const http = await vi.importActual<typeof NodeHttp>("node:http");
  server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A legal read-pages request (`readPagesRequestSchema`). */
const READ = {
  urls: ["https://example.com/"],
  deadlineAt: Date.now() + 60_000,
  pageTimeoutMs: 10_000,
  settleMs: 0,
  concurrency: 1,
  maxBytes: 1_048_576,
};

describe("PS-25 the page reader serves POST /read and starts Chromium with --no-sandbox alone", () => {
  it("PS-25 answers GET /read with 404 and an empty body", async () => {
    const response = await fetch(`${base}/read`);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("PS-25 launches Chromium with exactly --no-sandbox when the platform handles egress", async () => {
    const response = await fetch(`${base}/read`, { method: "POST", body: JSON.stringify(READ) });
    await response.arrayBuffer();
    expect(launch).toHaveBeenCalled();
    for (const [options] of launch.mock.calls) expect(options?.args).toEqual(["--no-sandbox"]);
  });

  it("answers a body that is not JSON with 500 and the parse error, as main did", async () => {
    const response = await fetch(`${base}/read`, { method: "POST", body: "{not json" });
    expect(response.status).toBe(500);
    expect((await response.text()).trim()).not.toBe("");
  });
});
