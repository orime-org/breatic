// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A service log never carries a secret as itself (inner#2244). Each case
 * logs one of the error shapes that put a secret into a log line before
 * (a database URL in a hint, ioredis command arguments, drizzle query
 * parameters, postgres `detail`, an `Authorization` header) and reads the
 * file back: the secret is gone, the service, variable and outcome remain.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import { buildServiceLogger } from "@core/infra/logger.js";

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const SESSION_TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";
const DB_PASSWORD = "hunter2hunter2";

const roots: string[] = [];

afterEach(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
  roots.length = 0;
  clearRegisteredSecrets();
});

/**
 * Run some logging against a fresh file logger and return what it wrote.
 * @param write - Logs through the logger it is given.
 * @returns The file's content.
 */
function logged(write: (log: ReturnType<typeof buildServiceLogger>) => void): string {
  const root = mkdtempSync(join(tmpdir(), "logger-redaction-"));
  roots.push(root);
  const log = buildServiceLogger("svc", { logsRoot: root, debug: true, console: "none" });
  write(log);
  const dir = join(root, "svc");
  return readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("");
}

/**
 * An error shaped like drizzle-orm 0.45.2 `DrizzleQueryError`.
 * @param params - Query parameters.
 * @param cause - Driver error underneath.
 * @returns The error.
 */
function drizzleQueryError(params: unknown[], cause?: Error): Error {
  const query = 'select "user_id" from "sessions" where "token" = $1';
  return Object.assign(new Error(`Failed query: ${query}\nparams: ${String(params)}`), { query, params, cause });
}

/**
 * Assert a line holds neither secret.
 * @param out - What the logger wrote.
 */
function expectNoSecret(out: string): void {
  expect(out).not.toContain(KEY);
  expect(out).not.toContain(SESSION_TOKEN);
  expect(out).not.toContain(DB_PASSWORD);
}

describe("service logger redaction", () => {
  it("drops a registered key from a message, a field and an error", () => {
    registerSecret(KEY);
    const out = logged((log) => {
      log.info(`calling with ${KEY}`);
      log.warn({ upstream: "openrouter", note: `key ${KEY}` }, "upstream_failed");
      log.error({ err: new Error(`401 for ${KEY}`) }, "upstream_failed");
    });
    expectNoSecret(out);
    expect(out).toContain("openrouter");
    expect(out).toContain("upstream_failed");
  });

  it("drops a key when the error is logged with no message, either way", () => {
    registerSecret(KEY);
    const out = logged((log) => {
      log.error({ err: new Error(`401 for ${KEY}`) });
      log.error(new Error(`403 for ${KEY}`));
    });
    expectNoSecret(out);
    expect(out).toContain("401 for [Redacted]");
    expect(out).toContain("403 for [Redacted]");
  });

  it("drops drizzle parameters from the message pino takes from an error logged with no message", () => {
    const out = logged((log) => {
      log.error({ err: drizzleQueryError([SESSION_TOKEN]) });
      log.error(drizzleQueryError([SESSION_TOKEN]));
    });
    expectNoSecret(out);
    expect(out).toContain("Failed query:");
  });

  it("drops a registered key bound to a child logger, which only the written line passes through", () => {
    registerSecret(KEY);
    const out = logged((log) => {
      log.child({ note: `bound ${KEY}` }).info("bound");
    });
    expectNoSecret(out);
    expect(out).toContain("bound [Redacted]");
  });

  it("drops the password of a database URL in a hint", () => {
    const out = logged((log) => {
      log.error({ hint: `Check postgres://breatic:${DB_PASSWORD}@localhost:5432/breatic` }, "infra_not_ready");
    });
    expectNoSecret(out);
    expect(out).toContain("localhost:5432/breatic");
  });

  it("drops ioredis command arguments", () => {
    const out = logged((log) => {
      const err = Object.assign(new Error("READONLY You can't write against a read only replica."), {
        name: "ReplyError",
        command: { name: "set", args: [`breatic:session:${SESSION_TOKEN}`, "{}"] },
      });
      log.error({ err }, "session_write_failed");
    });
    expectNoSecret(out);
    expect(out).toContain('"set"');
  });

  it("drops drizzle parameters from an error and from one wrapped in another", () => {
    const out = logged((log) => {
      log.error({ err: drizzleQueryError([SESSION_TOKEN]) }, "query_failed");
      const inner = drizzleQueryError([SESSION_TOKEN], new Error("connection terminated"));
      log.error({ err: new Error("settle failed", { cause: inner }) });
    });
    expectNoSecret(out);
    expect(out).toContain("Failed query:");
    expect(out).toContain("connection terminated");
  });

  it("drops a postgres error's detail and keeps its constraint", () => {
    const out = logged((log) => {
      const err = Object.assign(new Error('duplicate key value violates unique constraint "sessions_token_key"'), {
        name: "PostgresError",
        code: "23505",
        detail: `Key (token)=(${SESSION_TOKEN}) already exists.`,
        constraint_name: "sessions_token_key",
      });
      log.error({ err }, "insert_failed");
    });
    expectNoSecret(out);
    expect(out).toContain("sessions_token_key");
    expect(out).toContain("23505");
  });

  it("drops an Authorization header and a secret-named field", () => {
    const out = logged((log) => {
      log.warn({ headers: { Authorization: `Bearer ${SESSION_TOKEN}` }, password: DB_PASSWORD }, "req");
      log.error({ err: new Error(`fetch failed: authorization: Bearer ${SESSION_TOKEN}`) }, "fetch_failed");
    });
    expectNoSecret(out);
  });
});
