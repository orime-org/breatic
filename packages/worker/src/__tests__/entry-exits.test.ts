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

describe("worker entry exits", () => {
  it("starts error monitoring right after config bootstrap", () => {
    const bootstrap = code.indexOf('import "@worker/bootstrap-config.js"');
    const init = code.indexOf("initSentry();");
    const firstLog = code.indexOf('initLogger("worker")');
    expect(bootstrap).toBeGreaterThanOrEqual(0);
    expect(init).toBeGreaterThan(bootstrap);
    expect(init).toBeLessThan(firstLog);
  });

  it("logs a SENTRY_DSN that is not a DSN once the logger is up", () => {
    const firstLog = code.indexOf('initLogger("worker")');
    const complaint = code.indexOf('"sentry_dsn_invalid"');
    expect(complaint).toBeGreaterThan(firstLog);
    expect(code).toMatch(/const monitoring = initSentry\(\);/);
    expect(code).toMatch(/if \(monitoring === "invalid_dsn"\) logger\.error\(\{\}, "sentry_dsn_invalid"\);/);
  });

  it("builds the provider after the agent config it reads and before the model catalog, whose entries ask it", () => {
    const agent = code.indexOf("getAgentConfig();");
    const built = code.indexOf("initProvider();");
    const catalog = code.indexOf("modelCatalog.getModelCatalog();");
    expect(agent).toBeGreaterThanOrEqual(0);
    expect(built).toBeGreaterThan(agent);
    expect(catalog).toBeGreaterThan(built);
  });

  it("never ends the process without sending pending error events", () => {
    expect(code).not.toMatch(/process\.exit\(/);
  });

  it("waits for every exit, or marks the callback exits that have nothing after them", () => {
    const calls = [...code.matchAll(/(\S+)\s+exitProcess\(/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const prefix of calls) expect(["await", "void"]).toContain(prefix);
  });
});

describe("worker task failure log", () => {
  it("logs the error itself, so the event keeps its stack", () => {
    const at = code.indexOf('"job_failed"');
    const block = code.slice(code.lastIndexOf("logger.error(", at), at);
    expect(block).toMatch(/\berr,/);
    expect(block).not.toMatch(/err\.message/);
  });
});

describe("worker Timeline configuration check (#1502)", () => {
  it("reads the Timeline configuration before it schedules the execution sweep, and logs and exits when it cannot", () => {
    const check = code.indexOf("getTimelineConfig();");
    const failed = code.indexOf('"timeline_config_invalid"');
    const sweep = code.indexOf("getTimelineConfig().web_animation.sweep_interval_ms");
    expect(check).toBeGreaterThanOrEqual(0);
    expect(failed).toBeGreaterThan(check);
    expect(sweep).toBeGreaterThan(failed);
    expect(code.slice(check, failed)).toMatch(/catch \(err\)[\s\S]*logger\.(error|fatal)\(\{ err\b[^}]*\}, $/);
    expect(code.slice(failed, failed + 80)).toMatch(/await exitProcess\(1\)/);
  });
});

describe("worker startup log", () => {
  it("names the lot-mirror queue as started only where the deployment sells, while config is checked against every queue", () => {
    expect(code).toMatch(/assertKnownQueues\(WORKER_QUEUES\);/);
    expect(code).toMatch(/const runningQueues = env\.SELLING \? WORKER_QUEUES : WORKER_QUEUES\.filter\(\(q\) => q !== COMMERCE_LOT_MIRROR_QUEUE\);/);
    const at = code.indexOf('"BullMQ workers started"');
    const block = code.slice(code.lastIndexOf("logger.info(", at), at);
    expect(block).toMatch(/queues: runningQueues/);
  });
});

// inner#2287: the drain a deploy asks for and the shutdown on a termination signal.
describe("worker drain and shutdown wiring", () => {
  it("drains the instance on SIGTSTP and reports the drain in the health info", () => {
    expect(code).toMatch(/const drain = createDrainController\(/);
    expect(code).toMatch(/process\.on\("SIGTSTP", \(\) => drain\.drain\(\)\);/);
    expect(code).toMatch(/info: \(\) => \(\{[^}]*\bdrain: drain\.info\(\)/);
  });

  it("wires SIGTERM and SIGINT to the shutdown createShutdown builds, defining no shutdown body of its own", () => {
    const built = /const (\w+) = createShutdown\(/.exec(code);
    expect(built).not.toBeNull();
    const name = built![1]!;
    for (const signal of ["SIGTERM", "SIGINT"]) {
      expect(code).toMatch(new RegExp(`process\\.on\\("${signal}", (?:${name}|\\(\\) => (?:void )?${name}\\("${signal}"\\))\\);`));
    }
    expect(code).not.toMatch(/runGracefulShutdown\(/);
    expect(code).not.toMatch(/"worker_shutdown_starting"/);
    expect(code).not.toMatch(/"worker_jobs_requeue_at_shutdown"/);
  });

  it("waits for the worker of every queue before the process ends", () => {
    const workers = [...code.matchAll(/(\w+) = createWorker\b/g)].map((m) => m[1]!);
    const at = code.indexOf("drains: [");
    const drains = code.slice(at, code.indexOf("],", at));
    expect(workers.length).toBeGreaterThan(10);
    expect(workers.filter((name) => !new RegExp(`\\b${name}\\??\\.close\\(\\)`).test(drains))).toEqual([]);
  });

  it("bounds putting the running jobs back at the deadline by the configured shutdown_requeue_timeout_ms", () => {
    const at = code.indexOf("createShutdown(");
    expect(at).toBeGreaterThanOrEqual(0);
    const call = code.slice(at, code.indexOf("});", at));
    expect(call).toMatch(/requeueTimeoutMs: getWorkerConfig\(\)\.shutdown_requeue_timeout_ms/);
    expect(call).toMatch(/requeueActiveJobs/);
    expect(call).toMatch(/exitProcessAfter/);
  });

  it("keeps the 4 s shutdown deadline and passes it to createShutdown", () => {
    expect(code).toMatch(/const SHUTDOWN_DEADLINE_MS = 4000;/);
    const at = code.indexOf("createShutdown(");
    expect(at).toBeGreaterThanOrEqual(0);
    const call = code.slice(at, code.indexOf("});", at));
    expect(call).toMatch(/deadlineMs: SHUTDOWN_DEADLINE_MS\b/);
  });
});
