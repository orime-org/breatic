// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How Chromium reaches the internet (inner#2181 design 4.7.4). On Cloudflare
 * the platform intercepts the container's traffic, and the container class
 * says so with `READER_EGRESS=platform`; Chromium then starts with today's
 * arguments. Where the platform does not handle egress, an edition that runs
 * its own local egress proxy (`editions.ts`) hands its port here, and every
 * request goes through it: Chromium's implicit bypass of loopback and
 * link-local addresses is turned off, and WebRTC sends no UDP around it.
 */

/**
 * Whether reads go through the local egress proxy.
 * @param env - The process environment.
 * @param env.READER_EGRESS - `platform` when the platform handles the container's egress.
 * @returns True unless the platform handles egress.
 */
export function egressThroughProxy(env: { READER_EGRESS?: string }): boolean {
  return env.READER_EGRESS !== "platform";
}

/**
 * Chromium's launch arguments.
 * @param egressProxyPort - The local egress proxy's port; null when the platform handles egress.
 * @returns The arguments.
 */
export function browserLaunchArgs(egressProxyPort: number | null): string[] {
  if (egressProxyPort === null) return ["--no-sandbox"];
  return [
    "--no-sandbox",
    `--proxy-server=127.0.0.1:${egressProxyPort}`,
    "--proxy-bypass-list=<-loopback>",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
}
