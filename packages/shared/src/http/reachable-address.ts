// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether one IP address is somewhere our services may be sent.
 *
 * Which ranges an address falls in is `ipaddr.js`'s answer, not ours. It
 * classifies both families, sees through the v4-mapped v6 form, and knows the
 * ranges a hand-written table forgets: carrier-grade NAT, reserved,
 * benchmark. Only `unicast`, the ordinary public internet, is let through, so
 * a range nobody thought of defaults to "no". Resolving names is the caller's half: a name is free to
 * point at 127.0.0.1, so every address it resolves to has to pass here.
 */

import ipaddr from "ipaddr.js";

/**
 * Whether one parsed address is in a range we reach; a v4 address written in
 * the v6-mapped form is judged as the v4 address it is.
 * @param address - The address as `ipaddr.js` parsed it.
 * @returns True when its range is `unicast`.
 */
function allowed(address: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  if (address.kind() === "ipv6") {
    const v6 = address as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) return allowed(v6.toIPv4Address());
  }
  return address.range() === "unicast";
}

/**
 * Whether an IP address (no brackets, no port) is a public unicast address.
 * @param address - The address text, as a resolver or URL host gives it.
 * @returns True only for a valid public unicast address; false for any other
 *   range and for anything that is not an address.
 */
export function isReachableAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  return allowed(ipaddr.parse(address));
}
