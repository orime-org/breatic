// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The page reader's request listener: `POST /read` runs the read and sends its
 * answer; anything else answers 404 with an empty body. A read that throws
 * answers 500 with its message.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

/** The `/read` handling: a request body in, the answer out. */
export type ReadPages = (body: string) => Promise<Response>;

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
 * Write an answer.
 * @param res - The response.
 * @param answer - What to send.
 * @returns Nothing, once it is sent.
 */
async function send(res: ServerResponse, answer: Response): Promise<void> {
  const body = Buffer.from(await answer.arrayBuffer());
  const headers: Record<string, string> = {};
  answer.headers.forEach((value, name) => (headers[name] = value));
  res.writeHead(answer.status, headers).end(body);
}

/**
 * The listener that serves `POST /read`.
 * @param read - The `/read` handling.
 * @returns The listener.
 */
export function readListener(read: ReadPages): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    void (async () => {
      if (req.method !== "POST" || req.url !== "/read") {
        res.writeHead(404).end();
        return;
      }
      try {
        await send(res, await read(await textOf(req)));
      } catch (err) {
        console.error("web_reader_request_failed", err);
        if (!res.headersSent) res.writeHead(500).end(err instanceof Error ? err.message : String(err));
      }
    })();
  };
}
