// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { translatedCatalogReadsInItsLanguage } from "#repo-lint/checks/translated-catalog-reads-in-its-language";
import { fakeContext } from "#repo-lint/__tests__/fake-context";

/** The per-language kept words the check sees here, so no case depends on the real list. */
const sameWords = vi.hoisted((): Record<string, ReadonlySet<string>> => ({}));

vi.mock("#repo-lint/product-noun-denylist", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  KEPT_SAME_WORDS: sameWords,
}));

afterEach(() => {
  for (const language of Object.keys(sameWords)) delete sameWords[language];
});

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

  it("treats before and after as numbers and when as text, the middle dot as a mark, a lone letter in a prompt as a glyph and a prompt's note as screen text (inner#2384 rounds 13 and 14)", () => {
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
      'locales/ja.json canvas.template.x.prompt sets "ン2" tight',
      'locales/ja.json canvas.template.x.prompt spaces "物 3"',
    ]);
  });
});

/** Catalog contents by path under locales/, without the extension; English is empty unless given. */
type Catalogs = Record<string, unknown>;

/**
 * Runs the check over fixture catalogs.
 * @param catalogs Catalog bodies by path under locales/, without the extension.
 * @param others Other files, by repo-relative path.
 * @returns The check's findings.
 */
function run(catalogs: Catalogs, others: Record<string, string> = {}): { file: string; message: string }[] {
  const bodies = { en: {}, "agent-roles/en": {}, "template-styles/en": {}, ...catalogs };
  const files = Object.fromEntries(Object.entries(bodies).map(([path, body]) => [`locales/${path}.json`, JSON.stringify(body)]));
  return translatedCatalogReadsInItsLanguage.run(fakeContext({ "config/models/image/models.yaml": "models: []", ...files, ...others }));
}

/**
 * Runs the check and says what each finding reports.
 * @param catalogs Catalog bodies by path under locales/.
 * @param others Other files, by repo-relative path.
 * @returns The catalog and either the statement a finding opens with or "<key> is identical".
 */
function statements(catalogs: Catalogs, others?: Record<string, string>): string[] {
  return run(catalogs, others).map(({ file, message }) => {
    const catalog = file.replace(/^locales\/|\.json$/g, "");
    const identical = /identical to (?:the )?English/i.test(message.split("Found: ")[0] ?? "");
    return `${catalog} ${identical ? `${message.split(" ")[0] ?? ""} is identical` : (message.split(":")[0] ?? "")}`;
  });
}

/**
 * Runs the check and names the texts it reports, each once.
 * @param catalogs Catalog bodies by path under locales/.
 * @returns "<catalog> <key>" for every reported text.
 */
function texts(catalogs: Catalogs): string[] {
  return [...new Set(run(catalogs).map(({ file, message }) => `${file.replace(/^locales\/|\.json$/g, "")} ${message.split(" ")[0] ?? ""}`))];
}

/**
 * Runs the check over one catalog of plurals.
 * @param language The catalog's language.
 * @param messages Its messages; no key may be a plural category's name.
 * @returns For each reported key, the plural categories its findings open by naming, sorted.
 */
function pluralGaps(language: string, messages: Record<string, string>): Record<string, string[]> {
  const gaps: Record<string, string[]> = {};
  for (const { message } of run({ [language]: messages })) {
    const opening = message.split(":")[0] ?? "";
    const key = opening.split(" ")[0] ?? "";
    gaps[key] = [...new Set([...(gaps[key] ?? []), ...(opening.match(/\b(?:zero|one|two|few|many|other)\b/g) ?? [])])].sort();
  }
  return gaps;
}

describe("every catalog is read, whatever its language (inner#2466)", () => {
  it("reads a language nobody registered, in all four families, and leaves the English catalogs alone", () => {
    expect(
      statements({
        en: { a: "Open project" },
        el: { a: "Άνοιγμα project" },
        "agent-roles/en": { a: "Tidy the canvas" },
        "agent-roles/el": { a: "Τακτοποίηση canvas" },
        "template-styles/en": { s: { name: "Ink drawing" } },
        "template-styles/el": { s: { name: "Σχέδιο ink" } },
        "model-catalog/el": { values: { "Eye level": "Επίπεδο eye" } },
      }),
    ).toEqual([
      'el a reads "project"',
      'agent-roles/el a reads "canvas"',
      'template-styles/el s.name reads "ink"',
      'model-catalog/el values.Eye level reads "eye"',
    ]);
  });

  it("reads an unregistered language written in Latin letters", () => {
    expect(statements({ en: { a: "Open project", b: "Close" }, it: { a: "Apri project", b: "Chiudi" } })).toContain('it a reads "project"');
  });
});

describe("left-over English in Arabic, Cyrillic and Thai catalogs (inner#2466)", () => {
  it.each([
    ["ar", "افتح Canvas الآن", "ارفع ملف PNG بدقة 4K"],
    ["ru", "Откройте Canvas сейчас", "Загрузите PNG в 4K"],
    ["uk", "Відкрийте Canvas зараз", "Завантажте PNG у 4K"],
    ["th", "เปิด Canvas ตอนนี้", "อัปโหลด PNG ขนาด 4K"],
  ])("reports a Latin-letter word that is not kept, whether the English has it or not: %s", (language, left, fine) => {
    expect(statements({ en: { left: "Open it now", fine: "Upload a PNG in 4K" }, [language]: { left, fine } })).toEqual([`${language} left reads "Canvas"`]);
  });
});

describe("left-over English in catalogs written in Latin letters (inner#2466)", () => {
  it.each([
    ["es", "Abrir el project", "Abrir el proyecto"],
    ["pt-BR", "Abrir o project", "Abrir o projeto"],
    ["de", "Das project öffnen", "Das Projekt öffnen"],
    ["fr", "Ouvrir le project", "Ouvrir le projet"],
    ["tr", "Şu project açılsın", "Şu proje açılsın"],
  ])("reports a word of the same key's English and no other: %s", (language, left, fine) => {
    expect(statements({ en: { left: "Open project", fine: "Open project", elsewhere: "Close it" }, [language]: { left, fine, elsewhere: left } })).toEqual([
      `${language} left reads "project"`,
    ]);
  });

  it("compares words ignoring case, from three letters on", () => {
    expect(
      statements({
        en: { lower: "Open Project", upper: "open project", two: "Now in use", three: "Follow the die line" },
        de: { lower: "Das project öffnen", upper: "Das Project öffnen", two: "Jetzt in Gebrauch", three: "Die Linie entlang" },
      }),
    ).toEqual(['de lower reads "project"', 'de upper reads "Project"', 'de three reads "Die"']);
  });

  it("keeps a word with an accented letter whole, so neither the word nor a piece of it is the English one", () => {
    expect(
      statements({
        en: { video: "Video", menu: "Men on the menu list", left: "Video list" },
        es: { video: "Vídeo", menu: "Menú de la carta", left: "Lista de Video" },
      }),
    ).toEqual(['es left reads "Video"']);
  });

  it("says once that a whole text is identical to the English", () => {
    expect(
      statements({ en: { same: "Canvas settings", done: "Canvas settings" }, fr: { same: "Canvas settings", done: "Paramètres du canevas" } }),
    ).toEqual(["fr same is identical"]);
  });

  it("leaves an identical text alone when nothing in it could be translated", () => {
    const same = {
      placeholders: "{used}/{total}",
      format: "PNG",
      resolution: "1080p",
      quality: "4K HDR",
      ratio: "16:9",
      letter: "W",
      capitals: "XR 360",
      address: "breatic.ai/studio/your-slug",
      mail: "name@example.com",
      phrase: "Global Privacy Control",
      model: "Nano Banana Pro 2",
      tagged: "<link>breatic</link>",
    };
    expect(statements({ en: { ...same, words: "XR mode 360" }, de: { ...same, words: "XR mode 360" } })).toEqual(["de words is identical"]);
  });

  it("reads the text of branches and tags, and no argument, case or tag name on either side", () => {
    expect(
      statements({
        en: {
          branch: "{role, select, editor {Editor} other {Member}}",
          names: "{count, plural, one {# file} other {# files}} in <manual>the guide</manual>",
          argument: "Shared by {avatar}",
        },
        fr: {
          branch: "{role, select, editor {Editor} other {Membre}}",
          names: "{count, plural, one {# fichier} other {# fichiers}} dans <manual>l’aide</manual>",
          argument: "Avatar de {avatar}",
        },
      }),
    ).toEqual(['fr branch reads "Editor"']);
  });

  it("takes the English from the same family, and from the key or the model YAML for the model catalog", () => {
    const yaml = ["voices:", '  - id: "v1"', '    description: "Calm narrator"', "models:", '  - name: "m1"', '    description: "Keeps every reference"'].join("\n");
    expect(
      statements(
        {
          en: { a: "Bonjour everyone" },
          fr: { a: "Salut" },
          "agent-roles/en": { a: "Tidy the canvas" },
          "agent-roles/fr": { a: "Bonjour, range le canvas" },
          "template-styles/en": { s: { name: "Thick paint", still: "Impasto oil" } },
          "template-styles/fr": { s: { name: "Peinture thick", still: "Huile, Impasto oil" } },
          "model-catalog/fr": {
            values: { High: "High", "Eye level": "Niveau eye", Low: "Bas" },
            descriptions: { m1: "Garde chaque reference" },
            voices: { v1: "Voix de narrator" },
          },
        },
        { "config/models/tts/models.yaml": yaml },
      ),
    ).toEqual([
      'agent-roles/fr a reads "canvas"',
      'template-styles/fr s.name reads "thick"',
      "model-catalog/fr values.High is identical",
      'model-catalog/fr values.Eye level reads "eye"',
      'model-catalog/fr descriptions.m1 reads "reference"',
      'model-catalog/fr voices.v1 reads "narrator"',
    ]);
  });

  it("leaves the model-facing English of a template prompt alone, as in every other language", () => {
    const en = { canvas: { template: { t: { prompt: "[Push in] toward the door, label NAME" } } }, hint: "Press [Push in] now" };
    const de = { canvas: { template: { t: { prompt: "[Push in] Richtung Tür, Aufschrift NAME" } } }, hint: "Jetzt [Push in] drücken" };
    expect(statements({ en, de })).toEqual(['de hint reads "Push"']);
  });
});

describe("words one language keeps (inner#2466)", () => {
  it("the real list holds a set of words per language", async () => {
    const { KEPT_SAME_WORDS } = await vi.importActual<{ KEPT_SAME_WORDS?: Record<string, unknown> }>("#repo-lint/product-noun-denylist");
    expect(Object.entries(KEPT_SAME_WORDS ?? { "no list": null }).filter(([, words]) => !(words instanceof Set))).toEqual([]);
  });

  it("keeps a word in the language that lists it, alone or in a sentence, and reports it in another", () => {
    sameWords.fr = new Set(["Document"]);
    expect(
      statements({
        en: { a: "Document", b: "Shared document" },
        fr: { a: "Document", b: "Document partagé" },
        de: { a: "Document", b: "Geteiltes Document" },
      }),
    ).toEqual(["de a is identical", 'de b reads "Document"']);
  });

  it("keeps a word for one language that is not written in Latin letters", () => {
    sameWords.th = new Set(["Storyboard"]);
    expect(statements({ en: { a: "Open the board" }, th: { a: "เปิด Storyboard" }, uk: { a: "Відкрити Storyboard" } })).toEqual(['uk a reads "Storyboard"']);
  });

  it("reports a kept word no text of that language uses, in any family, whatever another language does", () => {
    sameWords.fr = new Set(["Document", "Style", "Mode"]);
    const found = run({
      en: { a: "Shared document" },
      "agent-roles/en": { a: "Pick a style" },
      fr: { a: "Document partagé" },
      "agent-roles/fr": { a: "Style à choisir" },
      de: { a: "Mode und Farbe" },
    });
    expect(found.map(({ message }) => [/"([^"]+)"/.exec(message)?.[1], /\bfr\b/.test(message)])).toEqual([["Mode", true]]);
  });
});

describe("letters of the neighbour language (inner#2466)", () => {
  it("reports Russian-only letters in a Ukrainian catalog, in either case and in every text", () => {
    expect(
      texts({
        uk: { yery: "Відкрыти", e: "Проэкт", hard: "Объєкт", yo: "Ще сё", upper: "ПОМЫЛКА", fine: "Її об’єкт і ґрунт, ЄДНІСТЬ" },
        "template-styles/uk": { s: { name: "Олія", still: "Густі мазки, рыжий тон" } },
      }),
    ).toEqual(["uk yery", "uk e", "uk hard", "uk yo", "uk upper", "template-styles/uk s.still"]);
  });

  it("reports Ukrainian-only letters in a Russian catalog, in either case and in every text", () => {
    expect(
      texts({
        ru: { i: "Файл і папка", yi: "Проїзд", ye: "Моє", ghe: "Ґрунт и ґанок", upper: "ФАЙЛІВ", fine: "Ещё эти объекты и мы, СЪЁМКА" },
        "template-styles/ru": { s: { name: "Масло", still: "Густі мазки" } },
      }),
    ).toEqual(["ru i", "ru yi", "ru ye", "ru ghe", "ru upper", "template-styles/ru s.still"]);
  });
});

describe("plural branches (inner#2466)", () => {
  it.each([
    ["ru", ["few", "many", "one"]],
    ["uk", ["few", "many", "one"]],
    ["ar", ["few", "many", "one", "two", "zero"]],
    ["es", ["one"]],
    ["pt-BR", ["one"]],
    ["de", ["one"]],
    ["fr", ["one"]],
    ["tr", ["one"]],
  ])("names every category the whole numbers 0 to 200 take that a plural leaves out: %s", (language, missing) => {
    const full = `{n, plural, ${missing.map((category) => `${category} {#}`).join(" ")} other {#}}`;
    expect(pluralGaps(language, { bare: "{n, plural, other {#}}", full })).toEqual({ bare: missing });
  });

  it.each(["th", "zh-CN", "zh-TW", "ja", "ko"])("asks no more than other of a language without plural forms: %s", (language) => {
    expect(pluralGaps(language, { bare: "{n, plural, other {#}}" })).toEqual({});
  });

  it("names only the category that is missing", () => {
    expect(
      pluralGaps("ru", {
        noMany: "{n, plural, one {# файл} few {# файла} other {# файла}}",
        noFew: "{n, plural, one {# файл} many {# файлов} other {# файла}}",
      }),
    ).toEqual({ noMany: ["many"], noFew: ["few"] });
  });

  it("counts a category as covered when =n branches write out all its numbers, and only then", () => {
    expect(pluralGaps("de", { exact: "{n, plural, =1 {eine Datei} other {# Dateien}}", empty: "{n, plural, =0 {keine Datei} other {# Dateien}}" })).toEqual({ empty: ["one"] });
    expect(pluralGaps("fr", { both: "{n, plural, =0 {aucun} =1 {un} other {#}}", half: "{n, plural, =1 {un} other {#}}" })).toEqual({ half: ["one"] });
    expect(pluralGaps("ru", { exact: "{n, plural, =1 {файл} few {# файла} many {# файлов} other {# файла}}" })).toEqual({ exact: ["one"] });
    expect(
      pluralGaps("ar", {
        exact: "{n, plural, =0 {لا ملفات} =1 {ملف} =2 {ملفان} few {# ملفات} many {# ملفًا} other {# ملف}}",
        noTwo: "{n, plural, =0 {لا ملفات} =1 {ملف} few {# ملفات} many {# ملفًا} other {# ملف}}",
      }),
    ).toEqual({ noTwo: ["two"] });
  });

  it("holds an ordinal to the ordinal categories, not the cardinal ones", () => {
    expect(pluralGaps("fr", { bare: "{n, selectordinal, other {#e}}", full: "{n, selectordinal, one {#er} other {#e}}" })).toEqual({ bare: ["one"] });
    expect(pluralGaps("uk", { bare: "{n, selectordinal, other {#-й}}", full: "{n, selectordinal, few {#-є} other {#-й}}" })).toEqual({ bare: ["few"] });
    for (const language of ["ru", "ar", "es"]) expect(pluralGaps(language, { bare: "{n, selectordinal, other {#}}" })).toEqual({});
  });

  it("reads a plural inside a select, a tag and another plural", () => {
    const full = "{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}";
    const gap = "{n, plural, one {# файл} few {# файла} other {# файла}}";
    expect(
      pluralGaps("ru", {
        select: `{kind, select, a {${gap}} other {Файлы}}`,
        tag: `<b>${gap}</b>`,
        inner: `{m, plural, one {# папка} few {# папки} many {${gap}} other {# папки}}`,
        fine: `{kind, select, a {<b>${full}</b>} other {Файлы}}`,
      }),
    ).toEqual({ select: ["many"], tag: ["many"], inner: ["many"] });
  });

  it("reads the plurals of every family", () => {
    const gap = "{n, plural, other {#}}";
    expect(texts({ "agent-roles/tr": { a: gap }, "template-styles/tr": { s: { still: gap } }, "model-catalog/tr": { values: { High: gap } } })).toEqual([
      "agent-roles/tr a",
      "template-styles/tr s.still",
      "model-catalog/tr values.High",
    ]);
  });
});

describe("punctuation of the new languages (inner#2466)", () => {
  it("asks French for a no-break space before ; : ! and ?", () => {
    expect(
      texts({
        fr: {
          colon: "Nom: Paul",
          semicolon: "Enregistré; vous pouvez fermer",
          exclamation: "Terminé!",
          question: "Supprimer?",
          breaking: "Nom : Paul",
          argument: "{name}: {value}",
          tag: "<b>Attention</b>: vérifiez",
          branch: "{role, select, editor {Modifier?} other {Voir}}",
          noBreak: "Nom\u00a0: Paul\u00a0; terminé\u00a0! Fermer\u00a0?",
          narrow: "Nom\u202f: Paul\u202f; terminé\u202f! Fermer\u202f?",
          argumentFine: "{name}\u00a0: {value}",
          tagFine: "<b>Attention</b>\u00a0: vérifiez",
        },
      }),
    ).toEqual(["fr colon", "fr semicolon", "fr exclamation", "fr question", "fr breaking", "fr argument", "fr tag", "fr branch"]);
  });

  it("leaves a clock time, a ratio, a URL and a placeholder's syntax alone in French", () => {
    expect(
      texts({
        fr: {
          time: "Rendez-vous à 12:30",
          ratio: "Au format 16:9",
          url: "Voir https://youtube.com/@votrechaine",
          query: "Voir https://youtube.com/watch?v=abc",
          skeleton: "Modifié à {when, time, ::HHmm}",
          after: "Rendez-vous: 12:30",
        },
      }),
    ).toEqual(["fr after"]);
  });

  it("asks French for a no-break space inside guillemets, which Russian and Ukrainian set tight", () => {
    expect(
      texts({
        fr: {
          left: "Ouvrez «Mode\u00a0»",
          right: "Ouvrez «\u00a0Mode»",
          breaking: "Ouvrez « Mode »",
          argument: "Ouvrez «{name}»",
          fine: "Ouvrez «\u00a0Mode\u00a0» ou «\u202f{name}\u202f»",
        },
        ru: { fine: "Откройте «Режим»: готово!" },
        uk: { fine: "Відкрийте «Режим»: готово!" },
      }),
    ).toEqual(["fr left", "fr right", "fr breaking", "fr argument"]);
  });

  it("asks only French for the space before a mark", () => {
    expect(
      texts({
        es: { a: "Nombre: ¿listo? ¡Sí!" },
        "pt-BR": { a: "Nome: pronto? Sim!" },
        de: { a: "Name: fertig? Ja!" },
        fr: { a: "Nom: prêt" },
        tr: { a: "Ad: tamam mı? Evet!" },
        th: { a: "ชื่อ: พร้อมไหม?" },
      }),
    ).toEqual(["fr a"]);
  });

  it("reports the Latin comma, semicolon and question mark beside Arabic letters", () => {
    expect(
      texts({
        ar: {
          comma: "الصور, والفيديو",
          semicolon: "تم الحفظ; يمكنك الإغلاق",
          question: "هل تريد الحذف?",
          fine: "الصور، والفيديو؛ هل تريد الحذف؟",
          latin: "PNG, JPEG",
          number: "1,234 صورة",
          marks: "الاسم: جاهز!",
        },
      }),
    ).toEqual(["ar comma", "ar semicolon", "ar question"]);
  });

  it("reports a comma after a Thai letter, with or without a tone mark on it", () => {
    expect(
      texts({ th: { comma: "รูปภาพ, วิดีโอ", tone: "ตอนนี้, เริ่มใหม่", fine: "รูปภาพ วิดีโอ", latin: "PNG, JPEG", number: "1,234 ภาพ" } }),
    ).toEqual(["th comma", "th tone"]);
  });

  it("reports words in straight double quotes in French, Russian, Ukrainian and German, and in no other", () => {
    expect(
      texts({
        fr: { word: 'Cliquez sur "Modifier"', argument: 'Supprimer "{name}"', inch: 'Écran de 24" de large', fine: "Cliquez sur «\u00a0Modifier\u00a0»" },
        ru: { word: 'Нажмите "Изменить"', argument: 'Удалить "{name}"', fine: "Нажмите «Изменить»" },
        uk: { word: 'Натисніть "Зберегти"', argument: 'Видалити "{name}"', fine: "Натисніть «Зберегти»" },
        de: { word: 'Auf "Speichern" klicken', argument: '"{name}" löschen', fine: "Auf „Speichern“ klicken, „{name}“ löschen" },
        es: { fine: 'Haz clic en "Guardar"' },
        "pt-BR": { fine: 'Clique em "Salvar"' },
        tr: { fine: '"Kaydet" düğmesine tıklayın' },
        ar: { fine: 'انقر "حفظ"' },
        th: { fine: 'คลิก "บันทึก"' },
      }),
    ).toEqual(["fr word", "fr argument", "ru word", "ru argument", "uk word", "uk argument", "de word", "de argument"]);
  });

  it("reports the English pair of curly quotes in German, whose closing mark is the English opening one", () => {
    expect(texts({ de: { english: "Auf “Speichern” klicken", closing: "Auf „Speichern” klicken", fine: "Auf „Speichern“ klicken" } })).toEqual([
      "de english",
      "de closing",
    ]);
  });
});

describe("a sentence that ends in a date, in Russian and Ukrainian (inner#2466)", () => {
  // Every argument a caller fills with a moment written out: a long date there ends in its own full stop.
  it.each(["date", "expiresAt", "when", "time", "asOf"])("reports {%s} right before a full stop", (argument) => {
    expect(
      texts({
        ru: { last: `Начнется сейчас и закончится {${argument}}.`, inside: `Лимит сбросится {${argument}}. Обратитесь к администратору.` },
        uk: { last: `Починається зараз і закінчується {${argument}}.`, inside: `Ліміт буде скинуто {${argument}}. Зверніться до адміністратора.` },
      }),
    ).toEqual(["ru last", "ru inside", "uk last", "uk inside"]);
  });

  it("reads through a closing tag, and in a branch and a tag", () => {
    expect(
      texts({
        ru: {
          closing: "Подписка закончится <b>{date}</b>.",
          closings: "Подписка закончится <b><i>{date}</i></b>. Продлите ее.",
          tagged: "<b>Подписка закончится {date}.</b>",
          branch: "{kind, select, trial {Пробный период до {date}.} other {Подписка до {date}}}",
          second: "Подписка {name}, до {date}. Спасибо.",
        },
      }),
    ).toEqual(["ru closing", "ru closings", "ru tagged", "ru branch", "ru second"]);
  });

  it("says once, by its key, what is wrong with a message", () => {
    expect(run({ ru: { credits: { limit: "Лимит сбросится {date}. Новый срок: {date}." } } })).toEqual([
      { file: "locales/ru.json", message: expect.stringMatching(/^credits\.limit .*\{date\}/) as string },
    ]);
  });

  it("leaves a date anywhere else alone, and a full stop after anything else", () => {
    const fine = {
      moved: "{date} — {name}",
      end: "До {date}",
      comma: "До {date}, {name}.",
      colon: "{date}: {name}",
      paren: "({date}).",
      word: "{date} {name}.",
      name: "{name}.",
      count: "{count}.",
      file: "{name}. {date}",
    };
    expect(texts({ ru: fine, uk: fine })).toEqual([]);
  });

  it("asks it of no other language", () => {
    const text = { one: "{date}.", two: "<b>{expiresAt}</b>." };
    expect(texts({ de: text, fr: text, es: text, "pt-BR": text, tr: text, ar: text, th: text, ja: text, ko: text, "zh-CN": text, "zh-TW": text })).toEqual([]);
  });
});

describe("an address of ours in Arabic (inner#2466)", () => {
  it("reports a path whose slash has no left-to-right mark before it", () => {
    expect(
      texts({
        ar: {
          sentence: "العنوان الجديد /studio/{slug}",
          start: "/studio/{slug} هو العنوان",
          paren: "العنوان (/studio/…) جديد",
          tag: "العنوان <b>/studio/{slug}</b>",
          branch: "{kind, select, studio {العنوان /studio/{slug}} other {العنوان}}",
          second: "من \u200e/studio/{from} إلى /studio/{to}",
          misplaced: "العنوان \u200e /studio/{slug}",
        },
      }),
    ).toEqual(["ar sentence", "ar start", "ar paren", "ar tag", "ar branch", "ar second", "ar misplaced"]);
  });

  it("tells what to write", () => {
    const messages = run({ ar: { address: "العنوان /studio/{slug}" } }).map(({ message }) => message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^address .*(?:u200e|U\+200E|left-to-right mark)/i);
  });

  it("leaves a path behind the mark alone, and reads no English in it", () => {
    expect(
      texts({
        ar: {
          sentence: "من \u200e/studio/{from} إلى \u200e/studio/{to}",
          start: "\u200e/studio/{slug} هو العنوان",
          paren: "العنوان (\u200e/studio/…) جديد",
          tag: "العنوان <b>\u200e/studio/{slug}</b>",
        },
      }),
    ).toEqual([]);
  });

  it("leaves a slash that starts no path alone", () => {
    expect(
      texts({
        ar: {
          web: "العنوان https://breatic.ai/studio/{slug}",
          bare: "العنوان breatic.ai/studio/{slug}",
          either: "الصور/الفيديو",
          amounts: "{used}/{limit}",
          ratio: "النسبة 9:16/16:9",
          spaced: "PNG / JPEG",
          closing: "<b>{name}</b> جديد",
        },
      }),
    ).toEqual([]);
  });

  it("asks it of no other language", () => {
    expect(texts({ de: { a: "Adresse: /studio/{slug}" }, ru: { a: "Адрес: /studio/{slug}" }, th: { a: "ที่อยู่ /studio/{slug}" }, "zh-CN": { a: "地址 /studio/{slug}" } })).toEqual([]);
  });
});

describe("a Latin word, an Arabic comma and a number (inner#2466)", () => {
  it("reports the three without a right-to-left mark between them, which swap on screen", () => {
    expect(
      texts({
        ar: {
          word: "دقة 4K، 5 مستويات",
          bracket: "بدقة (HDR)، 21 لقطة",
          square: "بدقة [HDR]، 21 لقطة",
          spaces: "بدقة HDR،  21 لقطة",
          second: "بدقة HDR، صوت وMP4، 5 لقطات بصيغة PNG، 7 مراجع",
          tag: "بدقة <b>HDR</b>، 21 لقطة",
          branch: "{kind, select, image {بدقة HDR، 21 لقطة} other {لقطة}}",
        },
        "model-catalog/ar": { descriptions: { model: "حتى 8K، 11 مرجعًا" } },
      }),
    ).toEqual([
      "ar word",
      "ar bracket",
      "ar square",
      "ar spaces",
      "ar second",
      "ar tag",
      "ar branch",
      "model-catalog/ar descriptions.model",
    ]);
  });

  it("tells what to write", () => {
    const messages = run({ ar: { size: "دقة 4K، 5 مستويات" } }).map(({ message }) => message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^size .*(?:u200f|U\+200F|right-to-left mark)/i);
  });

  it("leaves the text alone once the mark is there, and any other comma", () => {
    expect(
      texts({
        ar: {
          after: "دقة 4K،\u200f 5 مستويات",
          bracket: "بدقة (HDR)،\u200f 21 لقطة",
          words: "بدقة HDR، صوت ستيريو",
          arabic: "تعديلات سريعة، 13 مرجعًا",
          numbers: "المقاسات 720، 1080",
          latin: "4K، HDR، MP4",
        },
      }),
    ).toEqual([]);
  });

  it("the model descriptions that hold the three carry the mark", () => {
    const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../locales/model-catalog/ar.json"), "utf8")) as {
      descriptions: Record<string, string>;
    };
    for (const model of ["gpt-image-2.6-sunburst-text-to-image", "nano-banana-3-edit", "kling-v4.0-text-to-video"]) {
      expect.soft(catalog.descriptions[model], model).toMatch(/[A-Za-z]،\u200f ?\d/);
    }
  });
});

describe("Korean particles (inner#2234)", () => {
  it("reports the open-syllable particle after a syllable that ends in a consonant", () => {
    const context = fakeContext({
      "locales/ko.json": JSON.stringify({ object: "이 동영상를 설명해 주세요", with: "이 동영상와 비슷한 장면", compound: "이 동영상와의 차이", right: "이 동영상을 이미지와 함께 오디오를 넣어 주세요. 서버와의 연결, 오디오와는 달리", inside: "동영상 를", noun: "안와 주변의 그림자, 액와는 어둡게, 연와 벽" }),
    });
    expect(translatedCatalogReadsInItsLanguage.run(context).map((one) => one.message)).toEqual([
      expect.stringMatching(/^object reads "상를": write 을 or 과/),
      expect.stringMatching(/^with reads "상와": write 을 or 과/),
      expect.stringMatching(/^compound reads "상와의": write 을 or 과/),
    ]);
  });
});
