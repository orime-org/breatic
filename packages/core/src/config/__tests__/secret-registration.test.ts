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
import { clearRegisteredSecrets, redactText } from "@breatic/shared";
import { isSecretEnvName, registerConfiguredSecrets } from "@core/config/secret-registration.js";
import { installedClouds } from "@core/cloud/editions.js";
import { coreConfigSchema } from "@core/config/schema.js";
import { initCore } from "@core/config/runtime.js";
import { MONOREPO_ROOT } from "@core/config/env.js";

afterEach(() => {
  clearRegisteredSecrets();
});

describe("registerConfiguredSecrets", () => {
  it("registers values of credential-named variables", () => {
    registerConfiguredSecrets({
      OPENROUTER_API_KEY: "sk-or-v1-0123456789abcdef",
      ANTHROPIC_API_KEY: "an-0123456789abcdef",
      INTERNAL_API_TOKEN: "tok-0123456789abcdef",
      SESSION_SECRET: "sec-0123456789abcdef",
      SMTP_PASSWORD: "pw-0123456789abcdef",
      SENTRY_DSN: "https://abcdef0123456789@o1.ingest.sentry.io/2",
    });
    const text = [
      "sk-or-v1-0123456789abcdef",
      "an-0123456789abcdef",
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

describe("secrets held as JSON", () => {
  it("registers every key of a key ring, and only the secret fields of other JSON", () => {
    const ring = JSON.stringify({ k1: "a1b2c3d4e5f6a7b8c9d0", k2: "0f9e8d7c6b5a49382716" });
    const account = JSON.stringify({
      type: "service_account",
      project_id: "breatic-ads-project",
      private_key_id: "0123456789abcdef0123",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIEabcdefgh\n-----END PRIVATE KEY-----\n",
      client_email: "ads@breatic-ads-project.iam.gserviceaccount.com",
      token_uri: "https://oauth2.googleapis.com/token",
      universe_domain: "googleapis.com",
    });
    registerConfiguredSecrets({ PROVIDER_KEY_SECRETS: ring, GOOGLE_DATA_MANAGER_CREDENTIALS: account });
    expect(redactText("k1 is a1b2c3d4e5f6a7b8c9d0, k2 is 0f9e8d7c6b5a49382716")).toBe("k1 is [Redacted], k2 is [Redacted]");
    expect(redactText("-----BEGIN PRIVATE KEY-----\nMIIEabcdefgh\n-----END PRIVATE KEY-----\n")).toBe("[Redacted]");
    // The rest of a service account names hosts and kinds that ordinary logs carry too.
    const ordinary = "POST https://generativelanguage.googleapis.com/v1beta failed; token at https://oauth2.googleapis.com/token; type service_account";
    expect(redactText(ordinary)).toBe(ordinary);
  });
});

/**
 * Every deployment setting that is not a credential, with what it holds. A new
 * setting fails the guard below until it is named as a credential or added
 * here, so no secret is left unregistered by its name.
 */
const NOT_SECRET: Record<string, string> = {
  ALERT_EMAIL_TO: "an operations mailbox for alerts",
  ALLOWED_ORIGINS: "browser origins",
  BYOK_ENABLED: "a switch",
  ORIME_SEARCH_ENABLED: "a switch",
  CHARGING_ENABLED: "a switch",
  CLOUD_PROVIDER: "a provider name",
  COLLAB_HEALTH_PORT: "a port",
  COLLAB_PORT: "a port",
  COOKIE_DOMAIN: "a domain",
  CREDIT_MULTIPLIER: "a number",
  DB_POOL_SIZE: "a number",
  DEBUG: "a switch",
  DESKTOP_APP_NAME: "a name",
  DESKTOP_APP_SCHEME: "a URL scheme",
  DESKTOP_DOWNLOAD_URL: "an address",
  EMAIL_BACKEND: "a backend name",
  ENV: "the deployment name",
  GOOGLE_ADS_CONVERSION_ACTIONS: "conversion action ids",
  GOOGLE_ADS_CUSTOMER_ID: "an account id",
  GOOGLE_CLIENT_ID: "a public OAuth client id",
  INTERNAL_API_ENABLED: "a switch",
  INTERNAL_API_HOST: "a host",
  INTERNAL_API_PORT: "a port",
  PAYMENT_ENABLED: "a switch",
  PORT: "a port",
  PROVIDER_KEY_SECRET_ID: "which key of the ring is current, an id",
  R2_BUCKET: "a bucket name",
  R2_S3_ENDPOINT: "an address",
  REDIS_KEY_PREFIX: "a key prefix",
  SERVER_HEALTH_PORT: "a port",
  SMTP_FROM: "a sender address",
  SMTP_HOST: "a host",
  SMTP_PORT: "a port",
  SMTP_USER: "a login name",
  STORAGE_PROVIDER: "a provider name",
  UPLOAD_MAX_3D_MB: "a number",
  UPLOAD_MAX_AUDIO_MB: "a number",
  UPLOAD_MAX_DOCUMENT_MB: "a number",
  UPLOAD_MAX_IMAGE_MB: "a number",
  UPLOAD_MAX_VIDEO_MB: "a number",
  WORKER_HEALTH_PORT: "a port",
  YJS_DB_POOL_SIZE: "a number",
};

describe("every deployment setting", () => {
  it("is a credential by its name, an address whose password is registered, or listed as not secret", () => {
    // An installed cloud's own settings are classified beside that cloud.
    const cloudSettings = new Set(Object.values(installedClouds).flatMap((cloud) => Object.keys(cloud.envShape)));
    const unclassified = Object.keys(coreConfigSchema.in.shape).filter(
      (name) => !cloudSettings.has(name) && !isSecretEnvName(name) && !name.endsWith("_URL") && NOT_SECRET[name] === undefined,
    );
    expect(unclassified).toEqual([]);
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
    for (const name of [
      "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "INTERNAL_API_TOKEN", "SESSION_SECRET", "SMTP_PASSWORD", "SMTP_PASS", "SENTRY_DSN",
      "PROVIDER_KEY_SECRETS", "INTERNAL_API_SECRET_PREVIOUS", "COMMERCE_API_SECRET_PREVIOUS", "GOOGLE_DATA_MANAGER_CREDENTIALS",
    ]) {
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
