// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A run with relaxed moderation on, pressed in mainland China, is refused with a cause of its own (inner#2429), which
 * the user reads in their own language, the Chinese sentence as the maintainer worded it.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { encodeTaskFailure, readTaskFailure, TASK_FAILURE_REASONS, type TaskFailureReason } from "@shared/types/task-failure.js";
import { INTERFACE_LOCALE_CODES } from "@shared/i18n/interface-locales.js";

const REASON = "relaxed_moderation_region";

/**
 * The sentence a shipped locale catalog holds for the cause.
 * @param locale - Locale tag, the file's base name.
 * @returns The sentence, or undefined when the catalog has none.
 */
function sentenceIn(locale: string): unknown {
  const file = resolve(import.meta.dirname, `../../../../../locales/${locale}.json`);
  const messages = JSON.parse(readFileSync(file, "utf-8")) as { canvas?: { task?: { failure?: Record<string, unknown> } } };
  return messages.canvas?.task?.failure?.[REASON];
}

describe("the mainland China refusal of relaxed moderation", () => {
  it("is a cause of its own", () => {
    expect(TASK_FAILURE_REASONS).toContain(REASON);
  });

  it("reads back as itself", () => {
    expect(readTaskFailure(encodeTaskFailure(REASON as TaskFailureReason))).toEqual({ reason: REASON });
  });

  it.each(INTERFACE_LOCALE_CODES)("has a sentence in %s", (locale) => {
    const sentence = sentenceIn(locale);
    expect(typeof sentence).toBe("string");
    expect((sentence as string).length).toBeGreaterThan(0);
  });

  it("says in Chinese exactly the sentence the maintainer set", () => {
    expect(sentenceIn("zh-CN")).toBe("中国大陆用户不可以使用宽松审核");
  });
});
