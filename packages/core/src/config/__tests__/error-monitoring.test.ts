// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import {
  errorMonitoringEnvironment,
  errorMonitoringOptions,
  readBuildRelease,
} from "@core/config/error-monitoring.js";

const SHA = "4ca3e774ad2bb6b8f9406579ddc4bb611e5037a0";

/**
 * Write a build-info file into a fresh directory.
 * @param body - File contents.
 * @returns Path to the written file.
 */
function buildInfo(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "build-info-"));
  const path = join(dir, "build-info.json");
  writeFileSync(path, body);
  return path;
}

describe("errorMonitoringEnvironment", () => {
  it("names each deployment the way the web and ingest projects do", () => {
    expect(errorMonitoringEnvironment("prod")).toBe("production");
    expect(errorMonitoringEnvironment("staging")).toBe("staging");
    expect(errorMonitoringEnvironment("dev")).toBe("development");
  });
});

describe("readBuildRelease", () => {
  it("returns the commit the image was built from", () => {
    const path = buildInfo(JSON.stringify({ releaseVersion: "0.2.0", revision: SHA }));
    expect(readBuildRelease(path)).toBe(SHA);
  });

  it("returns nothing for an image built outside the release pipeline", () => {
    const path = buildInfo(JSON.stringify({ releaseVersion: "0.0.0-dev", revision: "unknown" }));
    expect(readBuildRelease(path)).toBeUndefined();
  });

  it("returns nothing when the revision is not a full commit hash", () => {
    expect(readBuildRelease(buildInfo(JSON.stringify({ revision: SHA.slice(0, 7) })))).toBeUndefined();
    expect(readBuildRelease(buildInfo(JSON.stringify({ revision: SHA.toUpperCase() })))).toBeUndefined();
    expect(readBuildRelease(buildInfo(JSON.stringify({ revision: 42 })))).toBeUndefined();
    expect(readBuildRelease(buildInfo(JSON.stringify({})))).toBeUndefined();
  });

  it("returns nothing when the file is absent or unreadable", () => {
    expect(readBuildRelease(join(tmpdir(), "no-such-dir", "build-info.json"))).toBeUndefined();
    expect(readBuildRelease(buildInfo("{not json"))).toBeUndefined();
  });
});

describe("errorMonitoringOptions", () => {
  const releasePath = (): string => buildInfo(JSON.stringify({ revision: SHA }));

  it("turns monitoring off when no DSN is configured", () => {
    expect(
      errorMonitoringOptions({ dsn: "", deployment: "prod", service: "server", buildInfoPath: releasePath() }),
    ).toBeNull();
  });

  it("tags the service and carries the release and environment", () => {
    const options = errorMonitoringOptions({
      dsn: "https://key@o1.ingest.sentry.io/2",
      deployment: "prod",
      service: "worker",
      buildInfoPath: releasePath(),
    });
    expect(options).toMatchObject({
      dsn: "https://key@o1.ingest.sentry.io/2",
      environment: "production",
      release: SHA,
      initialScope: { tags: { service: "worker" } },
    });
  });

  it("collects no user details, cookies, bodies or query strings", () => {
    const options = errorMonitoringOptions({
      dsn: "https://key@o1.ingest.sentry.io/2",
      deployment: "dev",
      service: "collab",
      buildInfoPath: releasePath(),
    });
    expect(options?.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
    });
  });

  it("leaves the release unset for an image built outside the release pipeline", () => {
    const options = errorMonitoringOptions({
      dsn: "https://key@o1.ingest.sentry.io/2",
      deployment: "staging",
      service: "server",
      buildInfoPath: buildInfo(JSON.stringify({ revision: "unknown" })),
    });
    expect(options).toHaveProperty("release", undefined);
  });

  it("strips the query from the referring page each event carries", () => {
    const options = errorMonitoringOptions({
      dsn: "https://key@o1.ingest.sentry.io/2",
      deployment: "prod",
      service: "server",
      buildInfoPath: releasePath(),
    });
    const sent = options?.beforeSend({
      request: { headers: { referer: "https://app.test/reset-password?token=R" } },
    });
    expect(sent?.request?.headers).toEqual({ referer: "https://app.test/reset-password" });
  });

  it("turns monitoring off for a DSN the SDK would not send to", () => {
    expect(
      errorMonitoringOptions({ dsn: "<backend DSN>", deployment: "prod", service: "server", buildInfoPath: releasePath() }),
    ).toBeNull();
  });
});

describe("errorMonitoringOptions redaction (inner#2244)", () => {
  const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
  const TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";
  const releasePath = (): string => buildInfo(JSON.stringify({ revision: SHA }));

  afterEach(() => {
    clearRegisteredSecrets();
  });

  /**
   * Options for a configured backend service.
   * @returns The options.
   */
  function options(): NonNullable<ReturnType<typeof errorMonitoringOptions>> {
    const made = errorMonitoringOptions({
      dsn: "https://key@o1.ingest.sentry.io/2",
      deployment: "prod",
      service: "server",
      buildInfoPath: releasePath(),
    });
    if (made === null) throw new Error("expected options");
    return made;
  }

  it("drops secrets from exception values, frames, message, extra, contexts and breadcrumbs", () => {
    registerSecret(KEY);
    const sent = options().beforeSend({
      message: `failed with ${KEY}`,
      exception: {
        values: [
          {
            type: "Error",
            value: `Failed query: select 1\nparams: ${TOKEN}`,
            stacktrace: { frames: [{ vars: { apiKey: KEY } }] },
          },
        ],
      },
      extra: { err: { command: { name: "set", args: [TOKEN] } }, note: KEY },
      contexts: { upstream: { authorization: `Bearer ${TOKEN}` } },
      breadcrumbs: [{ message: `GET with ${KEY}`, data: { password: "hunter2hunter2" } }],
      request: { headers: { Authorization: `Bearer ${TOKEN}`, cookie: `sid=${TOKEN}` } },
    }, {
      originalException: Object.assign(new Error(`Failed query: select 1\nparams: ${TOKEN}`), {
        query: "select 1",
        params: [TOKEN],
      }),
    });
    const text = JSON.stringify(sent);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("hunter2hunter2");
    expect(text).toContain('"set"');
  });

  it("drops secrets from a breadcrumb before it is kept", () => {
    registerSecret(KEY);
    const crumb = options().beforeBreadcrumb({ message: `redis set ${KEY}`, data: { args: [KEY] } });
    expect(JSON.stringify(crumb)).not.toContain(KEY);
  });
});
