// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The font set `scripts/web-animation-fonts.mjs` lays out is the one the runner embeds and the check accepts, so
 * text in each product locale must find its glyphs in it; a glyph missing from the set falls back to a system font
 * and the package check refuses it.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WEB_ANIMATION_FONT_FAMILIES } from "../web-animation-package.js";

interface Face {
  family: string;
  unicodeRange: string;
}

const SCRIPT = resolve(__dirname, "../../scripts/web-animation-fonts.mjs");
let out = "";
let faces: Face[] = [];
let versions: string[] = [];

/**
 * The faces of one laid-out version.
 * @param version - Its directory name.
 * @returns Its faces.
 */
function facesOf(version: string): Face[] {
  return JSON.parse(readFileSync(join(out, version, "faces.json"), "utf8")) as Face[];
}

/**
 * Whether one CSS unicode-range value covers a code point.
 * @param range - A comma-separated unicode-range value.
 * @param codePoint - The code point.
 * @returns Whether some part of the range holds it.
 */
function rangeCovers(range: string, codePoint: number): boolean {
  return range.split(",").some((part) => {
    const body = part.trim().replace(/^U\+/i, "");
    const [low, high] = body.includes("-")
      ? body.split("-").map((hex) => Number.parseInt(hex, 16))
      : [Number.parseInt(body.replace(/\?/g, "0"), 16), Number.parseInt(body.replace(/\?/g, "F"), 16)];
    return codePoint >= low! && codePoint <= high!;
  });
}

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), "web-animation-fonts-"));
  execFileSync(process.execPath, [SCRIPT, out]);
  versions = readdirSync(out).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  faces = facesOf(versions.at(-1)!);
});

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe("the laid-out font set", () => {
  it("lays out faces of exactly the families the check accepts", () => {
    expect([...new Set(faces.map((face) => face.family))].sort()).toEqual([...WEB_ANIMATION_FONT_FAMILIES].sort());
  });

  it.each(["안녕하세요 반갑습니다", "제품 소개 영상"])("covers every Hangul syllable of %s", (text) => {
    const missing = [...text.replace(/\s/g, "")].filter(
      (char) => !faces.some((face) => rangeCovers(face.unicodeRange, char.codePointAt(0)!)),
    );
    expect(missing).toEqual([]);
  });

  it.each(["進捗管理 元気溌剌 蝋燭 鰯", "日本語の製品紹介動画"])("covers every Japanese character of %s", (text) => {
    const missing = [...text.replace(/\s/g, "")].filter(
      (char) => !faces.some((face) => rangeCovers(face.unicodeRange, char.codePointAt(0)!)),
    );
    expect(missing).toEqual([]);
  });

  it.each(["女媧 老嫗 慍怒 憤懣 臺灣", "產品介紹影片"])("covers every Traditional Chinese character of %s", (text) => {
    const missing = [...text.replace(/\s/g, "")].filter(
      (char) => !faces.some((face) => rangeCovers(face.unicodeRange, char.codePointAt(0)!)),
    );
    expect(missing).toEqual([]);
  });

  // The interface ships in both (inner#2466), so a request comes in both and the page must be drawn in both.
  it.each([
    ["Noto Sans Thai", "แอนิเมชันเปิดเรื่อง น้ำผึ้ง ๒๕๖๙"],
    ["Noto Sans Arabic", "مقدمة الفيلم القصير، ٢٠٢٦؟"],
  ])("covers in %s every character of %s", (family, text) => {
    const missing = [...text.replace(/\s/g, "")].filter(
      (char) => !faces.some((face) => face.family === family && rangeCovers(face.unicodeRange, char.codePointAt(0)!)),
    );
    expect(missing).toEqual([]);
  });
});

describe("the earlier font sets", () => {
  it.each([
    ["v1", ["Noto Sans SC", "Noto Serif SC", "Inter"]],
    ["v2", ["Noto Sans SC", "Noto Serif SC", "Inter", "Noto Sans KR"]],
    ["v3", ["Noto Sans SC", "Noto Serif SC", "Inter", "Noto Sans KR", "Noto Sans JP", "Noto Sans TC"]],
  ])("lays out %s as it was released, so a result packed with it can still be modified and exported", (version, families) => {
    expect(versions).toContain(version);
    expect(facesOf(version)).toEqual(faces.filter((face) => families.includes(face.family)));
  });
});
