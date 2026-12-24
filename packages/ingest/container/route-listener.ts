// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The media container's request listener: each route served directly, as the
 * Worker calls it. A route that answers when done sends its answer; one that
 * runs in the background answers 202 once it has read its body. Anything but
 * `POST` to a route path answers 404 with an empty body.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/**
 * One route: handed its request body, it resolves with its answer once its run
 * has ended. A route that runs in the background calls `accepted()` once it has
 * read its body; the listener answers 202 at that moment.
 */
export type ContainerRoute = (body: string, accepted: () => void) => Promise<Response>;

/**
 * A request's body, as text.
 * @param req - The request.
 * @returns Its body.
 */
async function textOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Write a route's answer: its status, its headers and its body.
 * @param res - The response to write.
 * @param answer - What the route answered.
 * @returns Nothing.
 */
function sendAnswer(res: ServerResponse, answer: Response): void {
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  if (answer.body === null) {
    res.end();
    return;
  }
  Readable.fromWeb(answer.body as NodeReadableStream<Uint8Array>).pipe(res);
}

/**
 * The listener that serves the routes directly.
 * @param routes - The routes, by path.
 * @returns The listener.
 */
export function routeListener(routes: Record<string, ContainerRoute>): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    void (async () => {
      const path = req.url ?? "";
      if (req.method !== "POST" || !Object.hasOwn(routes, path)) {
        res.writeHead(404).end();
        return;
      }
      let answered = false;
      const accepted = (): void => {
        if (answered) return;
        answered = true;
        res.writeHead(202).end();
      };
      try {
        const answer = await routes[path]!(await textOf(req), accepted);
        if (!answered) sendAnswer(res, answer);
        else await answer.body?.cancel();
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error("container_route_failed", { path, err: reason });
        // The Worker writes the reason down beside the status; only it reads this answer.
        if (!answered) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(reason);
      }
    })();
  };
}
