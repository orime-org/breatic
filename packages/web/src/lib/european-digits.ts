// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The digits of an Arabic, a Persian and a Thai keyboard, each ten in a row. */
const DIGITS = /[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/g;

/** What a sign-up code box takes: European digits and the ones {@link europeanDigits} reads. */
export const ANY_DIGITS = '^[0-9\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]*$';

/**
 * Text with the digits of an Arabic, a Persian or a Thai keyboard as 0 to 9,
 * the Arabic decimal mark as a point and its percent sign as %, character for character.
 * @param text - The typed text.
 * @returns It.
 */
export function europeanDigits(text: string): string {
  return text
    .replace(DIGITS, (digit) => {
      const code = digit.charCodeAt(0);
      return String(code - (code >= 0xe50 ? 0xe50 : code >= 0x6f0 ? 0x6f0 : 0x660));
    })
    .replace(/\u066b/g, '.')
    .replace(/\u066a/g, '%');
}
