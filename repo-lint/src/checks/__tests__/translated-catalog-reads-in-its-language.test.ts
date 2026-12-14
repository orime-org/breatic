// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it } from "vitest";
import { translatedCatalogReadsInItsLanguage } from "#repo-lint/checks/translated-catalog-reads-in-its-language";
import { fakeContext } from "#repo-lint/__tests__/fake-context";

/**
 * Runs the check over one Simplified Chinese catalog.
 * @param body The catalog object.
 * @returns The keys it reports, each with the word it found.
 */
function reported(body: Record<string, unknown>): string[] {
  const context = fakeContext({ "locales/zh-CN.json": JSON.stringify(body) });
  return translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(":")[0] ?? "");
}

describe("translated-catalog-reads-in-its-language (inner#2384)", () => {
  it("reports an English product noun inside a translated sentence", () => {
    expect(reported({ project: { new: "新建 Project" } })).toEqual(['project.new reads "Project"']);
  });

  it("passes the sentence once the noun reads in the catalog's language", () => {
    expect(reported({ project: { new: "新建项目" } })).toEqual([]);
  });

  it("reports any English word, not only the product nouns", () => {
    expect(reported({ membership: { tier: { team: "Team" } } })).toEqual(['membership.tier.team reads "Team"']);
  });

  it("reads the text of select branches and leaves the argument name and the case names alone", () => {
    expect(reported({ invite: { lead: "以 {role, select, editor {Editor} viewer {查看者} other {成员}} 身份加入" } })).toEqual([
      'invite.lead reads "Editor"',
    ]);
  });

  it("leaves rich-text tag names and plural keywords alone", () => {
    expect(reported({ mail: { help: "请看<manual>使用手册</manual>，共 {n, plural, one {# 个} other {# 个}}" } })).toEqual([]);
  });

  it("reads a message that is not valid ICU as plain text", () => {
    expect(reported({ canvas: { template: { a: { prompt: "画布上 {✏️ 写一个名字}，放在 Canvas 中间" } } } })).toEqual([
      'canvas.template.a.prompt reads "Canvas"',
    ]);
  });

  it("leaves the model-facing English in a template prompt: bracketed tags and upper-case labels the picture draws", () => {
    expect(
      reported({
        canvas: { template: { b: { prompt: "镜头 [Push in] 推进，[Verse] 第一段；左上角写英文标签 NAME、FRONT" } } },
      }),
    ).toEqual([]);
  });

  it("reads a shot and a dialogue line as template prompts, which the model reads (inner#2384 round 13)", () => {
    expect(
      reported({ canvas: { template: { c: { node: { n: { shot: { "1": "镜头 [Push in] 推进" }, line: { "2": "[Verse] 第一段，NAME" } } } } } } }),
    ).toEqual([]);
  });

  it("reads bracketed and upper-case English outside a template prompt", () => {
    expect(reported({ chat: { hint: "点 [Send] 或 SEND" } })).toEqual(['chat.hint reads "Send"', 'chat.hint reads "SEND"']);
  });

  it("allows breatic, model names and the shared tokens: file formats, keys, units, 4K and HDR", () => {
    expect(
      reported({
        a: "上传 PNG、JPEG 或 MP4，最大 20 MiB",
        b: "按 Ctrl+Z 撤销，Cmd+Shift+Z 重做",
        c: "breatic 用 Nano Banana Pro 生成 4K HDR 画面",
        d: "{size}px 宽",
      }),
    ).toEqual([]);
  });

  it("keeps addresses, e-mail examples and multi-word brand names, and still reads a membership tier", () => {
    expect(
      reported({
        a: "例如 name@example.com 或 breatic.ai/studio/your-slug",
        b: "浏览器发送了 Global Privacy Control",
        c: "升级到 Pro",
      }),
    ).toEqual(['c reads "Pro"']);
  });

  it("keeps a web path, a slug-shaped example and a vendor's model name", () => {
    expect(
      reported({
        a: "地址会从 /studio/{oldSlug} 变成 /studio/{newSlug}",
        b: "my-studio",
        c: "改用 HappyWan Prime 运行；OpenAI 的模型",
      }),
    ).toEqual([]);
  });

  it("reads a hyphenated English word that is not one of the slug examples", () => {
    expect(reported({ a: "选择 text-to-image 继续" })).toEqual(['a reads "text-to-image"']);
  });

  it("leaves a synonym alone inside a glossary name that contains it", () => {
    const context = fakeContext({ "locales/ko.json": JSON.stringify({ role: { commenter: "댓글 작성자" }, hint: "댓글 작성자는 댓글을 남길 수 있습니다", bad: "작성자가 만든 항목" }) });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(":")[0])).toEqual(['bad reads "작성자" where the glossary says "생성자"']);
  });

  it("reports half-width punctuation beside Chinese text and leaves a template prompt's markers alone", () => {
    const body = { a: "还没有账号?", b: "嗨, {name}!", c: "(可选)", d: "例:赛博", ok: "还没有账号？", canvas: { template: { x: { prompt: "(💡 先生成场景)一段视频" } } } };
    const context = fakeContext({ "locales/zh-CN.json": JSON.stringify(body) });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(" beside")[0])).toEqual([
      'a reads "?"',
      'b reads ","',
      'c reads "("',
      'd reads ":"',
    ]);
  });

  it("reads a Space type's description for second names, as it reads any sentence", () => {
    const context = fakeContext({ "locales/zh-CN.json": JSON.stringify({ spaces: { kind: { canvas: "画布", canvasSub: "在工作面上创作" } } }) });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(":")[0])).toEqual(['spaces.kind.canvasSub reads "工作面" where the glossary says "空间"']);
  });

  it("reports a single em dash in Chinese and Japanese, which write it doubled", () => {
    const context = fakeContext({
      "locales/zh-CN.json": JSON.stringify({ one: "已锁定 — 解锁后才能修改", two: "已锁定——解锁后才能修改" }),
      "locales/ja.json": JSON.stringify({ one: "ロック中 — 解除してください", two: "ロック中——解除してください" }),
      "locales/ko.json": JSON.stringify({ one: "잠김 — 잠금을 해제하세요" }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/zh-CN.json one reads a single "—"',
      'locales/ja.json one reads a single "—"',
    ]);
  });

  it("reports a range mark other than the language's own in Japanese and Korean", () => {
    const context = fakeContext({
      "locales/ja.json": JSON.stringify({ one: "{min}–{max} 文字", two: "{min}\u301C{max} 文字", three: "2\uFF5E4 本", four: "2~4 本" }),
      "locales/ko.json": JSON.stringify({ one: "{min}–{max}자", two: "{min}~{max}자" }),
      "locales/zh-CN.json": JSON.stringify({ one: "需 {min}–{max} 个字符" }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/ja.json one reads "–" between two values',
      'locales/ja.json three reads "\uFF5E" between two values',
      'locales/ja.json four reads "~" between two values',
      'locales/ko.json one reads "–" between two values',
    ]);
  });

  it("reads Korean dashes and template prompts' punctuation, all but the note mark (inner#2384 round 10)", () => {
    const context = fakeContext({
      "locales/ko.json": JSON.stringify({
        doubled: "허용합니다 —— 일부를 제거하세요",
        single: "진행 중입니다 — 완료하세요",
        canvas: { template: { x: { prompt: "(💡 장면을 먼저 생성하세요)0–4초: 장면" } } },
      }),
      "locales/zh-CN.json": JSON.stringify({ canvas: { template: { y: { prompt: "(💡 先生成场景)一段视频" } } } }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/ko.json doubled reads "——"',
      'locales/ko.json canvas.template.x.prompt reads "–" between two values',
    ]);
  });

  it("reads each CJK catalog's own forms of the ellipsis, dashes, ranges and parentheses (inner#2384 round 9)", () => {
    const context = fakeContext({
      "locales/zh-CN.json": JSON.stringify({ spacedParen: "成员 ({count})", spacedDash: "已锁定 —— 解锁后才能修改", ok: "成员（{count}）" }),
      "locales/ja.json": JSON.stringify({ dots: "読み込み中...", spacedParen: "位置 (m)", wave: "{min}–{max} 文字", ok: "読み込み中…" }),
      "locales/ko.json": JSON.stringify({ dots: "불러오는 중...", numbers: "(0–15초, 15–30초)", ok: "불러오는 중…" }),
    });
    const found = translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(": write")[0]} ${one.message.split(": ")[1]?.split(". Found")[0] ?? ""}`);
    expect(found).toEqual([
      'locales/zh-CN.json spacedParen reads "(" beside Chinese text write its full-width form',
      'locales/zh-CN.json spacedDash reads "——" with a space beside it write it with no space',
      'locales/ja.json dots reads "..." beside Japanese text write its full-width form',
      'locales/ja.json spacedParen reads "(" beside Japanese text write its full-width form',
      'locales/ja.json wave reads "–" between two values write "\u301C"',
      'locales/ko.json dots reads "..." beside Korean text write its full-width form',
      'locales/ko.json numbers reads "–" between two values write "~"',
    ]);
  });

  it("reports half-width parentheses beside Japanese text", () => {
    const context = fakeContext({ "locales/ja.json": JSON.stringify({ one: "メッセージ(任意)", two: "メッセージ（任意）" }) });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(" beside")[0])).toEqual(['one reads "("']);
  });

  it("reports a half-width ellipsis after Chinese text", () => {
    const context = fakeContext({ "locales/zh-CN.json": JSON.stringify({ loading: "加载中...", ok: "加载中…" }) });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(" beside")[0])).toEqual(['loading reads "..."']);
  });

  it("reports a second name for a term the glossary names once", () => {
    expect(reported({ members: { owner: "拥有者" } })).toEqual(['members.owner reads "拥有者" where the glossary says "所有者"']);
  });

  it("scans every non-English catalog family and leaves English alone", () => {
    const context = fakeContext({
      "locales/en.json": JSON.stringify({ a: "New Project" }),
      "locales/ja.json": JSON.stringify({ a: "新しい Project" }),
      "locales/agent-roles/ko.json": JSON.stringify({ a: "Canvas 정리" }),
      "locales/model-catalog/zh-TW.json": JSON.stringify({ values: { High: "High" } }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => [one.file, one.message.split(":")[0]])).toEqual([
      ["locales/ja.json", 'a reads "Project"'],
      ["locales/agent-roles/ko.json", 'a reads "Canvas"'],
      ["locales/model-catalog/zh-TW.json", 'values.High reads "High"'],
    ]);
  });

  it("reads only the names the template style catalogs show", () => {
    const context = fakeContext({
      "locales/template-styles/zh-CN.json": JSON.stringify({
        canvas: { template: { styleSet: { s: { category: { a: "Ink" }, style: { b: { name: "厚涂", still: "Impasto oil" } } } } } },
      }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message.split(":")[0])).toEqual([
      'canvas.template.styleSet.s.category.a reads "Ink"',
    ]);
  });

  it("reads every range, Traditional Chinese marks, tight Korean dashes and style punctuation (inner#2384 round 11)", () => {
    const context = fakeContext({
      "locales/zh-TW.json": JSON.stringify({ q: "還沒有帳號?", dash: "已鎖定 — 解鎖後才能修改" }),
      "locales/ja.json": JSON.stringify({ mixed: "0〜2 秒：始まり。2–4 秒：終わり", spaced: "2 – 4 本" }),
      "locales/ko.json": JSON.stringify({ tight: "글—로그라인", spaced: "고친다 — 관객이" }),
      "locales/template-styles/ko.json": JSON.stringify({
        canvas: { template: { styleSet: { s: { style: { b: { name: "크레용", still: "질감 40–60%, Crayon texture" } } } } } },
      }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/zh-TW.json q reads "?" beside Chinese text',
      'locales/zh-TW.json dash reads a single "—"',
      'locales/ja.json mixed reads "–" between two values',
      'locales/ja.json spaced reads "–" between two values',
      'locales/ko.json tight reads "—" with no space beside it',
      'locales/template-styles/ko.json canvas.template.styleSet.s.style.b.still reads "–" between two values',
    ]);
  });

  it("spaces half-width characters from Japanese script on screen and sets them tight in prompts (inner#2384 round 12)", () => {
    const context = fakeContext({
      "locales/ja.json": JSON.stringify({
        digit: "3本まで",
        placeholder: "{n}秒",
        plural: "合計{count, plural, other {# 件}}",
        latin: "Primeで実行",
        spaced: "3 本まで、{n} 秒、合計 {count, plural, other {# 件}}、Prime で実行",
        marks: "「Word」を開く。3、4 本。30°の角度。Aメロと4コマ",
        select: "{role, select, editor {編集者} other {メンバー}}として参加",
        named: "{actor}さんが{tool}を {when} に実行",
        counted: "{used}個まで",
        canvas: { template: { x: { prompt: "人物 3 人が並ぶ。[Push in] 寄る", text: "人物3人が並ぶ" }, y: { prompt: "[📎 キャラクター A] と[📎 クリップ B]が並ぶ" } } },
      }),
      "locales/template-styles/ja.json": JSON.stringify({
        canvas: { template: { styleSet: { s: { style: { b: { name: "3 色", still: "3 色の版画" } } } } } },
      }),
      "locales/agent-roles/ja.json": JSON.stringify({ chat: { agent: { roleTemplate: { a: "30秒ごとに区切る", b: "30 秒ごと" } } } }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/ja.json digit sets "3本" tight',
      'locales/ja.json placeholder sets "0秒" tight',
      'locales/ja.json plural sets "計0" tight',
      'locales/ja.json latin sets "eで" tight',
      'locales/ja.json counted sets "0個" tight',
      'locales/ja.json canvas.template.x.prompt spaces "物 3"',
      'locales/template-styles/ja.json canvas.template.styleSet.s.style.b.still spaces "3 色"',
      'locales/agent-roles/ja.json chat.agent.roleTemplate.b spaces "0 秒"',
    ]);
  });

  it("reports a hyphen or wave between two values in Chinese, which writes an en dash (inner#2384 round 12)", () => {
    const context = fakeContext({
      "locales/zh-CN.json": JSON.stringify({ hyphen: "4-15 秒", ok: "4–15 秒" }),
      "locales/zh-TW.json": JSON.stringify({ wave: "{min}~{max} 個字" }),
      "locales/ja.json": JSON.stringify({ hyphen: "2-4 本" }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/zh-CN.json hyphen reads "-" between two values',
      'locales/zh-TW.json wave reads "~" between two values',
      'locales/ja.json hyphen reads "-" between two values',
    ]);
  });

  it("treats before, after and when as numbers, the middle dot as a mark, a lone letter in a prompt as a glyph and a prompt's note as screen text (inner#2384 round 13)", () => {
    const context = fakeContext({
      "locales/ja.json": JSON.stringify({
        shot: "ショット {n} · {before}秒 → {after}秒",
        published: "新しいバージョンは{when}に公開されました。",
        list: "SSO・監査・知的財産補償",
        canvas: { template: { x: { prompt: "(💡 先にシーン2を生成してください)暗 X # M のように重ねる。で M# を打つ。人物 3 人" } } },
      }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => `${one.file} ${one.message.split(":")[0]}`)).toEqual([
      'locales/ja.json shot sets "0秒" tight',
      'locales/ja.json published sets "は0" tight',
      'locales/ja.json canvas.template.x.prompt sets "ン2" tight',
      'locales/ja.json canvas.template.x.prompt spaces "物 3"',
    ]);
  });
});
