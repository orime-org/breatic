// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

import { describeMailResult } from "@core/infra/mailer.js";
import { MONOREPO_ROOT } from "@core/config/env.js";

describe("describeMailResult", () => {
  it("leaves a sent mail to the caller's own line", () => {
    expect(describeMailResult({ status: "sent" })).toBeNull();
  });

  it("stays silent when the backend is disabled", () => {
    expect(describeMailResult({ status: "skipped", reason: "backend_disabled" })).toBeNull();
  });

  it("logs only the recipient and subject on the console backend, never the body that carries a code or link", () => {
    expect(
      describeMailResult({ status: "backend_console", to: "a@example.test", subject: "S", html: "<p>123456</p>" }),
    ).toEqual({ level: "info", msg: "[console] email", fields: { to: "a@example.test", subject: "S" } });
  });

  it("warns when SMTP is not configured", () => {
    expect(
      describeMailResult({ status: "skipped", reason: "smtp_not_configured", to: "a@example.test", subject: "S" }),
    ).toEqual({ level: "warn", msg: "email_not_sent_smtp_not_configured", fields: { to: "a@example.test" } });
  });
});

describe("self-host docs", () => {
  it.each(["LOCAL.md", "LOCAL-CN.md", "DEVELOPMENT.md", "DEVELOPMENT-CN.md"])(
    "%s never sends the user to the logs for a sign-up code (inner#2244)",
    (name) => {
      const text = readFileSync(resolve(MONOREPO_ROOT, "self-host", name), "utf8");
      expect(text).not.toContain("[console] email");
    },
  );
});
