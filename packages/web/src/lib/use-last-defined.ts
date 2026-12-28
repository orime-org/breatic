// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * The value, or the last one there was. A query drops its data when the read
 * for a new key fails, `keepPreviousData` or not; what was on screen before
 * stays there with this.
 * @param value - The value now, undefined while there is none.
 * @returns It, or the last one that was not undefined.
 */
export function useLastDefined<T>(value: T | undefined): T | undefined {
  const [last, setLast] = React.useState(value);
  if (value !== undefined && value !== last) setLast(value);
  return value ?? last;
}
