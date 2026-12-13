// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { beforeAll, describe, expect, it } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { t } from "@breatic/shared";

import { buildSystemPrompt } from "@server/agent/context.js";
import { USER_LANGUAGE_REMINDER } from "@server/agent/user-turn.js";

beforeAll(() => {
  loadLocales();
});

/** The Agent names Breatic's things the way the user's screen does (inner#2384). */
describe("the Agent's words for Breatic's things", () => {
  it("lists the terms in the user's interface language, read from the catalog", () => {
    const prompt = runWithLocale("zh-CN", () => buildSystemPrompt());
    for (const key of ["spaces.kind.canvas", "spaces.kind.document", "spaces.kind.timeline", "spaces.kind.webAnimation", "glossary.member", "glossary.creator"]) {
      expect(prompt).toContain(runWithLocale("zh-CN", () => t(key)));
    }
    expect(prompt).not.toMatch(/stay in English/i);
  });

  it("gives an English user the English names", () => {
    expect(runWithLocale("en", () => buildSystemPrompt())).toContain(runWithLocale("en", () => t("spaces.kind.canvas")));
  });

  it("no longer tells each turn to keep the product terms in English", () => {
    expect(USER_LANGUAGE_REMINDER).not.toMatch(/in English/i);
  });
});
