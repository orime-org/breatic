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
  ["ja", new Map([["ビューア", "閲覧者"], ["ビューワー", "閲覧者"], ["作業面", "スペース"], ["ハンドル", "スラッグ"]])],
  ["ko", new Map([["핸들", "슬러그"], ["작성자", "생성자"]])],
]);

/**
 * English words a translated catalog may keep, compared case-sensitively:
 * the brand, model and vendor names, file formats, keys and units. A word
 * with a digit in it (4K, MP4, v3.0) is always kept, and so is a single letter.
 */
export const KEPT_ENGLISH_WORDS: ReadonlySet<string> = new Set([
  "breatic", "Breatic",
  "HDR", "SDR",
  "PNG", "JPEG", "JPG", "WebP", "GIF", "SVG", "MP3", "WAV", "MOV", "WebM", "GLB", "GLTF", "OBJ", "ZIP", "PDF", "CSV", "JSON", "HTML", "URL",
  "KB", "MB", "GB", "KiB", "MiB", "GiB", "px", "ms", "fps",
  "Ctrl", "Cmd", "Shift", "Alt", "Option", "Enter", "Esc", "Tab", "Delete", "Backspace",
  "Nano", "Banana", "Pro",
]);
