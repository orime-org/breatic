// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { COLLAB_REAUTH_REASONS } from "@breatic/shared";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import type { AccountConsumer, AccountConsumerInput, AccountIdentity } from "@breatic/core";
import type { FramePeer } from "@collab/infra/frame-assembler.js";

/** The native transport captured by Hocuspocus before the first document frame. */
export interface AccountSocketPeer extends FramePeer {
  websocket: Pick<WebSocket, "send">;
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

  /** Refuse private data immediately, then confirm the actual transport has closed. */
  async function stop(): Promise<void> {
    if (!closed) {
      if (peer) peer.close(4401, COLLAB_REAUTH_REASONS.sessionEnded);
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
   * @param candidate - The native peer whose socket Hocuspocus captured.
   * @returns Whether this frame may reach the protocol implementation.
   */
  function guard(candidate: AccountSocketPeer): boolean {
    if (!peer) {
      peer = candidate;
      const transport = candidate.websocket;
      const send = transport.send;
      transport.send = function (...args: unknown[]): void {
        if (!lease.consumer?.isActive() || closed) {
          void stop().catch(options.onError);
          return;
        }
        Reflect.apply(send, transport, args);
      };
    }
    if (closed || !lease.consumer?.isActive()) {
      void stop().catch(options.onError);
      return false;
    }
    return true;
  }
  return { guard, release };
}
