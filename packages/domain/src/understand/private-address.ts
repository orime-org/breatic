// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether an address points somewhere this server should not be sent.
 *
 * The address a media call fetches comes from whoever is typing in the chat
 * box, by way of the model. Without a gate the server's own network position
 * is on offer to them: a status code answers "is something listening here",
 * and any response that passes for media is downloaded and read back out by
 * the model. Cloud metadata services sit on a link-local address and answer
 * plain unauthenticated GETs, and link-local is one of the ranges that never
 * enters the allow set below.
 *
 * Which ranges an address falls in is answered once, by `isReachableAddress`
 * in `@breatic/shared` (`ipaddr.js` letting only `unicast` through), so every
 * place that judges an address judges it the same way.
 *
 * What is ours is the second half: a name is free to point at 127.0.0.1, so
 * names are resolved and every address they answer with has to pass. One
 * public record beside a private one is still a way in.
 */

import { isReachableAddress } from "@breatic/shared";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Whether this server may be sent to fetch the given address.
 *
 * Names are resolved, because a name is free to point anywhere. All of a
 * name's addresses have to pass.
 * @param url - The address to check.
 * @returns True when every address it resolves to is somewhere we will go.
 * @throws {Error} never; anything unparseable answers false.
 */
export async function reachable(url: string): Promise<boolean> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }

  // A bracketed IPv6 literal keeps its brackets in `hostname`. Everything else
  // arrives normalised: `0177.0.0.1`, `2130706433` and `127.1` all reach here
  // as `127.0.0.1`, because the URL parser settles that before we see it.
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

  if (isReachableAddress(bare)) return true;
  if (isIP(bare) !== 0) return false;

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(bare, { all: true });
  } catch {
    // Nothing to judge. A name that will not resolve is one `fetch` cannot
    // reach either, and letting it through means the caller hears the real
    // reason from the request instead of this gate's deliberately mute one.
    return true;
  }
  if (records.length === 0) return true;

  return records.every(({ address }) => isReachableAddress(address));
}
