// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getLocale, isolate, t } from '@breatic/shared';

/** The message that writes a number of seconds with its unit. */
const KEY = 'timeline.webAnimation.durationShort';

/**
 * A number of seconds with the interface language's unit, kept in one piece.
 * @param written - The number as that language writes it.
 * @returns The text.
 */
export function secondsText(written: string): string {
  return isolate(t(KEY, { seconds: written }), getLocale());
}

/**
 * The unit alone, as it stands beside a number box.
 * @returns The unit.
 */
export function secondsUnit(): string {
  return t(KEY, { seconds: '' }).trim();
}
