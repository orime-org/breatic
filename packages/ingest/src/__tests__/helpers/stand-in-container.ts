// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A container namespace that answers without a container.
 *
 * The binding the suites declare has no image behind it, so a real run never
 * starts and the request this side sends is never seen. Both lanes that reach
 * `finishUpload` have to get that request right, so both stand the container
 * in the same way.
 */

import { buildProbeAnswer, type ProbeRequest } from "@ingest/probe-answer.js";
import { peaksSampleCount } from "@ingest/peaks-step.js";
import {
  hasPreviewableFrame,
  pickMediaMetadata,
  type ProbeReport,
} from "@ingest/media-metadata.js";
import type { Env } from "@ingest/index.js";

/** What a stand-in container was asked, and the namespace to pass in. */
export interface StandInRun {
  media: Env["MEDIA"];
  /** The key its outbound handler was authorised for. */
  authorisedFor: string | null;
  /** The body it received, once it has received one. */
  asked: ProbeRequest | null;
}

/**
 * Stand a container in for one run.
 * @param report - What it answers with.
 * @param cover - The frame there is to cut, or null when there is none. Handed
 *   back only where a real run would hand it back, so a suite cannot pin
 *   behaviour on an answer the container never gives.
 * @param preview - The preview there is to write, or null when there is none.
 *   Handed back under the same gate a real run applies: asked for, and cut
 *   from the cover when a cover was asked for, otherwise from a still frame.
 * @param peaks - The peaks there are to read, or null when there are none.
 *   Handed back under the gate a real run applies (`peaksSampleCount`).
 * @param coverMissed - Whether the system ended the cover cut.
 * @returns The namespace and what it was asked.
 */
export function containerAnswering(
  report: ProbeReport,
  cover: Uint8Array | null,
  preview: Uint8Array | null = null,
  peaks: Uint8Array | null = null,
  coverMissed = false,
): StandInRun {
  const run: StandInRun = {
    media: null as unknown as Env["MEDIA"],
    authorisedFor: null,
    asked: null,
  };
  run.media = {
    idFromName: (name: string) => name,
    get: () => ({
      setOutboundByHost: (
        _host: string,
        _handler: string,
        params: { key: string },
      ): Promise<void> => {
        run.authorisedFor = params.key;
        return Promise.resolve();
      },
      fetch: async (request: Request): Promise<Response> => {
        const asked = await request.json<ProbeRequest>();
        run.asked = asked;
        // The gate a real run puts in front of its cover call: it lifts a frame
        // only when one was asked for and the report holds one that is not
        // attached album art. Answering past that would let a suite pin
        // behaviour on bytes no container ever hands back.
        const lifts =
          asked.wantCover && pickMediaMetadata(report).width !== null;
        const cut = lifts ? cover : null;
        const previews =
          asked.wantPreview &&
          (asked.wantCover ? cut !== null : hasPreviewableFrame(report));
        const reads = peaksSampleCount({ wantPeaks: asked.wantPeaks === true, report }) !== null;
        return buildProbeAnswer(report, { cover: cut, preview: previews ? preview : null, peaks: reads ? peaks : null, coverMissed: lifts && coverMissed });
      },
    }),
  } as unknown as Env["MEDIA"];
  return run;
}

/** A namespace whose first requests go wrong, and how often it was asked. */
export interface FailingFirst {
  media: Env["MEDIA"];
  /** How many requests reached it. */
  asks: number;
}

/**
 * Stand a container in whose first requests are answered by the platform, as
 * `@cloudflare/containers` answers when it has no container to reach.
 * @param times - How many requests fail; Infinity for every one.
 * @param then - Who answers after that.
 * @param answer - The failed answer.
 * @returns The namespace and its count.
 */
export function containerFailingFirst(
  times: number,
  then: StandInRun,
  answer: () => Response = () => new Response("Failed to start container: boom", { status: 500 }),
): FailingFirst {
  const failing: FailingFirst = { media: null as unknown as Env["MEDIA"], asks: 0 };
  const inner = then.media as unknown as {
    get(name: string): { setOutboundByHost(...args: unknown[]): Promise<void>; fetch(request: Request): Promise<Response> };
  };
  failing.media = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      const stub = inner.get(name);
      return {
        setOutboundByHost: stub.setOutboundByHost,
        fetch: (request: Request): Promise<Response> => {
          failing.asks += 1;
          return failing.asks <= times ? Promise.resolve(answer()) : stub.fetch(request);
        },
      };
    },
  } as unknown as Env["MEDIA"];
  return failing;
}
