// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The deployment's secrets are known to the redactor from startup on
 * (inner#2244): every value whose variable name says it is a credential, and
 * the password inside each connection string.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { clearRegisteredSecrets, isSecretEnvName, redactText } from "@breatic/shared";
import { registerConfiguredSecrets } from "@core/config/secret-registration.js";
import { initCore } from "@core/config/runtime.js";
import { MONOREPO_ROOT } from "@core/config/env.js";

afterEach(() => {
  clearRegisteredSecrets();
});

describe("registerConfiguredSecrets", () => {
  it("registers values of credential-named variables", () => {
    registerConfiguredSecrets({
      OPENROUTER_API_KEY: "sk-or-v1-0123456789abcdef",
      FAL_KEY: "fal-0123456789abcdef",
      INTERNAL_API_TOKEN: "tok-0123456789abcdef",
      SESSION_SECRET: "sec-0123456789abcdef",
      SMTP_PASSWORD: "pw-0123456789abcdef",
      SENTRY_DSN: "https://abcdef0123456789@o1.ingest.sentry.io/2",
    });
    const text = [
      "sk-or-v1-0123456789abcdef",
      "fal-0123456789abcdef",
      "tok-0123456789abcdef",
      "sec-0123456789abcdef",
      "pw-0123456789abcdef",
      "https://abcdef0123456789@o1.ingest.sentry.io/2",
    ].join(" ");
    expect(redactText(text)).toBe(Array(6).fill("[Redacted]").join(" "));
  });

  it("registers the password inside each connection string and keeps the rest readable", () => {
    // Built from parts so the fixture is no connection string in the source.
    const [pg, yjs, redis] = ["pgpassword123", "yjspassword123", "redispassword123"];
    registerConfiguredSecrets({
      DATABASE_URL: `postgres://breatic:${pg}@db:5432/breatic`,
      YJS_DATABASE_URL: `postgres://yjs:${yjs}@db:5432/yjs`,
      REDIS_URL: `redis://:${redis}@redis:6379/0`,
    });
    const out = redactText("pgpassword123 yjspassword123 redispassword123 db:5432/breatic");
    expect(out).toBe("[Redacted] [Redacted] [Redacted] db:5432/breatic");
  });

  it("leaves ordinary settings alone", () => {
    registerConfiguredSecrets({ PORT: "3000", ENV: "production", CORS_ORIGINS: "https://app.example.test" });
    expect(redactText("3000 production https://app.example.test")).toBe("3000 production https://app.example.test");
  });
});

describe("initCore", () => {
  it("registers the configured secrets as it starts", () => {
    initCore({ ...process.env, WAVESPEED_API_KEY: "ws-0123456789abcdef" });
    expect(redactText("ws-0123456789abcdef")).toBe("[Redacted]");
    initCore(process.env);
  });
});

describe("isSecretEnvName", () => {
  it("matches credential names and not ordinary ones", () => {
    for (const name of ["OPENROUTER_API_KEY", "FAL_KEY", "INTERNAL_API_TOKEN", "SESSION_SECRET", "SMTP_PASSWORD", "SMTP_PASS", "SENTRY_DSN"]) {
      expect(isSecretEnvName(name), name).toBe(true);
    }
    for (const name of ["PORT", "ENV", "REDIS_KEY_PREFIX", "DEBUG", "STORAGE_PROVIDER"]) {
      expect(isSecretEnvName(name), name).toBe(false);
    }
  });
});

describe("upstream keys", () => {
  it("names every upstream key variable so that it is registered", () => {
    const file = resolve(MONOREPO_ROOT, "config/provider/upstreams.yaml");
    const { upstreams } = parse(readFileSync(file, "utf8")) as { upstreams: Record<string, { key_env: string }> };
    const missed = Object.values(upstreams).map((u) => u.key_env).filter((name) => !isSecretEnvName(name));
    expect(missed).toEqual([]);
  });
});
