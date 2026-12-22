// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Second names for a glossary term, per catalog language (inner#2384): each
 * maps to the one name the glossary gives that term in that language. The
 * glossary itself is the design for inner#2384; one concept has one name on
 * screen, so any other name is reported.
 */
export const GLOSSARY_SYNONYMS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ["zh-CN", new Map([["拥有者", "所有者"], ["观察者", "查看者"], ["工作面", "空间"], ["网址标识", "网址名"]])],
  ["zh-TW", new Map([["觀察者", "檢視者"], ["工作面", "空間"], ["網址標識", "網址名稱"], ["創建者", "建立者"]])],
  ["ja", new Map([["ビューア", "閲覧者"], ["ビューワー", "閲覧者"], ["作業面", "スペース"], ["ハンドル", "スラッグ"], ["終了フレーム", "最後のフレーム"]])],
  ["ko", new Map([["핸들", "슬러그"], ["작성자", "생성자"], ["끝 프레임", "마지막 프레임"]])],
]);

/**
 * Multi-word names a translated catalog keeps whole: a model or a standard
 * named the same in every language, and the slug examples, which a slug's
 * rules keep in lower-case Latin letters, and the lyric section tag a lyrics
 * hint shows, which the music model reads in English. A name is listed here only when one
 * of its words is not kept on its own (Pro is also a membership tier, which is
 * translated).
 */
export const KEPT_ENGLISH_PHRASES: readonly string[] = ["Nano Banana Pro", "your-slug", "my-studio", "Global Privacy Control", "E = mc^2", "[Verse]"];

/**
 * Words one language keeps that are not kept everywhere (inner#2466): loan
 * words it writes as English does and, in a language written in Latin
 * letters, words of its own that are spelled the same. Compared in any case;
 * a word none of that language's texts uses is reported.
 */
export const KEPT_SAME_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {};

/**
 * English words a translated catalog may keep, compared case-sensitively:
 * brand and software names, abbreviations a CJK screen writes in Latin
 * letters, file formats, keys, units and loanwords those screens use as is.
 * A word with a digit in it (4K, MP4, v3.0) is always kept, and so is a
 * single letter.
 */
export const KEPT_ENGLISH_WORDS: ReadonlySet<string> = new Set([
  "breatic", "Breatic", "Google", "OpenRouter", "Spotify", "YouTube", "EBU", "ATSC", "OpenAI", "HappyWan", "Suno", "Prime", "Finder", "Word", "Markdown", "LaTeX",
  "AI", "API", "SSO", "HDR", "SDR", "PBR", "UV", "MV", "DV", "POV", "BGM", "TV", "OK", "SNS", "EC", "SF", "OP", "DEV",
  "PNG", "JPEG", "JPG", "WebP", "GIF", "SVG", "MP3", "WAV", "MOV", "WebM", "GLB", "GLTF", "glTF", "OBJ", "ZIP", "zip", "PDF", "CSV", "JSON", "HTML", "URL", "TXT", "docx", "bin",
  "KB", "MB", "GB", "KiB", "MiB", "GiB", "px", "ms", "fps", "dB", "dBTP", "LUFS",
  "Ctrl", "Cmd", "Shift", "Alt", "Option", "Enter", "Esc", "Tab", "Delete", "Backspace",
  "logo", "Logo", "vlog", "App", "Cookie", "cookie", "Podcast", "um",
]);
