// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { COLLAB_REAUTH_REASONS } from "@breatic/shared";
import type { Duplex } from "node:stream";
import type { AccountConsumer, AccountConsumerInput, AccountIdentity, AccountStopCause } from "@breatic/core";
import type { FramePeer } from "@collab/infra/frame-assembler.js";

/**
 * How a socket is closed for each cause. 4401 tells the page its session is
 * over and it stops dialling; 1012 is the registered "Service Restart", which
 * the page treats as a lost connection and dials again, and the upgrade then
 * reads the session afresh.
 */
const CLOSE_FOR: Readonly<Record<AccountStopCause, { code: number; reason: string }>> = {
  access_ended: { code: 4401, reason: COLLAB_REAUTH_REASONS.sessionEnded },
  interrupted: { code: 1012, reason: "Service restart" },
};

/** The native transport captured by Hocuspocus before the first document frame. */
export interface AccountSocketPeer extends FramePeer {
  websocket: { send: (...args: unknown[]) => void };
}

/** A physical socket's independently owned account lease. */
export interface AccountSocket {
  guard(peer: AccountSocketPeer): boolean;
  release(): Promise<void>;
}

/** Admission dependencies keep the physical socket independent of document hooks. */
export interface AccountSocketOptions {
  socket: Duplex;
  identity: AccountIdentity;
  register(input: AccountConsumerInput): Promise<AccountConsumer>;
  onError(error: unknown): void;
}

/**
 * Register an account lease before ownership passes to the native WebSocket server.
 * A physical close owns release even if authentication never creates a document connection.
 * @param options - The fixed identity and the physical transport owner.
 * @returns The synchronous inbound/output boundary and its exact release.
 */
export async function admitAccountSocket(options: AccountSocketOptions): Promise<AccountSocket> {
  const { socket } = options;
  let peer: AccountSocketPeer | undefined;
  const lease: { consumer?: AccountConsumer } = {};
  let releasing: Promise<void> | undefined;
  let closed = socket.closed;
  const closedWork = closed ? Promise.resolve() : new Promise<void>((resolve) => {
    socket.once("close", () => { closed = true; resolve(); });
  });

  /** Release the original registry record once, including registration/close races. */
  async function release(): Promise<void> {
    if (!lease.consumer) return;
    releasing ??= lease.consumer.release();
    await releasing;
  }

  /**
   * Close the socket for its cause, then confirm the actual transport has closed.
   * @param cause - Why the account runtime stopped this consumer.
   */
  async function stop(cause: AccountStopCause): Promise<void> {
    if (!closed) {
      if (peer) peer.close(CLOSE_FOR[cause].code, CLOSE_FOR[cause].reason);
      else socket.destroy();
    }
    await closedWork;
    await release();
  }

  lease.consumer = await options.register({
    ...options.identity, kind: "collab", stop, onError: options.onError,
  });
  if (closed || socket.destroyed) await release();
  else void closedWork.then(release).catch(options.onError);

  /**
   * Guard every native input and the underlying synchronous Hocuspocus transport.
   * Frames of an inactive consumer are dropped here; the account runtime, which
   * knows the cause, stops the consumer and so closes the socket.
   * @param candidate - The native peer whose socket Hocuspocus captured.
   * @returns Whether this frame may reach the protocol implementation.
   */
  function guard(candidate: AccountSocketPeer): boolean {
    if (!peer) {
      peer = candidate;
      const transport = candidate.websocket;
      const send = transport.send;
      transport.send = function (...args: unknown[]): void {
        if (closed || !lease.consumer?.isActive()) return;
        Reflect.apply(send, transport, args);
      };
    }
    return !closed && lease.consumer?.isActive() === true;
  }
  return { guard, release };
}
