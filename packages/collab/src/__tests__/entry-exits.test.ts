// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const entry = readFileSync(resolve(import.meta.dirname, "../index.ts"), "utf-8");
const code = entry
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
  .join("\n");

describe("collab entry exits", () => {
  it("starts error monitoring right after config bootstrap", () => {
    const bootstrap = code.indexOf('import "@collab/bootstrap-config.js"');
    const init = code.indexOf("initSentry();");
    const firstLog = code.indexOf('initLogger("collab")');
    expect(bootstrap).toBeGreaterThanOrEqual(0);
    expect(init).toBeGreaterThan(bootstrap);
    expect(init).toBeLessThan(firstLog);
  });

  it("logs a SENTRY_DSN that is not a DSN once the logger is up", () => {
    const firstLog = code.indexOf('initLogger("collab")');
    const complaint = code.indexOf('"sentry_dsn_invalid"');
    expect(complaint).toBeGreaterThan(firstLog);
    expect(code).toMatch(/const monitoring = initSentry\(\);/);
    expect(code).toMatch(/if \(monitoring === "invalid_dsn"\) logger\.error\(\{\}, "sentry_dsn_invalid"\);/);
  });

  it("never ends the process without sending pending error events", () => {
    expect(code).not.toMatch(/process\.exit\(/);
  });

  it("waits for every exit, or chains it after the log flush in a callback", () => {
    const calls = [...code.matchAll(/(\S+)\s+exitProcess\(/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const prefix of calls) expect(["await", "void", "=>"]).toContain(prefix);
  });

  it("hears ended sessions before the port opens, and exits when it cannot", () => {
    // inner#1548: startup exits before any client connects when the first
    // SUBSCRIBE fails.
    const start = code.indexOf("await startSessionRevocation(");
    const failed = code.indexOf('"session_revocation_listen_failed"');
    const listen = code.indexOf("await server.listen();");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(failed).toBeGreaterThan(start);
    expect(listen).toBeGreaterThan(failed);
    expect(code.slice(failed, listen)).toMatch(/exitProcess\(1\)/);
    expect(code).toMatch(/\(\) => sessionRevocation\.stop\(\)/);
  });

  it("flushes its own log before every failure exit", () => {
    const exits = [...code.matchAll(/exitProcess\(1\)/g)].map((m) => m.index);
    for (const at of exits) {
      const before = code.slice(Math.max(0, at - 120), at);
      expect(before).toMatch(/flushLogger\(\)/);
    }
  });
});

describe("collab Timeline configuration check (#1502 design §2)", () => {
  it("reads the Timeline configuration before the port opens, and logs and exits when it cannot", () => {
    const check = code.indexOf("getTimelineConfig();");
    const failed = code.indexOf('"timeline_config_invalid"');
    const listen = code.indexOf("await server.listen();");
    expect(check).toBeGreaterThanOrEqual(0);
    expect(failed).toBeGreaterThan(check);
    expect(listen).toBeGreaterThan(failed);
    expect(code.slice(check, failed)).toMatch(/catch \(err\)[\s\S]*logger\.(error|fatal)\(\{ err\b[^}]*\}, $/);
    expect(code.slice(failed, failed + 120)).toMatch(/exitProcess\(1\)/);
  });
});

describe("collab locale catalogs (inner#2196 design 4.4)", () => {
  it("loads every locale's catalog, the template style words with it, before the port opens", () => {
    // The load-time style upgrade compares prompts with every language's style words.
    const load = code.indexOf("loadLocales();");
    const listen = code.indexOf("await server.listen();");
    expect(code).toMatch(/import \{[^}]*\bloadLocales\b[^}]*\} from "@breatic\/core";/);
    expect(load).toBeGreaterThan(code.indexOf('import "@collab/bootstrap-config.js"'));
    expect(load).toBeGreaterThanOrEqual(0);
    expect(listen).toBeGreaterThan(load);
  });
});
