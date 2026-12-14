// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one judgement of whether an address is somewhere our services may be
 * sent (inner#2181 design 4.7.4; test spec section 14, AD-01 to AD-08).
 *
 * Design 4.7.4 moves the pure half of `domain/src/understand/private-address.ts`
 * (`allowed`, `ipaddr.js` letting only `unicast` through, a v4-mapped v6
 * address judged as v4) into `@breatic/shared`, so domain's `reachable()`,
 * and any platform's link pull or page-reader egress check all call the
 * same function. The module is `http/reachable-address.ts`,
 * exported from the main entry as `isReachableAddress(address: string)`:
 * true only for a valid address in the `unicast` range, false for every
 * other range and for anything that is not an address.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as sharedEntry from "@shared/index.js";
import { isReachableAddress } from "@shared/http/reachable-address.js";

describe("isReachableAddress", () => {
  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "AD-01: %s is public unicast and is let through",
    (address) => {
      expect(isReachableAddress(address)).toBe(true);
    },
  );

  it.each(["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "fc00::1"])(
    "AD-02: %s is private or unique-local and is refused",
    (address) => {
      expect(isReachableAddress(address)).toBe(false);
    },
  );

  it.each(["127.0.0.1", "127.1.2.3", "::1"])("AD-03: %s is loopback and is refused", (address) => {
    expect(isReachableAddress(address)).toBe(false);
  });

  it.each(["169.254.169.254", "169.254.0.1", "fe80::1"])("AD-04: %s is link-local and is refused", (address) => {
    expect(isReachableAddress(address)).toBe(false);
  });

  it.each(["100.100.100.200", "100.64.0.1", "100.127.255.255"])(
    "AD-05: %s is carrier-grade NAT (where some clouds keep a metadata service) and is refused",
    (address) => {
      expect(isReachableAddress(address)).toBe(false);
    },
  );

  it("AD-05: 100.128.0.1, just past the carrier-grade NAT range, is let through", () => {
    expect(isReachableAddress("100.128.0.1")).toBe(true);
  });

  it.each(["::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:100.100.100.200"])(
    "AD-06: %s is judged as the v4 address it maps and is refused",
    (address) => {
      expect(isReachableAddress(address)).toBe(false);
    },
  );

  it.each(["0.0.0.0", "255.255.255.255", "224.0.0.1", "2001:db8::1", "198.18.0.1"])(
    "AD-07: %s is not unicast and is refused",
    (address) => {
      expect(isReachableAddress(address)).toBe(false);
    },
  );

  it.each(["not an address", "", "a.example", "999.1.1.1"])("AD-07: %j is not an address and is refused", (address) => {
    expect(isReachableAddress(address)).toBe(false);
  });
});

describe("where the judgement lives", () => {
  const packageRoot = join(__dirname, "../../..");

  it("AD-08: shared's main entry exports isReachableAddress", () => {
    expect((sharedEntry as Record<string, unknown>)["isReachableAddress"]).toBe(isReachableAddress);
  });

  it("AD-08: shared depends on ipaddr.js", () => {
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(manifest.dependencies?.["ipaddr.js"]).toBeDefined();
  });

  it("AD-08: the module imports nothing from node:* (shared stays browser-safe)", () => {
    const source = readFileSync(join(packageRoot, "src/http/reachable-address.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']node:/);
    expect(source).not.toMatch(/require\(\s*["']node:/);
  });
});
