// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Seconds written with the interface language's own unit, and that unit alone (inner#2466). */

import { describe, expect, it } from 'vitest';
import { setLocale } from '@breatic/shared';

import { secondsText, secondsUnit } from '@web/lib/seconds-text';

describe('seconds in the interface language', () => {
  it.each([
    ['en', '1.5 s', 's'],
    ['zh-CN', '1.5 秒', '秒'],
    ['ru', '1.5\u00a0с', 'с'],
    ['tr', '1.5\u00a0sn', 'sn'],
    ['th', '1.5 วินาที', 'วินาที'],
    ['ko', '1.5초', '초'],
    // The number and its unit stay together in a right-to-left line; the unit alone needs nothing around it.
    ['ar', '\u20681.5 ث\u2069', 'ث'],
  ])('%s writes a number it is given as %j, with the unit %j', (locale, text, unit) => {
    setLocale(locale);
    expect([secondsText('1.5'), secondsUnit()]).toEqual([text, unit]);
  });
});
