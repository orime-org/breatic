// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from "vitest";
import { noTranslatedProductNoun } from "#repo-lint/checks/no-translated-product-noun";
import { fakeContext } from "#repo-lint/__tests__/fake-context";

/**
 * Wraps a catalog body so every case reads as one locale file.
 * @param body The catalog object.
 * @returns A context over that one catalog.
 */
function catalog(body: Record<string, unknown>) {
  return fakeContext({ "locales/zh-CN.json": JSON.stringify(body) });
}

describe("no-translated-product-noun", () => {
  it("checks the names and category names in the template style catalogs, not the style words", () => {
    // inner#1817: a style's words say 画布 for the painter's support, which is not the product's Canvas.
    const context = fakeContext({
      "locales/template-styles/zh-CN.json": JSON.stringify({
        canvas: { template: { styleSet: { s: { category: { a: "作品" }, style: { b: { name: "画布油画", still: "厚涂在画布上" } } } } } },
      }),
    });
    const findings = noTranslatedProductNoun.run(context);
    expect(findings.map((one) => one.message.split(" ")[0])).toEqual([
      "canvas.template.styleSet.s.category.a",
      "canvas.template.styleSet.s.style.b.name",
    ]);
  });

  it("checks the role template catalogs, except for the ordinary word for a piece of work", () => {
    // inner#2250: a role template says 已有的作品 for work the user already has, which is not the product's Work.
    const context = fakeContext({
      "locales/agent-roles/zh-CN.json": JSON.stringify({ chat: { agent: { roleTemplate: { general: "先看已有的作品，再在画布上排好。" } } } }),
      "locales/agent-roles/ja.json": JSON.stringify({ chat: { agent: { roleTemplate: { general: "既存の作品を見る。" } } } }),
    });
    const findings = noTranslatedProductNoun.run(context);
    expect(findings.map((one) => [one.file, one.message.split(" ")[0], one.message.includes('"Canvas"')])).toEqual([
      ["locales/agent-roles/zh-CN.json", "chat.agent.roleTemplate.general", true],
    ]);
  });

  it("passes a catalog that keeps the noun in English", () => {
    expect(
      noTranslatedProductNoun.run(catalog({ title: "新建 Project" })),
    ).toEqual([]);
  });

  it("catches a translated noun inside a sentence", async () => {
    const findings = await noTranslatedProductNoun.run(
      catalog({ project: { title: "新建项目" } }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain("project.title");
    expect(findings[0]?.message).toContain("Project");
  });

  it("catches every language's form, not only Simplified Chinese", () => {
    const context = fakeContext({
      "locales/zh-TW.json": JSON.stringify({ a: "專案" }),
      "locales/ja.json": JSON.stringify({ a: "プロジェクト" }),
      "locales/ko.json": JSON.stringify({ a: "프로젝트" }),
    });
    expect(noTranslatedProductNoun.run(context)).toHaveLength(3);
  });

  it("reads leaf strings only, never key names", () => {
    // A key called 项目 would be odd but is not a user-facing string, and
    // treating it as one would report a violation nobody can act on.
    expect(noTranslatedProductNoun.run(catalog({ 项目: "Project" }))).toEqual(
      [],
    );
  });

  it("descends into nested groups", async () => {
    const findings = await noTranslatedProductNoun.run(
      catalog({ a: { b: { c: "工作室" } } }),
    );
    expect(findings[0]?.message).toContain("a.b.c");
  });

  it("catches Canvas, Document and Agent in every language", () => {
    const context = fakeContext({
      "locales/zh-CN.json": JSON.stringify({ a: "画布是空的", b: "这个文档", c: "智能体" }),
      "locales/zh-TW.json": JSON.stringify({ a: "畫布是空的" }),
      "locales/ja.json": JSON.stringify({ a: "キャンバス", b: "ドキュメント", c: "エージェント" }),
      "locales/ko.json": JSON.stringify({ a: "캔버스", b: "문서", c: "에이전트" }),
    });
    expect(noTranslatedProductNoun.run(context)).toHaveLength(10);
  });

  it("leaves the collision forms alone — they are frozen per key elsewhere", () => {
    // Timeline's form is also the video track, Space's is also storage space,
    // and the Traditional Chinese form of Document is the Simplified word for
    // "file", so none can be banned outright. The web package's
    // frozen-product-terms test pins those by key instead.
    expect(
      noTranslatedProductNoun.run(catalog({ a: "时间轴", b: "存储空间", c: "文件" })),
    ).toEqual([]);
  });

  it("does not scan the English source catalog", () => {
    const context = fakeContext({
      "locales/en.json": JSON.stringify({ a: "Project" }),
      "locales/zh-CN.json": JSON.stringify({ a: "Project" }),
    });
    expect(noTranslatedProductNoun.run(context)).toEqual([]);
  });

  it("fails rather than reports clean when it finds no catalogs", () => {
    const context = fakeContext({ "packages/core/src/a.ts": "x" });
    expect(() => noTranslatedProductNoun.run(context)).toThrow(/matched none/);
  });
});
