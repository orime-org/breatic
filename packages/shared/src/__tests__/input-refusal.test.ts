// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #1521: a run no upstream takes is explained in the user's language, naming the limit it broke when the refusal says
 * which, in one sentence the panels, the server and the worker all show.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { inputRefusalText } from "@shared/input-refusal.js";
import type { MediaLimit } from "@shared/media-limits.js";
import { resetLocales, setLocale, setLocaleMessages, setLocaleResolver } from "@shared/i18n/index.js";
import { INTERFACE_LOCALE_CODES } from "@shared/i18n/interface-locales.js";

const LOCALES = INTERFACE_LOCALE_CODES;

/**
 * One shipped catalog.
 * @param code - The locale.
 * @returns Its messages.
 */
const catalog = (code: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(__dirname, "../../../../locales", `${code}.json`), "utf8")) as Record<string, unknown>;

afterEach(() => {
  resetLocales();
  setLocale("en");
});

describe("inputRefusalText", () => {
  const model = "Gemini 3.8 Flash TTS";

  it("names the limit a count broke, of which field, whole, per line or per item", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "characters", max: 8000 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 8,000 characters in the text.");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "characters", min: 3 } }, model))
      .toBe("Gemini 3.8 Flash TTS needs at least 3 characters in the text.");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "characters", max: 8000, per: "line" } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 8,000 characters in each line of the text.");
    expect(inputRefusalText({ reason: "r", limit: { field: "lyrics", measure: "characters", max: 512, per: "item" } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 512 characters in each of the lyrics.");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "lines", max: 100 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 100 lines in the text.");
    expect(inputRefusalText({ reason: "r", limit: { field: "negative_prompt", measure: "characters", max: 255 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 255 characters in the negative prompt.");
    expect(inputRefusalText({ reason: "r", limit: { field: "lyrics", measure: "characters", max: 5000 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 5,000 characters in the lyrics.");
    // inner#2370: Suno's style tags are a box of their own.
    expect(inputRefusalText({ reason: "r", limit: { field: "style", measure: "characters", max: 1000 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 1,000 characters in the style.");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "chinese_characters", max: 2500 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 2,500 Chinese characters in the text.");
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "bytes", max: 4000 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 4,000 bytes in the text (a Chinese, Japanese or Korean character counts as 3, an English letter as 1).");
  });

  it("names a media param's length per call in seconds, of its video or its audio (inner#1306 §11.5)", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    expect(inputRefusalText({ reason: "r", limit: { field: "video", measure: "seconds", max: 60 } }, "Bria")).toBe("Bria takes at most 60 seconds of the video per call.");
    expect(inputRefusalText({ reason: "r", limit: { field: "videos", measure: "seconds", max: 15 } }, "Bria")).toBe("Bria takes at most 15 seconds of the video per call.");
    expect(inputRefusalText({ reason: "r", limit: { field: "reference_audios", measure: "seconds", min: 1 } }, "Bria")).toBe("Bria needs at least 1 second of the audio per call.");
  });

  it("says a setting relaxed moderation does not take is its limit, by the setting's name on the panel (inner#2496)", () => {
    const said = (code: string, relaxed: string): string => {
      resetLocales();
      setLocaleMessages(code, catalog(code));
      setLocale(code);
      return inputRefusalText({ reason: "r", relaxed }, "Kling 4.0");
    };
    expect(said("zh-CN", "resolution")).toBe("开着宽松审核时，Kling 4.0 不支持现在的分辨率设置。请修改它，或关掉宽松审核。");
    expect(said("en", "resolution")).toBe("With Relaxed Moderation on, Kling 4.0 doesn’t support the current Resolution setting. Change it, or turn off Relaxed Moderation.");
    for (const [field, name] of [["aspect_ratio", "比例"], ["dynamic_range", "动态范围"], ["end_image", "尾帧"], ["videos", "视频"], ["audios", "音频"], ["references", "参考"]] as const) {
      expect(said("zh-CN", field)).toBe(`开着宽松审核时，Kling 4.0 不支持现在的${name}设置。请修改它，或关掉宽松审核。`);
    }
    for (const code of LOCALES) {
      const words = (catalog(code) as { canvas: { generatePanel: { param: Record<string, string> } } }).canvas.generatePanel.param;
      expect(said(code, "resolution"), code).toContain(words.resolution);
      expect(said(code, "resolution"), code).not.toMatch(/server\.|canvas\.|[{}]/);
    }
  });

  it("states the count, not the setting, when relaxed moderation lowers a limit (inner#2512)", () => {
    for (const code of LOCALES) {
      resetLocales();
      setLocaleMessages(code, catalog(code));
      setLocale(code);
      const limit = { field: "prompt", measure: "characters", max: 8000 } as const;
      const said = inputRefusalText({ reason: "r", limit, relaxed: "prompt" }, "MAGI-2");
      expect(said, code).toBe(inputRefusalText({ reason: "r", limit }, "MAGI-2"));
      expect(said, code).toMatch(/8\D?000/);
      expect(said, code).not.toMatch(/server\.|canvas\.|[{}]/);
    }
  });

  it("calls the recording whose voice a model changes by its name on the panel, beside the voice sample (inner#2478)", () => {
    const refusal = { reason: "r", limit: { field: "source_audio", measure: "seconds", max: 40 } } as const;
    for (const [code, sentence] of [
      ["en", "Chatterbox takes at most 40 seconds of the recording per call."],
      ["zh-CN", "Chatterbox 每次调用的原录音最长 40 秒。"],
      ["zh-TW", "Chatterbox 每次呼叫的原錄音最長 40 秒。"],
      ["ja", "Chatterbox の元の録音は 1 回の呼び出しあたり最大 40 秒です。"],
      ["ko", "Chatterbox의 원본 녹음은(는) 호출당 최대 40초입니다."],
    ] as const) {
      resetLocales();
      setLocaleMessages(code, catalog(code));
      setLocale(code);
      expect(inputRefusalText(refusal, "Chatterbox"), code).toBe(sentence);
    }
  });

  it("gives a refusal no count explains, or a count of a kind it has no sentence for, the general sentence", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    const general = "Gemini 3.8 Flash TTS can’t take this run as set up. Change the settings or pick another model.";
    expect(inputRefusalText({ reason: "WaveSpeed refuses this" }, model)).toBe(general);
    expect(inputRefusalText({ param: "resolution", value: "4k" }, model)).toBe(general);
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "lines", min: 2 } }, model)).toBe(general);
  });

  it("calls a field it has no name for the text", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    expect(inputRefusalText({ reason: "r", limit: { field: "caption", measure: "characters", max: 10 } }, model))
      .toBe("Gemini 3.8 Flash TTS takes at most 10 characters in the text.");
  });

  it("has every sentence and field name in every shipped language", () => {
    for (const code of LOCALES) {
      resetLocales();
      setLocaleMessages(code, catalog(code));
      setLocale(code);
      for (const refusal of [
        { reason: "r", limit: { field: "prompt", measure: "characters", max: 1 } },
        { reason: "r", limit: { field: "negative_prompt", measure: "characters", min: 1 } },
        { reason: "r", limit: { field: "lyrics", measure: "characters", max: 1, per: "line" } },
        { reason: "r", limit: { field: "lyrics", measure: "characters", max: 1, per: "item" } },
        { reason: "r", limit: { field: "prompt", measure: "lines", max: 1 } },
        { reason: "r", limit: { field: "prompt", measure: "chinese_characters", max: 1 } },
        { reason: "r", limit: { field: "prompt", measure: "bytes", max: 1 } },
        { reason: "r" },
      ] as const) {
        const text = inputRefusalText(refusal, model);
        expect(text, `${code}: ${JSON.stringify(refusal)}`).toContain(model);
        expect(text, `${code}: ${JSON.stringify(refusal)}`).not.toMatch(/server\.model/);
      }
    }
  });
});

describe("inputRefusalText for a file the model does not take (inner#2134)", () => {
  const model = "MiniMax H3";
  const said = (media: MediaLimit): string => inputRefusalText({ reason: "r", media }, model);
  const size = [240, 320] as const;
  /** The sentence with each size held on one line. */
  const tight = (text: string): string => text.replace(/(\d) × (?=\d)/g, "$1\u00a0×\u00a0").replace(/(\d) (?=MB)/g, "$1\u00a0");

  it("names the file, the model's limit and what the file is", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    expect(said({ field: "videos", name: "video", item: 2, measure: "bytes", max: 50_000_000, actual: { bytes: 82_000_000 } }))
      .toBe(tight("Video 2: MiniMax H3 takes files up to 50 MB. This one is 82 MB."));
    expect(said({ field: "videos", name: "video", measure: "format", containers: ["mp4", "mov"], actual: { mimeType: "video/webm" } }))
      .toBe("Video: MiniMax H3 takes only MP4 / MOV files. This one is WebM.");
    expect(said({ field: "image", name: "first_frame", measure: "side", min: 300, actual: { size } }))
      .toBe(tight("First frame: MiniMax H3 needs at least 300 pixels on each side. This one is 240 × 320."));
    expect(said({ field: "end_image", name: "end_frame", measure: "side", max: 100, actual: { size } }))
      .toBe(tight("End frame: MiniMax H3 takes at most 100 pixels on each side. This one is 240 × 320."));
    expect(said({ field: "style_images", name: "style", item: 1, measure: "ratio", max: 2.5, actual: { size } }))
      .toBe(tight("Style picture 1: MiniMax H3 takes a long side up to 2.5 times the short side. This one is 240 × 320."));
    expect(said({ field: "reference_images", name: "reference", item: 2, measure: "ratio", max: 2.5, actual: { size } }))
      .toBe(tight("Reference picture 2: MiniMax H3 takes a long side up to 2.5 times the short side. This one is 240 × 320."));
    expect(said({ field: "images", name: "image", measure: "pixels", min: 262_144, actual: { size } }))
      .toBe(tight("Image: MiniMax H3 needs at least 262,144 pixels in all (width × height). This one is 240 × 320."));
    expect(said({ field: "videos", name: "video", measure: "pixels", max: 70_000, actual: { size } }))
      .toBe(tight("Video: MiniMax H3 takes at most 70,000 pixels in all (width × height). This one is 240 × 320."));
    expect(said({ field: "videos", name: "video", measure: "sizes", sizes: [[1280, 720], [720, 720]], actual: { size } }))
      .toBe(tight("Video: MiniMax H3 takes only these sizes: 1280 × 720 / 720 × 720. This one is 240 × 320."));
  });

  it("tells a song from a vocal, and calls a file by the name the user gave it", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    const media = { measure: "bytes", max: 1e6, actual: { bytes: 2e6 } } as const;
    expect(said({ field: "song", name: "song", ...media })).toMatch(/^Song: /);
    expect(said({ field: "vocal", name: "vocal", ...media })).toMatch(/^Vocals: /);
    expect(inputRefusalText({ reason: "r", media: { field: "videos", name: "video", item: 2, ...media } }, model, { file: "Dance take" })).toMatch(/^Dance take: /);
  });

  it("speaks of the tool, or of the way picked in it, where no model is shown", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    const media = { field: "reference_images", name: "reference", measure: "ratio", max: 16, actual: { size } } as const;
    expect(inputRefusalText({ reason: "r", media }, model, { by: "tool" }))
      .toBe(tight("Reference picture: This tool takes a long side up to 16 times the short side. This one is 240 × 320."));
    expect(inputRefusalText({ reason: "r", media }, model, { by: "way" })).toMatch(/^Reference picture: This way takes /);
    expect(inputRefusalText({ reason: "r", limit: { field: "prompt", measure: "characters", max: 5 } }, model, { by: "tool" })).toBe("This tool takes at most 5 characters in the text.");
    expect(inputRefusalText({ reason: "r" }, model, { by: "tool" })).toBe("This tool can’t take this run as set up. Change the settings.");
    expect(inputRefusalText({ reason: "r" }, model, { by: "way" })).toBe("This way can’t take this run as set up. Change the settings or pick another way.");
  });

  it("writes sizes the way the request's language does, whatever language the process is in", () => {
    setLocaleMessages("fr", catalog("fr"));
    setLocaleMessages("ar", catalog("ar"));
    setLocale("en");
    try {
      setLocaleResolver(() => "fr");
      expect(said({ field: "a", name: "audio", measure: "bytes", max: 15_500_000, actual: { bytes: 2e7 } })).toMatch(/15,5\sMo/);
      setLocaleResolver(() => "ar");
      expect(said({ field: "v", name: "video", measure: "ratio", max: 8, actual: { size } })).toMatch(/[\u2066\u2068]240\u00a0×\u00a0320\u2069/);
    } finally {
      setLocaleResolver(null);
    }
  });

  it.each([
    ["ru", { 2: "2 раза", 2.5: "2,5 раза", 4: "4 раза", 8: "8 раз", 16: "16 раз" }],
    ["uk", { 2: "2 рази", 2.5: "2,5 раза", 4: "4 рази", 8: "8 разів", 16: "16 разів" }],
    ["ar", { 2: "ضعفي", 2.5: "2.5 ضعف", 4: "4 أضعاف", 8: "8 أضعاف", 16: "16 ضعف" }],
  ])("counts how many times as long a side may be in %s", (code, forms) => {
    setLocaleMessages(code, catalog(code));
    setLocale(code);
    for (const [max, form] of Object.entries(forms)) {
      expect(said({ field: "v", name: "video", measure: "ratio", max: Number(max), actual: { size } })).toMatch(new RegExp(`${form.replace(".", "[.,٫]")}(?!\\p{L})`, "u"));
    }
  });

  it("never shows a file over the limit as the same size as the limit", () => {
    setLocaleMessages("en", catalog("en"));
    setLocale("en");
    expect(said({ field: "audios", name: "audio", measure: "bytes", max: 15_728_640, actual: { bytes: 15_728_641 } }))
      .toBe(tight("Audio: MiniMax H3 takes files up to 15.7 MB. This one is 15.8 MB."));
  });

  it("fills every sentence in every language", () => {
    const limits: MediaLimit[] = [
      { field: "a", name: "audio", item: 1, measure: "format", containers: ["mp3"], actual: { mimeType: "audio/mp4" } },
      { field: "a", name: "audio", measure: "bytes", max: 1e6, actual: { bytes: 2e6 } },
      ...(["side", "pixels"] as const).flatMap((measure): MediaLimit[] => [
        { field: "v", name: "video", measure, max: 300, actual: { size } },
        { field: "v", name: "video", measure, min: 300, actual: { size } },
      ]),
      { field: "v", name: "video", measure: "ratio", max: 2.5, actual: { size } },
      { field: "v", name: "video", measure: "sizes", sizes: [[1, 2]], actual: { size } },
    ];
    for (const code of LOCALES) {
      setLocaleMessages(code, catalog(code));
      setLocale(code);
      const sentences = limits.map(said);
      expect(new Set(sentences).size, code).toBe(limits.length);
      for (const sentence of sentences) expect(sentence, code).toMatch(/MiniMax H3/);
      for (const sentence of sentences) expect(sentence, code).not.toMatch(/[{}]|input_limit|undefined|NaN/);
      const text = [...(["characters", "lines", "chinese_characters", "bytes", "seconds"] as const).map((measure) => ({ measure, max: 5 })), { measure: "characters", min: 5 }, { measure: "seconds", min: 5 },
        { measure: "characters", max: 5, per: "line" }, { measure: "characters", max: 5, per: "item" }] as const;
      const refusals = [{ reason: "r" }, ...limits.map((media) => ({ reason: "r", media })), ...text.map((limit) => ({ reason: "r", limit: { field: "prompt", ...limit } }))];
      for (const refusal of refusals) {
        const [named, tool, way] = [{}, { by: "tool" }, { by: "way" }].map((shown) => inputRefusalText(refusal, model, shown as { by?: "tool" | "way" }));
        expect(new Set([named, tool, way]).size, `${code}: ${named}`).toBe(3);
        for (const sentence of [tool, way]) expect(sentence, code).not.toMatch(/MiniMax H3|[{}]|input_limit|undefined| {2}|^ | [:：,，]/);
      }
    }
  });
});
