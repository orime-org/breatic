// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { INTERFACE_LOCALE_CODES, t } from "@breatic/shared";
import { loadLocales, runWithLocale } from "@core/i18n/locale-loader.js";
import { AccountAccessError } from "@core/auth/account-access.js";
import { createErrorHandler } from "../error-handler.js";

loadLocales();
describe("account admission failures at the public Hono error boundary", () => {
  it.each(INTERFACE_LOCALE_CODES)("maps both kernel reasons into localized 401 responses for %s", async (locale) => {
    for (const code of ["account_frozen", "session_ended"] as const) {
      const report = vi.fn(); const app = new Hono();
      app.onError(createErrorHandler({ report }));
      app.get("/admit", () => { throw new AccountAccessError(code); });
      await runWithLocale(locale, async () => {
        const response = await app.request("/admit");
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: { code: 401, reason: code, message: t(`server.auth.${code}`) } });
      });
      expect(report).toHaveBeenCalledExactlyOnceWith({ kind: "auth_rejected", status: 401, name: "AccountAccessError", path: "/admit" });
    }
  });
});
