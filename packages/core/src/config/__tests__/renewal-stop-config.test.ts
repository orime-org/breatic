// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The renewal stop's settings (inner#2537 design §5.6): the receipt deadline
 * and the sweep interval in `config/commerce.yaml`, the alert recipient
 * `ALERT_EMAIL_TO` and the back-office address `BACK_OFFICE_URL` in the core
 * env schema, both empty by default.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { commerceConfigSchema } from "@core/config/commerce.js";
import { readConfigYaml } from "@core/config/read-config-yaml.js";
import { parseConfig } from "@core/config/schema.js";

/**
 * Minimal valid raw env for {@link parseConfig}.
 * @param over - Fields to add.
 * @returns A raw env map.
 */
function baseEnv(over: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
    YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
    ...over,
  };
}

describe("config/commerce.yaml renewal-stop settings", () => {
  it("defaults to a thirty-minute receipt deadline and a sixty-second sweep", () => {
    expect(commerceConfigSchema.parse({})).toMatchObject({ renewal_stop_receipt_deadline_minutes: 30, renewal_stop_sweep_seconds: 60 });
  });

  it("writes both values in the tracked file", () => {
    expect(readConfigYaml("commerce")).toMatchObject({ renewal_stop_receipt_deadline_minutes: 30, renewal_stop_sweep_seconds: 60 });
  });

  it.each([0, -1, 1.5])("refuses %s as a deadline", (value) => {
    expect(commerceConfigSchema.safeParse({ renewal_stop_receipt_deadline_minutes: value }).success).toBe(false);
  });
});

describe("renewal-stop alert environment", () => {
  it("leaves the alert recipient and the back-office address empty by default", () => {
    const config = parseConfig(baseEnv());
    expect(config.ALERT_EMAIL_TO).toBe("");
    expect(config.BACK_OFFICE_URL).toBe("");
  });

  it("keeps configured values", () => {
    const config = parseConfig(baseEnv({ ALERT_EMAIL_TO: "ops-alerts@example.test", BACK_OFFICE_URL: "https://back-office.example.test" }));
    expect(config.ALERT_EMAIL_TO).toBe("ops-alerts@example.test");
    expect(config.BACK_OFFICE_URL).toBe("https://back-office.example.test");
  });

  it("lists both in the two tracked env templates", () => {
    for (const template of [".env.dev", ".env.docker"]) {
      const text = readFileSync(resolve(import.meta.dirname, "../../../../../", template), "utf-8");
      expect(text).toMatch(/^ALERT_EMAIL_TO=/m);
      expect(text).toMatch(/^BACK_OFFICE_URL=/m);
    }
  });
});
