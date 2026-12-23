// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Rendering a byte count for a user.
 *
 * The membership ceilings are configured in bytes (base is 5368709120) and
 * nobody reads that, and every value in that file was written as a whole
 * number of GiB or TiB — so showing one means putting it back into the unit
 * somebody wrote it in. The canvas shows a file's size against the understand
 * ceiling the same way.
 */

import { describe, it, expect } from 'vitest';

import { formatBytes } from "@shared/format-bytes.js";

describe('formatBytes', () => {
  it('把配置里的字节还原成写它时用的单位', () => {
    // 这四个值就是 config/membership.yaml 里四档的 storage_bytes。
    expect(formatBytes(5 * 1024 ** 3, 'en')).toBe('5 GiB');
    expect(formatBytes(200 * 1024 ** 3, 'en')).toBe('200 GiB');
    expect(formatBytes(500 * 1024 ** 3, 'en')).toBe('500 GiB');
    expect(formatBytes(100 * 1024 ** 4, 'en')).toBe('100 TiB');
  });

  it('用量不是整数时保留一位小数', () => {
    // 用量是真实累加出来的，不会正好落在整数上。
    expect(formatBytes(38.4 * 1024 ** 3, 'en')).toBe('38.4 GiB');
    expect(formatBytes(1536 * 1024 ** 2, 'en')).toBe('1.5 GiB');
  });

  it('小于一个单位时降一级，不显示 0.0', () => {
    expect(formatBytes(512 * 1024 ** 2, 'en')).toBe('512 MiB');
    expect(formatBytes(4096, 'en')).toBe('4 KiB');
  });

  it('零字节显示成 0 B，不是空的也不是 0 GiB', () => {
    // 一个刚建号、什么都没传过的账号会看到这个数。
    expect(formatBytes(0, 'en')).toBe('0 B');
  });
});

describe('formatBytes 的单位边界', () => {
  it('舍入到 1024 时进位到下一个单位，不写出 1024 KiB 这种单位', () => {
    // 函数承诺的是「让数值大于一的最大那个单位」。1048575 字节按 KiB 算是
    // 1023.999，四舍五入成 1024 —— 那个数在这个单位上不存在，它就是 1 MiB。
    expect(formatBytes(1024 ** 2 - 1, 'en')).toBe('1 MiB');
    expect(formatBytes(1024 ** 3 - 1, 'en')).toBe('1 GiB');
    expect(formatBytes(1024 ** 4 - 1, 'en')).toBe('1 TiB');
  });

  it('进位之后仍然停在最大的那个单位上', () => {
    // PiB 是这套单位的顶，再大也不该往上找。
    expect(formatBytes(1024 ** 5 * 2048, 'en')).toBe('2048 PiB');
  });

  it('没到进位线的值照旧', () => {
    expect(formatBytes(1023 * 1024, 'en')).toBe('1023 KiB');
    expect(formatBytes(1024 ** 3, 'en')).toBe('1 GiB');
  });
});

// inner#2466: the credits beside a size already follow the language, so the size does too.
describe('formatBytes in the language it is read in', () => {
  it.each([
    ['en', '38.4 GiB'],
    ['zh-CN', '38.4 GiB'],
    ['ja', '38.4 GiB'],
    ['th', '38.4 GiB'],
    ['de', '38,4 GiB'],
    ['fr', '38,4 GiB'],
    ['es', '38,4 GiB'],
    ['pt-BR', '38,4 GiB'],
    ['ru', '38,4 GiB'],
    ['uk', '38,4 GiB'],
    ['tr', '38,4 GiB'],
  ])('writes the fraction with the decimal mark of %s', (locale, text) => {
    expect(formatBytes(41_231_686_041, locale)).toBe(text);
  });

  it.each(['en', 'de', 'fr', 'tr'])('keeps a whole size whole in %s, and never groups its digits', (locale) => {
    expect(formatBytes(200 * 1024 ** 3, locale)).toBe('200 GiB');
    expect(formatBytes(1023 * 1024, locale)).toBe('1023 KiB');
    expect(formatBytes(1024 ** 5 * 2048, locale)).toBe('2048 PiB');
    expect(formatBytes(1024 ** 2 - 1, locale)).toBe('1 MiB');
  });

  it('keeps the number and its unit in one piece inside an Arabic line', () => {
    expect(formatBytes(41_231_686_041, 'ar')).toBe('\u206838.4 GiB\u2069');
    expect(formatBytes(0, 'ar')).toBe('\u20680 B\u2069');
  });
});
