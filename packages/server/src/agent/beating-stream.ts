// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getAgentConfig } from "@breatic/core";
import { trackRun } from "@server/agent/shutdown-flag.js";

/**
 * An SSE body that says it is alive until its work is done, its reader leaves
 * or the server shuts down.
 * @param options - What it carries.
 * @param options.left - The request's own signal, which hears a reader gone before the body is read.
 * @param options.beat - Called for each beat: writes it, and does what goes with it.
 * @param options.run - Writes the stream; its signal says the reader left. The stream ends when it settles.
 * @param options.onError - Called with an error `run` or a beat throws.
 * @returns The body.
 * @throws {never} Never.
 */
export function beatingStream(options: {
  left: AbortSignal;
  beat: (write: (text: string) => void) => void | Promise<void>;
  run: (write: (text: string) => void, signal: AbortSignal) => Promise<void>;
  onError: (err: unknown) => void;
}): ReadableStream<string> {
  const { left, beat, run, onError } = options;
  const stop = new AbortController();
  return new ReadableStream<string>({
    async start(controller) {
      const untrack = trackRun(stop);
      if (left.aborted) stop.abort();
      left.addEventListener("abort", () => stop.abort(), { once: true });
      /**
       * Write to the reader, unless it has left.
       * @param text - The text.
       */
      const write = (text: string): void => {
        if (!stop.signal.aborted) controller.enqueue(text);
      };
      /** One beat; one that fails is told and the next one tries again. */
      const once = (): void => {
        void (async () => beat(write))().catch(onError);
      };
      const timer = setInterval(once, getAgentConfig().sse_heartbeat_interval_ms);
      try {
        await run(write, stop.signal);
      } catch (err) {
        onError(err);
      } finally {
        clearInterval(timer);
        untrack();
      }
      try {
        controller.close();
      } catch {
        // The reader cancelled the body, which closed it.
      }
    },
    cancel() {
      stop.abort();
    },
  });
}
