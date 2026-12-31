// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Redis channels any number of readers in this process may listen on
 * (inner#2487): the chat subscriber's connection keeps one callback a
 * channel, and several pages read one local run at once.
 */

import { chatSubscriber } from "@server/agent/run-stream.js";

/** One channel this process listens on. */
interface Held {
  readers: Set<(message: string) => void>;
  /** Settles once Redis has the subscription. */
  ready: Promise<void>;
}

const channels = new Map<string, Held>();

/**
 * Listen on a channel; what is published once this resolves is heard.
 * @param channel - The channel.
 * @param reader - What hears it.
 * @returns Stops listening.
 * @throws {Error} When Redis refuses the subscription.
 */
export async function listenOn(channel: string, reader: (message: string) => void): Promise<() => void> {
  let held = channels.get(channel);
  if (held === undefined) {
    const readers = new Set<(message: string) => void>();
    const ready = chatSubscriber().listen(channel, (message) => {
      for (const one of readers) one(message);
    });
    held = { readers, ready };
    channels.set(channel, held);
  }
  const mine = held;
  mine.readers.add(reader);
  /** Leave the channel, and give the subscription up with the last reader. */
  const leave = (): void => {
    if (!mine.readers.delete(reader) || mine.readers.size > 0 || channels.get(channel) !== mine) return;
    channels.delete(channel);
    void chatSubscriber().unsubscribe(channel);
  };
  try {
    await mine.ready;
  } catch (err) {
    leave();
    throw err;
  }
  return leave;
}
