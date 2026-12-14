// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How the page reader starts Chromium on each platform, and how a failed
 * tunnel reads (inner#2181 design 4.7.4; test spec AD-19, AD-20).
 *
 * `browser-launch.ts` holds the arguments `server.ts` hands `chromium.launch`:
 * `browserLaunchArgs(egressProxyPort)` with the local egress proxy's port
 * whenever `egressThroughProxy(process.env)` holds, that is unless the
 * container class sets `READER_EGRESS=platform` (Cloudflare only), and null on
 * Cloudflare, whose arguments stay exactly what they are today.
 */

import { describe, expect, it } from "vitest";

import { browserLaunchArgs, egressThroughProxy } from "../browser-launch.js";
import { readAll } from "../read-all.js";

describe("Chromium's launch arguments", () => {
  it("AD-20: with the egress proxy on, Chromium goes through 127.0.0.1:<port> and sends no UDP around it", () => {
    const args = browserLaunchArgs(18080);
    expect(args).toContain("--proxy-server=127.0.0.1:18080");
    expect(args).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    expect(args).toContain("--no-sandbox");
  });

  it("AD-20: with the egress proxy on, loopback and link-local addresses go through the proxy too", () => {
    expect(browserLaunchArgs(18080)).toContain("--proxy-bypass-list=<-loopback>");
  });

  it("AD-20: with the egress proxy off (Cloudflare), the arguments are today's, with no proxy", () => {
    expect(browserLaunchArgs(null)).toEqual(["--no-sandbox"]);
  });
});

describe("whether reads go through the egress proxy", () => {
  it("they do unless the platform says it handles the container's egress", () => {
    expect(egressThroughProxy({})).toBe(true);
    expect(egressThroughProxy({ READER_EGRESS: "" })).toBe(true);
    expect(egressThroughProxy({ READER_EGRESS: "anything" })).toBe(true);
    expect(egressThroughProxy({ READER_EGRESS: "platform" })).toBe(false);
  });
});

describe("a failed tunnel", () => {
  it("AD-19: a page whose navigation fails on the proxy's 502 tunnel answer reads as unreachable (regression: passes today)", async () => {
    const pages = await readAll(["https://a.example/"], {
      concurrency: 1,
      deadlineAt: Date.now() + 60_000,
      readOne: async () => {
        throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://a.example/");
      },
    });
    expect(pages).toEqual([{ url: "https://a.example/", status: "unreachable" }]);
  });
});
