// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from "vitest";
import { translatedCatalogUsesTheTermbase } from "#repo-lint/checks/translated-catalog-uses-the-termbase";
import { fakeContext } from "#repo-lint/__tests__/fake-context";

const TERMBASE = "repo-lint/src/termbase.json";

/** A small termbase in the shape of the real one. */
const ENTRIES = [
  { id: "credits", en: "\\bcredits?\\b", approved: { "zh-TW": "點數" }, forbidden: { "zh-TW": ["積分"] } },
  { id: "save", en: "\\bsav(e|ed|ing)\\b", approved: { "zh-CN": "保存" }, forbidden: { "zh-CN": ["存"] }, compounds: { "zh-CN": ["存储"] } },
  { id: "send", en: "\\bsen[dt]\\b", approved: { "zh-TW": "傳送" }, forbidden: { "zh-TW": ["寄"] } },
  { id: "send-mail", keys: ["auth.sentCode"], approved: { "zh-TW": "寄" }, forbidden: { "zh-TW": ["傳送"] } },
  { id: "reference", en: "\\breferences?\\b", except: ["model-catalog:descriptions.m1"], approved: { ja: "参照" }, forbidden: { ja: ["参考"] } },
];

/**
 * Runs the check over the given English and translated catalogs.
 * @param files Repo-relative path to contents, without the termbase.
 * @returns The keys it reports, each with the word it found.
 */
function reported(files: Record<string, string>): string[] {
  const context = fakeContext({ [TERMBASE]: JSON.stringify(ENTRIES), ...files });
  return translatedCatalogUsesTheTermbase.run(context).map((one) => one.message.split(": write")[0] ?? "");
}

describe("translated-catalog-uses-the-termbase (inner#2384)", () => {
  it("reports a forbidden word in a key whose English names the concept", () => {
    expect(
      reported({
        "locales/en.json": JSON.stringify({ total: "Total credits", points: "Points earned" }),
        "locales/zh-TW.json": JSON.stringify({ total: "合計積分", points: "累積積分" }),
      }),
    ).toEqual(['total reads "積分" where the termbase says "點數" (credits)']);
  });

  it("reports a short form standing alone and leaves the approved word and a listed compound alone", () => {
    expect(
      reported({
        "locales/en.json": JSON.stringify({ a: "Save it", b: "Saved", c: "Save to storage" }),
        "locales/zh-CN.json": JSON.stringify({ a: "存下来", b: "已保存", c: "保存到存储" }),
      }),
    ).toEqual(['a reads "存" where the termbase says "保存" (save)']);
  });

  it("leaves a forbidden word that another concept on the same key approves", () => {
    expect(
      reported({
        "locales/en.json": JSON.stringify({ auth: { sentCode: "We sent a code to your email" }, chat: { sent: "Message sent" } }),
        "locales/zh-TW.json": JSON.stringify({ auth: { sentCode: "已寄出驗證碼" }, chat: { sent: "訊息已寄出" } }),
      }),
    ).toEqual(['chat.sent reads "寄" where the termbase says "傳送" (send)']);
  });

  it("reads a model description's English from the model YAML and skips a listed exception", () => {
    expect(
      reported({
        "config/models/image/models.yaml": [
          "models:",
          '  - name: "m1"',
          '    description: "Keeps every reference"',
          '  - name: "m2"',
          '    description: "Up to four references"',
        ].join("\n"),
        "locales/en.json": JSON.stringify({}),
        "locales/model-catalog/ja.json": JSON.stringify({ descriptions: { m1: "参考を保つ", m2: "参考画像は4枚まで" } }),
      }),
    ).toEqual(['model-catalog:descriptions.m2 reads "参考" where the termbase says "参照" (reference)']);
  });

  it("reads only screen text: template prompts, shots, dialogue lines, style paragraphs and Agent role templates are left alone", () => {
    expect(
      reported({
        "locales/en.json": JSON.stringify({ canvas: { template: { t: { prompt: "Save the credits", name: "Credits", shot: { "1": "Credits" }, line: { "1": "Credits" } } } } }),
        "locales/zh-TW.json": JSON.stringify({ canvas: { template: { t: { prompt: "積分", name: "積分", shot: { "1": "積分" }, line: { "1": "積分" } } } } }),
        "locales/agent-roles/en.json": JSON.stringify({ chat: { agent: { roleTemplate: { a: "Spend credits" } } } }),
        "locales/agent-roles/zh-TW.json": JSON.stringify({ chat: { agent: { roleTemplate: { a: "花積分" } } } }),
        "locales/template-styles/en.json": JSON.stringify({ s: { name: "Credits", body: "credits" } }),
        "locales/template-styles/zh-TW.json": JSON.stringify({ s: { name: "點數", body: "積分" } }),
      }),
    ).toEqual(['canvas.template.t.name reads "積分" where the termbase says "點數" (credits)']);
  });
});
