// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A file size on the page is written in the interface language (inner#2466). */

import { setLocale } from '@breatic/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { formatBytes } from '@web/lib/format-bytes';

afterEach(() => { setLocale('en'); });

describe('formatBytes on the page', () => {
  it.each([
    ['en', '38.4 GiB'], ['zh-CN', '38.4 GiB'], ['de', '38,4 GiB'], ['fr', '38,4 GiB'],
    // In one piece in an Arabic sentence, which would otherwise draw `GiB 38.4`.
    ['ar', '\u206838.4 GiB\u2069'],
  ])('follows the interface language %s', (locale, size) => {
    setLocale(locale);
    expect(formatBytes(41_231_686_041)).toBe(size);
  });
});
