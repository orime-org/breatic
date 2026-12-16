// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Space connection stand-in for the annotation requests (inner#2291 design 4.2 and 4.6): it records every
 * stateless message the page sends, the way `sendSpaceRpc` hands one to `HocuspocusProvider.sendStateless`, and lets
 * a case answer one the way collab does, on the same `stateless` event.
 *
 * Every Space document's provider is kept in the collab-socket registry under the document's name, and the tab hands
 * the same object down through `SpaceConnectionContext`; a case puts this one in both places, so whichever of the two
 * the page reads, the request goes over the Space's own connection.
 */

import { vi } from 'vitest';

/** One stateless request as the page sent it. */
export interface SentRequest {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/** The answer collab sends back on the same connection. */
export type RpcAnswer =
  | { ok: true; result?: Record<string, unknown> }
  | { ok: false; error: { code: string; message: string; reason?: string } };

/** What a stateless listener receives. */
type StatelessListener = (data: { payload: string }) => void;

/** A provider stand-in that records requests and answers them on demand. */
export class FakeRpcProvider {
  /** Every message sent, parsed, in order. */
  readonly sent: Array<Record<string, unknown>> = [];
  /** The awareness a canvas reads off its provider; none here. */
  readonly awareness = null;
  private readonly listeners = new Set<StatelessListener>();

  /**
   * Records one stateless message.
   * @param payload - The JSON the page sent.
   */
  sendStateless(payload: string): void {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  /**
   * Adds a listener.
   * @param event - The event name; only `stateless` is kept.
   * @param listener - The listener.
   */
  on(event: string, listener: StatelessListener): void {
    if (event === 'stateless') this.listeners.add(listener);
  }

  /**
   * Removes a listener.
   * @param event - The event name.
   * @param listener - The listener.
   */
  off(event: string, listener: StatelessListener): void {
    if (event === 'stateless') this.listeners.delete(listener);
  }

  /**
   * The annotation requests sent so far: every message whose type starts with `annotation:`.
   * @returns Them, in order.
   */
  annotationRequests(): SentRequest[] {
    return this.sent
      .filter((message) => typeof message.type === 'string' && message.type.startsWith('annotation:'))
      .map((message) => message as unknown as SentRequest);
  }

  /**
   * The only annotation request sent so far.
   * @returns It.
   * @throws {Error} When none or more than one was sent.
   */
  onlyRequest(): SentRequest {
    const requests = this.annotationRequests();
    if (requests.length !== 1) throw new Error(`expected one annotation request, saw ${String(requests.length)}: ${JSON.stringify(requests)}`);
    return requests[0]!;
  }

  /**
   * Waits for the only annotation request, for a page that sends it after a step of its own.
   * @returns It.
   */
  async waitForOnlyRequest(): Promise<SentRequest> {
    return vi.waitFor(() => this.onlyRequest());
  }

  /**
   * Answers a request the way collab does: the same id, on the stateless event.
   * @param request - The request answered.
   * @param answer - What collab says.
   */
  answer(request: SentRequest, answer: RpcAnswer): void {
    const payload = JSON.stringify({ id: request.id, ...answer });
    for (const listener of [...this.listeners]) listener({ payload });
  }
}
