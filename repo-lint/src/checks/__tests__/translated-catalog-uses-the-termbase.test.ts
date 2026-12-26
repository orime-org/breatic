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
  { id: "send", family: "send", en: "\\bsen[dt]\\b", approved: { "zh-TW": "傳送" }, forbidden: { "zh-TW": ["寄"] } },
  { id: "send-mail", family: "send", keys: ["auth.sentCode"], approved: { "zh-TW": "寄" }, forbidden: { "zh-TW": ["傳送"] } },
  { id: "reference", en: "\\breferences?\\b", except: ["model-catalog:descriptions.m1"], approved: { ja: "参照" }, forbidden: { ja: ["参考"] } },
];

/**
 * Runs the check over the given English and translated catalogs.
 * @param files Repo-relative path to contents, without the termbase.
 * @returns The catalog keys it reports, each with the word it found.
 */
function reported(files: Record<string, string>): string[] {
  const context = fakeContext({ [TERMBASE]: JSON.stringify(ENTRIES), ...files });
  return translatedCatalogUsesTheTermbase.run(context).filter((one) => one.file !== TERMBASE).map((one) => one.message.split(": write")[0] ?? "");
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

/**
 * Runs the check with a termbase of its own.
 * @param entries The termbase.
 * @param files Repo-relative path to contents, without the termbase.
 * @returns Each finding's file and the message up to its advice.
 */
function findings(entries: unknown[], files: Record<string, string>): string[] {
  const context = fakeContext({ [TERMBASE]: JSON.stringify(entries), ...files });
  return translatedCatalogUsesTheTermbase.run(context).map((one) => `${one.file} ${one.message.split(": ")[0] ?? ""}`);
}

describe("the termbase holds together (inner#2384 round 13)", () => {
  const catalogs = {
    "locales/en.json": JSON.stringify({ a: "Your {tier} access", b: "Unassign the credits", c: "Sent", d: "Sent to your inbox" }),
    "locales/zh-CN.json": JSON.stringify({ a: "你的{tier}授权", b: "取消指定积分", c: "已发出", d: "已寄到邮箱" }),
  };

  it("reports a key the termbase lists that is no screen text, and a pattern that matches none", () => {
    expect(
      findings(
        [
          { id: "ghost", keys: ["nowhere.key"], exceptIn: { ja: ["nowhere.ja"] }, approved: { "zh-CN": "幽灵" }, forbidden: {} },
          { id: "never", en: "\\bnever-said\\b", approved: { "zh-CN": "从未" }, forbidden: {} },
        ],
        catalogs,
      ),
    ).toEqual([
      `${TERMBASE} ghost lists "nowhere.key", which is no screen text key`,
      `${TERMBASE} ghost lists "nowhere.ja", which is no screen text key`,
      `${TERMBASE} ghost excepts "nowhere.ja" in ja, which never takes effect`,
      `${TERMBASE} never matches no screen text`,
    ]);
  });

  it("matches the English with its placeholders kept", () => {
    expect(findings([{ id: "access", en: "\\{tier\\} access", approved: { "zh-CN": "权益" }, forbidden: { "zh-CN": ["授权"] } }], catalogs)).toEqual([
      'locales/zh-CN.json a reads "授权" where the termbase says "权益" (access)',
    ]);
  });

  it("matches a pattern anchored to the whole English", () => {
    expect(findings([{ id: "sent", en: "^Sent$", approved: { "zh-CN": "已发送" }, forbidden: { "zh-CN": ["发出"] } }], catalogs)).toEqual([
      'locales/zh-CN.json c reads "发出" where the termbase says "已发送" (sent)',
    ]);
  });

  it("reports a word an entry both forbids and keeps as a compound", () => {
    expect(
      findings([{ id: "shot", en: "\\bsent\\b", approved: { "zh-CN": "镜头" }, forbidden: { "zh-CN": ["分镜"] }, compounds: { "zh-CN": ["分镜"] } }], catalogs),
    ).toContain(`${TERMBASE} shot forbids "分镜" and keeps it as a compound in zh-CN`);
  });

  it("takes out only the kept words that contain a forbidden phrase, so another concept's word does not hide it", () => {
    expect(
      findings(
        [
          { id: "assign", en: "assign", approved: { "zh-CN": "指定" }, forbidden: {} },
          { id: "unassign", en: "\\bunassign", approved: { "zh-CN": "解除指定" }, forbidden: { "zh-CN": ["取消指定"] } },
        ],
        catalogs,
      ),
    ).toEqual(['locales/zh-CN.json b reads "取消指定" where the termbase says "解除指定" (unassign)']);
  });

  it("reports a key two senses of one word both list, and leaves two words that each name their own concept on one key", () => {
    expect(
      findings(
        [
          { id: "send", family: "send", en: "\\bsent\\b", keys: ["c", "d"], approved: { "zh-CN": "已" }, forbidden: {} },
          { id: "send-mail", family: "send", en: "\\bsent\\b", keys: ["d"], approved: { "zh-CN": "寄" }, forbidden: { "zh-CN": ["发出"] } },
          { id: "mail", family: "mail", en: "\\binbox\\b", approved: { "zh-CN": "邮箱" }, forbidden: { "zh-CN": ["寄"] } },
        ],
        catalogs,
      ),
    ).toEqual([`${TERMBASE} d is listed by send and send-mail, two senses of send`]);
  });

  it("gives a key listed by one sense to that sense alone, and reports a key of the word no sense claims", () => {
    expect(
      findings(
        [
          { id: "send", family: "send", en: "\\bsent\\b", keys: ["c"], approved: { "zh-CN": "发出" }, forbidden: { "zh-CN": ["寄"] } },
          { id: "send-mail", family: "send", en: "\\bsent\\b", keys: [], except: [], approved: { "zh-CN": "寄" }, forbidden: { "zh-CN": ["发出"] } },
        ],
        catalogs,
      ),
    ).toEqual([`${TERMBASE} d is unclassified for send`]);
  });

  it("reads a template prompt's note to the user as screen text and holds the names it gives to the screen's", () => {
    expect(
      findings([{ id: "credits", en: "\\bcredits?\\b", approved: { "zh-CN": "积分" }, forbidden: { "zh-CN": ["点数"] } }], {
        "locales/en.json": JSON.stringify({
          canvas: { template: { t: { prompt: "(💡 Generate Fighter sheet first, it spends credits)A fight", node: { s: { name: "Fighter sheet" } } } } },
        }),
        "locales/zh-CN.json": JSON.stringify({
          canvas: { template: { t: { prompt: "(💡 先生成角色设定，会花点数)一场打斗", node: { s: { name: "角色设定板" } } } } },
        }),
      }),
    ).toEqual([
      'locales/zh-CN.json canvas.template.t.prompt#note reads "点数" where the termbase says "积分" (credits)',
      'locales/zh-CN.json canvas.template.t.prompt#note does not name "角色设定板", the screen name of "Fighter sheet"',
    ]);
  });

  it("does not ask a note for a name it only gives as part of a longer name", () => {
    expect(
      findings([{ id: "credits", en: "\\bcredits?\\b", approved: { "zh-CN": "积分" }, forbidden: {} }], {
        "locales/en.json": JSON.stringify({
          canvas: { template: { t: { prompt: "(💡 Generate Fighter A sheet first, it spends credits)A fight", input: { a: { name: "Fighter A" } }, node: { s: { name: "Fighter A sheet" } } } } },
        }),
        "locales/zh-CN.json": JSON.stringify({
          canvas: { template: { t: { prompt: "(💡 先生成角色甲设定板，会花积分)一场打斗", input: { a: { name: "角色 A" } }, node: { s: { name: "角色甲设定板" } } } } },
        }),
      }).filter((one) => one.includes("does not name")),
    ).toEqual([]);
  });

  it("reads a model value's English from its key, a switch hint and a voice from the model YAML", () => {
    expect(
      findings([{ id: "reference", en: "\\breferences?\\b", approved: { ja: "参照" }, forbidden: { ja: ["参考"] } }], {
        "config/models/tts/models.yaml": [
          "voices:",
          '  - id: "v1"',
          '    description: "Reads every reference aloud"',
          "models:",
          '  - name: "m1"',
          "    params:",
          "      prime:",
          '        description: "Keeps each reference"',
          "        switches_model: true",
        ].join("\n"),
        "locales/en.json": JSON.stringify({}),
        "locales/model-catalog/ja.json": JSON.stringify({
          values: { "Reference image": "参考画像" },
          switchHints: { "m1.prime": "参考を保つ" },
          voices: { v1: "参考を読み上げる" },
        }),
      }),
    ).toEqual([
      'locales/model-catalog/ja.json model-catalog:values.Reference image reads "参考" where the termbase says "参照" (reference)',
      'locales/model-catalog/ja.json model-catalog:switchHints.m1.prime reads "参考" where the termbase says "参照" (reference)',
      'locales/model-catalog/ja.json model-catalog:voices.v1 reads "参考" where the termbase says "参照" (reference)',
    ]);
  });
});

describe("the termbase word is used and the termbase is whole (inner#2384 round 14)", () => {
  it("reports a key that names a concept without its word, and takes an accepted form or a compound as the word", () => {
    expect(
      findings(
        [
          { id: "load", en: "\\bload", approved: { ja: "読み込み" }, accepted: { ja: ["読み込め"] }, forbidden: {} },
          { id: "image", en: "\\bimage\\b", approved: { ja: "画像" }, forbidden: {}, compounds: { ja: ["画像生成"] } },
        ],
        {
          "locales/en.json": JSON.stringify({ a: "Loading", b: "Couldn't load", c: "Load more", d: "Image generation", e: "Image" }),
          "locales/ja.json": JSON.stringify({ a: "読み込み中", b: "読み込めません", c: "さらに表示", d: "画像生成", e: "写真" }),
        },
      ),
    ).toEqual(['locales/ja.json c names load without "読み込み"', 'locales/ja.json e names image without "画像"']);
  });

  it("classifies a template prompt's note like any screen key, so a sense that lists it reads it", () => {
    expect(
      findings(
        [
          { id: "sheet", family: "sheet", en: "\\bsheet\\b", keys: ["canvas.template.t.prompt#note"], approved: { "zh-CN": "设定板" }, forbidden: { "zh-CN": ["设定"] } },
          { id: "sheet-2", family: "sheet", en: "\\bsheet\\b", keys: [], approved: { "zh-CN": "表格" }, forbidden: {} },
        ],
        {
          "locales/en.json": JSON.stringify({ canvas: { template: { t: { prompt: "(💡 Generate the performer sheet first)A song" } } } }),
          "locales/zh-CN.json": JSON.stringify({ canvas: { template: { t: { prompt: "(💡 先生成表演者设定)一首歌" } } } }),
        },
      ),
    ).toEqual(['locales/zh-CN.json canvas.template.t.prompt#note reads "设定" where the termbase says "设定板" (sheet)']);
  });

  it("reports a key one sense lists and another sense of the word excepts, and a compound no text uses", () => {
    expect(
      findings(
        [
          { id: "send", family: "send", en: "\\bsent\\b", keys: ["c"], approved: { "zh-CN": "发出" }, forbidden: {} },
          { id: "send-mail", family: "send", en: "\\bsent\\b", keys: ["d"], except: ["c"], approved: { "zh-CN": "寄" }, forbidden: {} },
          { id: "box", en: "\\binbox\\b", approved: { "zh-CN": "邮箱" }, forbidden: { "zh-CN": ["信箱"] }, compounds: { "zh-CN": ["信箱地址"] } },
        ],
        {
          "locales/en.json": JSON.stringify({ c: "Sent", d: "Sent to your inbox" }),
          "locales/zh-CN.json": JSON.stringify({ c: "已发出", d: "已寄到邮箱" }),
        },
      ),
    ).toEqual([`${TERMBASE} c is listed by send and excepted by send-mail, two senses of send`, `${TERMBASE} box keeps "信箱地址" in zh-CN, which no text it applies to uses`]);
  });

  it("holds a template text that tells the user which panel slot to pick into to the panel's name for it", () => {
    expect(
      findings([], {
        "locales/en.json": JSON.stringify({
          canvas: {
            generatePanel: { leftAudio: "Left audio", moodImage: "Reference image" },
            template: {
              t: { prompt: "(💡 Generate the left voice first, then pick it into the Left audio slot)Two people talk", input: { i: { note: "Add the picture, then pick it into the Reference image slot" } } },
            },
          },
        }),
        "locales/zh-TW.json": JSON.stringify({
          canvas: {
            generatePanel: { leftAudio: "左側音訊", moodImage: "參考圖片" },
            template: { t: { prompt: "(💡 先生成左側配音，再把它選進左側聲音)兩個人對話", input: { i: { note: "先放入圖片，再把它選進參考圖槽" } } } },
          },
        }),
      }),
    ).toEqual([
      'locales/zh-TW.json canvas.template.t.prompt#note does not name "左側音訊", the panel\'s name for "Left audio"',
      'locales/zh-TW.json canvas.template.t.input.i.note does not name "參考圖片", the panel\'s name for "Reference image"',
    ]);
  });
});

describe("the termbase word is the concept's own and exceptions are per language (inner#2384 round 15)", () => {
  it("does not take another concept's word that contains this one as this concept's word", () => {
    expect(
      findings(
        [
          { id: "audio", en: "\\baudio\\b", approved: { ja: "音声" }, forbidden: {} },
          { id: "voice", en: "\\bvoice\\b", approved: { ja: "声" }, forbidden: {} },
        ],
        {
          "locales/en.json": JSON.stringify({ a: "Voice sample", b: "Same voice", c: "Audio" }),
          "locales/ja.json": JSON.stringify({ a: "音声サンプル", b: "同じ声", c: "音声" }),
        },
      ),
    ).toEqual(['locales/ja.json a names voice without "声"']);
  });

  it("still takes the word inside the longer word of a concept the same key names", () => {
    expect(
      findings(
        [
          { id: "frame", en: "\\bframe\\b", approved: { ja: "フレーム" }, forbidden: {} },
          { id: "end-frame", en: "\\bend frame\\b", approved: { ja: "最後のフレーム" }, forbidden: {} },
        ],
        {
          "locales/en.json": JSON.stringify({ a: "End frame", b: "Frame rate" }),
          "locales/ja.json": JSON.stringify({ a: "最後のフレーム", b: "最後のフレームの速さ" }),
        },
      ),
    ).toEqual(['locales/ja.json b names frame without "フレーム"']);
  });

  it("takes a compound that does not contain the approved word as the concept's word", () => {
    expect(
      findings([{ id: "frame", en: "\\bframe\\b", approved: { "zh-TW": "影格" }, forbidden: {}, compounds: { "zh-TW": ["首幀"] } }], {
        "locales/en.json": JSON.stringify({ a: "First frame", b: "Frame" }),
        "locales/zh-TW.json": JSON.stringify({ a: "首幀", b: "畫面" }),
      }),
    ).toEqual(['locales/zh-TW.json b names frame without "影格"']);
  });

  it("lifts only the missing-word requirement for a key excepted in one language", () => {
    expect(
      findings([{ id: "spend", en: "\\bspent\\b", exceptIn: { "zh-CN": ["a", "b"] }, approved: { "zh-CN": "消耗", "zh-TW": "消耗" }, forbidden: { "zh-CN": ["花"], "zh-TW": ["花"] } }], {
        "locales/en.json": JSON.stringify({ a: "It was spent there", b: "Nothing spent" }),
        "locales/zh-CN.json": JSON.stringify({ a: "那笔钱真的花过", b: "还没有用掉" }),
        "locales/zh-TW.json": JSON.stringify({ a: "那筆錢真的花過", b: "還沒有用掉" }),
      }),
    ).toEqual([
      'locales/zh-CN.json a reads "花" where the termbase says "消耗" (spend)',
      'locales/zh-TW.json a reads "花" where the termbase says "消耗" (spend)',
      'locales/zh-TW.json b names spend without "消耗"',
    ]);
  });

  it("reports a per-language exception on a value that already uses the word", () => {
    expect(
      findings([{ id: "pay", en: "\\bpay\\b", exceptIn: { "zh-CN": ["a"] }, approved: { "zh-CN": "支付" }, forbidden: {} }], {
        "locales/en.json": JSON.stringify({ a: "Pay now" }),
        "locales/zh-CN.json": JSON.stringify({ a: "立即支付" }),
      }),
    ).toEqual([`${TERMBASE} pay excepts "a" in zh-CN, which never takes effect`]);
  });

  it("reports a per-language exception a pattern sense never applies to", () => {
    expect(
      findings([{ id: "pay", en: "\\bpay\\b", except: ["b"], exceptIn: { "zh-CN": ["b", "c"] }, approved: { "zh-CN": "支付" }, forbidden: {} }], {
        "locales/en.json": JSON.stringify({ a: "Pay", b: "Pay day", c: "Paid" }),
        "locales/zh-CN.json": JSON.stringify({ a: "支付", b: "发薪日", c: "已付" }),
      }),
    ).toEqual([
      `${TERMBASE} pay excepts "b" in zh-CN, which never takes effect`,
      `${TERMBASE} pay excepts "c" in zh-CN, which never takes effect`,
    ]);
  });

  it("reports a per-language exception on a key the listing sense does not list or already excepts", () => {
    expect(
      findings([{ id: "pay", keys: ["a"], except: ["b"], exceptIn: { "zh-CN": ["b", "c"] }, approved: { "zh-CN": "支付" }, forbidden: {} }], {
        "locales/en.json": JSON.stringify({ a: "Pay", b: "Payday", c: "Paid" }),
        "locales/zh-CN.json": JSON.stringify({ a: "支付", b: "发薪日", c: "已付" }),
      }),
    ).toEqual([
      `${TERMBASE} pay excepts "b" in zh-CN, which never takes effect`,
      `${TERMBASE} pay excepts "c" in zh-CN, which never takes effect`,
    ]);
  });

  it("reports a note a listing sense's pattern matches that no sense lists", () => {
    expect(
      findings(
        [
          { id: "sheet", family: "sheet", en: "\\bsheet\\b", keys: [], approved: { "zh-CN": "设定板" }, forbidden: {} },
        ],
        {
          "locales/en.json": JSON.stringify({ canvas: { template: { t: { prompt: "(💡 Generate the sheet first)A song" } } } }),
          "locales/zh-CN.json": JSON.stringify({ canvas: { template: { t: { prompt: "(💡 先生成设定板)一首歌" } } } }),
        },
      ),
    ).toEqual([`${TERMBASE} canvas.template.t.prompt#note is unclassified for sheet`]);
  });

  it("holds the Song and Driving video slots, and a slot named either way", () => {
    expect(
      findings([], {
        "locales/en.json": JSON.stringify({
          canvas: {
            generatePanel: { musicSong: "Song", drivingVideo: "Driving video", drivingAudio: "Driving audio", firstFrame: "First frame" },
            template: {
              a: { input: { s: { note: "Add your song, then pick it into the Song slot" } } },
              b: { input: { v: { note: "Pick it into the Driving video slot" } } },
              c: { input: { d: { note: "Then pick it into the video's Driving audio slot" } } },
              d: { input: { f: { note: "Pick the picture into the First frame" } } },
            },
          },
        }),
        "locales/ja.json": JSON.stringify({
          canvas: {
            generatePanel: { musicSong: "楽曲", drivingVideo: "動きの元の動画", drivingAudio: "口の動きの元", firstFrame: "最初のフレーム" },
            template: {
              a: { input: { s: { note: "曲を追加し、曲スロットに選んでください" } } },
              b: { input: { v: { note: "動画スロットに選んでください" } } },
              c: { input: { d: { note: "動画の音声スロットに選んでください" } } },
              d: { input: { f: { note: "画像を先頭に選んでください" } } },
            },
          },
        }),
      }),
    ).toEqual([
      'locales/ja.json canvas.template.a.input.s.note does not name "楽曲", the panel\'s name for "Song"',
      'locales/ja.json canvas.template.b.input.v.note does not name "動きの元の動画", the panel\'s name for "Driving video"',
      'locales/ja.json canvas.template.c.input.d.note does not name "口の動きの元", the panel\'s name for "Driving audio"',
      'locales/ja.json canvas.template.d.input.f.note does not name "最初のフレーム", the panel\'s name for "First frame"',
    ]);
  });
});


/**
 * Runs the check over root catalogs of one or more languages.
 * @param entries The termbase.
 * @param catalogs Message bodies by language, English included.
 * @returns Each finding's file and statement in lower case, so a word may be quoted as the termbase or as the text writes it.
 */
function lowered(entries: unknown[], catalogs: Record<string, Record<string, string>>): string[] {
  const files = Object.fromEntries(Object.entries(catalogs).map(([language, body]) => [`locales/${language}.json`, JSON.stringify(body)]));
  return findings(entries, files).map((one) => one.toLowerCase());
}

describe("words are whole words in Latin and Cyrillic letters (inner#2466)", () => {
  it("finds a forbidden word standing alone, in any case, and not inside a longer word", () => {
    expect(
      lowered([{ id: "feature", en: "\\bfeature\\b", approved: { de: "Funktion" }, forbidden: { de: ["Rolle"] } }], {
        en: { inside: "Feature control", alone: "Feature or role", lower: "Feature, role" },
        de: { inside: "Funktion mit Kontrolle", alone: "Funktion oder Rolle", lower: "Funktion, rolle" },
      }),
    ).toEqual([
      'locales/de.json alone reads "rolle" where the termbase says "funktion" (feature)',
      'locales/de.json lower reads "rolle" where the termbase says "funktion" (feature)',
    ]);
  });

  it("takes the approved word at the start of a sentence or inside a phrase, and not inside a longer word", () => {
    expect(
      lowered([{ id: "project", en: "\\bproject\\b", approved: { de: "Projekt", "pt-BR": "projeto" }, forbidden: {} }], {
        en: { start: "Project deleted.", phrase: "New project, empty", lower: "project", longer: "Project name" },
        de: { start: "Projekt gelöscht.", phrase: "Neues Projekt, leer", lower: "projekt", longer: "Projektname" },
        "pt-BR": { start: "Projeto excluído.", phrase: "Novo projeto, vazio", lower: "PROJETO", longer: "Subprojetos" },
      }),
    ).toEqual(['locales/de.json longer names project without "projekt"', 'locales/pt-br.json longer names project without "projeto"']);
  });

  it("counts accented and Cyrillic letters as letters at a word's edge", () => {
    expect(
      lowered([{ id: "notch", en: "\\bnotch\\b", approved: { fr: "encoche" }, forbidden: { fr: ["cran"] } }], {
        en: { inside: "Screen notch", alone: "Notch, stop" },
        fr: { inside: "Encoche de l’écran", alone: "Encoche, cran" },
      }),
    ).toEqual(['locales/fr.json alone reads "cran" where the termbase says "encoche" (notch)']);
    expect(
      lowered([{ id: "role", en: "\\brole\\b", approved: { ru: "роль", uk: "роль" }, forbidden: { ru: ["кадр"], uk: ["кадр"] } }], {
        en: { fine: "Role of a member", longer: "Role check", inside: "Role, crop", alone: "Role, frame" },
        ru: { fine: "Роль участника", longer: "Контроль", inside: "Роль, кадрирование", alone: "Роль, Кадр" },
        uk: { fine: "Роль учасника", longer: "Контроль", inside: "Роль, кадрування", alone: "Роль, Кадр" },
      }),
    ).toEqual(
      ["ru", "uk"].flatMap((language) => [
        `locales/${language}.json longer names role without "роль"`,
        `locales/${language}.json alone reads "кадр" where the termbase says "роль" (role)`,
      ]),
    );
  });

  it("matches an accepted form and a compound as whole words, ignoring case", () => {
    expect(
      lowered(
        [
          {
            id: "role",
            en: "\\broles?\\b",
            approved: { de: "Rolle" },
            accepted: { de: ["Rollen"] },
            forbidden: { de: ["Funktion"] },
            compounds: { de: ["Funktion im Team", "Spiel"] },
          },
        ],
        {
          en: { accepted: "All roles", longer: "Role play", compound: "Role in the team", inflected: "Roles too" },
          de: { accepted: "Alle rollen", longer: "Rollenspiel", compound: "Deine funktion im Team", inflected: "Auch Funktionen" },
        },
      ),
    ).toEqual([
      'locales/de.json longer names role without "rolle"',
      'locales/de.json inflected names role without "rolle"',
      `${TERMBASE} role keeps "spiel" in de, which no text it applies to uses`,
    ]);
  });

  it("does not take another concept's longer word for this one's, whatever its case", () => {
    expect(
      lowered(
        [
          { id: "frame", en: "\\bframe\\b", approved: { ru: "кадр" }, forbidden: {} },
          { id: "end-frame", en: "\\bend frame\\b", approved: { ru: "последний кадр" }, forbidden: {} },
        ],
        { en: { both: "End frame", other: "Frame rate", own: "Frame" }, ru: { both: "Последний кадр", other: "Последний кадр", own: "Кадр" } },
      ),
    ).toEqual(['locales/ru.json other names frame without "кадр"']);
  });

  it("ignores the difference between the dotted and the dotless I on both sides, and keeps the word whole", () => {
    expect(
      lowered(
        [
          { id: "cancel", en: "\\bcancel\\b", approved: { tr: "iptal" }, forbidden: {} },
          { id: "light", en: "\\blight\\b", approved: { tr: "ışık" }, forbidden: { tr: ["ışın"] } },
          { id: "image", en: "\\bimage\\b", approved: { tr: "Resim" }, accepted: { tr: ["GİRİŞ"] }, forbidden: { tr: ["zin"] }, compounds: { tr: ["kare içi"] } },
        ],
        {
          en: { start: "Cancel it", capitals: "CANCEL", longer: "Cancel all", light: "LIGHT", ray: "Light, ray", image: "IMAGE", form: "Image, intro", compound: "Image, inside", edge: "Image permission" },
          tr: { start: "İptal et", capitals: "İPTAL", longer: "İptaller", light: "IŞIK", ray: "Işık, IŞIN", image: "RESİM ve RESIM", form: "giriş", compound: "KARE İÇİ", edge: "Resim İzin" },
        },
      ).map((one) => one.replace(/reads "[^"]*"/, "reads a forbidden word")),
    ).toEqual(['locales/tr.json longer names cancel without "iptal"', 'locales/tr.json ray reads a forbidden word where the termbase says "ışık" (light)']);
  });

  it("still finds a word inside running text in Arabic, Thai, Japanese and Korean", () => {
    expect(
      lowered(
        [{ id: "project", en: "\\bproject\\b", approved: { ar: "مشروع", th: "โปรเจกต์", ja: "プロジェクト", ko: "프로젝트" }, forbidden: { ar: ["ملف"], th: ["โครงการ"] } }],
        {
          en: { fine: "Open the project", bad: "New project" },
          ar: { fine: "افتح المشروع", bad: "الملف الجديد" },
          th: { fine: "เปิดโปรเจกต์นี้", bad: "สร้างโครงการใหม่" },
          ja: { fine: "このプロジェクトを開く", bad: "新規プロジェクト" },
          ko: { fine: "프로젝트를 열기", bad: "새 프로젝트" },
        },
      ),
    ).toEqual([
      'locales/ar.json bad reads "ملف" where the termbase says "مشروع" (project)',
      'locales/th.json bad reads "โครงการ" where the termbase says "โปรเจกต์" (project)',
    ]);
  });
});

describe("a word ending in a star stands for its inflected forms (inner#2466)", () => {
  it("takes the approved word with any further letters, and not inside a longer word that starts otherwise", () => {
    const en = { bare: "Project", genitive: "Project settings", capital: "Project is saved", prefixed: "Design a project", sub: "Project part" };
    expect(
      lowered([{ id: "project", en: "\\bproject\\b", approved: { ru: "проект*", uk: "проєкт*", de: "Projekt*" }, forbidden: {} }], {
        en,
        ru: { bare: "проект", genitive: "Настройки проекта", capital: "Проектом", prefixed: "Спроектировать", sub: "Субпроект" },
        uk: { bare: "проєкт", genitive: "Налаштування проєкту", capital: "Проєктом", prefixed: "Спроєктувати", sub: "Субпроєкт" },
        de: { bare: "Projekt", genitive: "Einstellungen des Projekts", capital: "PROJEKTE", prefixed: "Teilprojekt", sub: "Unterprojekte" },
      }),
    ).toEqual(
      [["ru", "проект"], ["uk", "проєкт"], ["de", "projekt"]].flatMap(([language, word]) =>
        ["prefixed", "sub"].map((key) => `locales/${language}.json ${key} names project without "${word}"`),
      ),
    );
  });

  it("finds a forbidden word in its inflected forms and quotes the approved word without the star", () => {
    expect(
      lowered([{ id: "task", en: "\\btask\\b", approved: { ru: "задач*" }, forbidden: { ru: ["заказ*"] } }], {
        en: { inflected: "Task list", bare: "Task", fine: "Task, tell", exact: "Tasks: task" },
        ru: { inflected: "Список заказа", bare: "Заказ", fine: "Задача: перезаказать", exact: "Задачи" },
      }).map((one) => one.replace(/reads "[^"]*"/, "reads a forbidden word")),
    ).toEqual([
      'locales/ru.json inflected reads a forbidden word where the termbase says "задач" (task)',
      'locales/ru.json bare reads a forbidden word where the termbase says "задач" (task)',
    ]);
  });

  it("takes an accepted form and a compound with a star, and reports a compound with a star no text uses", () => {
    expect(
      lowered(
        [
          {
            id: "layer",
            en: "\\blayers?\\b",
            approved: { ru: "слой" },
            accepted: { ru: ["сло*"] },
            forbidden: { ru: ["маск*"] },
            compounds: { ru: ["маска слоя*", "подлож*", "плёнк*"] },
          },
        ],
        {
          en: { accepted: "Layers", compound: "Layer mask", backing: "Backing layer", inside: "Layer film", missing: "Layer" },
          ru: { accepted: "Слоями", compound: "Маска слоя", backing: "Подложку", inside: "Слой фотоплёнки", missing: "Наслоение" },
        },
      ).map((one) => one.replaceAll("*", "")),
    ).toEqual(['locales/ru.json missing names layer without "слой"', `${TERMBASE} layer keeps "плёнк" in ru, which no text it applies to uses`]);
  });

  it("keeps a starred longer word of another concept apart from this one's, and a forbidden word inside the approved phrase", () => {
    expect(
      lowered(
        [
          { id: "frame", en: "\\bframe\\b", approved: { ru: "кадр*" }, forbidden: {} },
          { id: "end-frame", en: "\\bfinal\\b", approved: { ru: "последний кадр*" }, forbidden: { ru: ["кадр*"] } },
        ],
        {
          en: { other: "Frame rate", own: "Frame", fine: "Final", bad: "Final one" },
          ru: { other: "Последний кадр", own: "Кадра", fine: "Последний кадр", bad: "Кадром" },
        },
      ).map((one) => one.replace(/reads "[^"]*"/, "reads a forbidden word")),
    ).toEqual(['locales/ru.json other names frame without "кадр"', 'locales/ru.json bad reads a forbidden word where the termbase says "последний кадр" (end-frame)']);
  });

  it("takes a star at the end of any word of a phrase", () => {
    expect(
      lowered([{ id: "end-frame", en: "\\bend frame\\b", approved: { ru: "конечный кадр" }, accepted: { ru: ["последн* кадр*"] }, forbidden: {} }], {
        en: { inflected: "With the end frame", bare: "End frame", half: "End frame only", inside: "End frame off" },
        ru: { inflected: "С последним кадром", bare: "Последний кадр", half: "Только последним", inside: "Последним закадром" },
      }),
    ).toEqual(["half", "inside"].map((key) => `locales/ru.json ${key} names end-frame without "конечный кадр"`));
  });

  it("ignores the dotted and dotless I in a starred word too", () => {
    expect(
      lowered([{ id: "cancel", en: "\\bcancel\\b", approved: { tr: "iptal*" }, forbidden: {} }], {
        en: { plural: "Cancel all", capitals: "CANCEL", missing: "Cancel" },
        tr: { plural: "İptaller", capitals: "İPTALİ", missing: "Kapat" },
      }),
    ).toEqual(['locales/tr.json missing names cancel without "iptal"']);
  });
});

describe("the termbase names every concept in every language that ships (inner#2466)", () => {
  it("reports each entry without an approved word in a language that has a root catalog, once, and asks none of a language without one", () => {
    const context = fakeContext({
      [TERMBASE]: JSON.stringify([
        { id: "credits", en: "\\bcredits\\b", approved: { de: "Credits", "zh-CN": "积分" }, forbidden: {} },
        { id: "save", en: "\\bsave\\b", approved: { de: "" }, forbidden: {} },
      ]),
      "config/models/image/models.yaml": "models: []",
      "locales/en.json": JSON.stringify({ a: "Credits", b: "Save", c: "Save it" }),
      "locales/de.json": JSON.stringify({ a: "Credits", b: "Speichern", c: "Speichern" }),
      "locales/zh-CN.json": JSON.stringify({ a: "积分", b: "保存", c: "保存" }),
      "locales/model-catalog/fr.json": JSON.stringify({ values: { High: "Élevé" } }),
    });
    const found = translatedCatalogUsesTheTermbase.run(context).map(({ file, message }) => [file, /\b(?:credits|save)\b/.exec(message)?.[0], /(?<![\w-])(?:de|fr|ja|zh-CN)(?![\w-])/.exec(message)?.[0]]);
    expect(found.sort()).toEqual([
      [TERMBASE, "save", "de"],
      [TERMBASE, "save", "zh-CN"],
    ]);
  });
});
