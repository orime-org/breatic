// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * Counts the writes to a selection made by anyone but its frame. The frame records each value it writes; a stored value
 * that is not one of them came from elsewhere (Cancel, a ratio item, the panel, a reset), and a new count tells the frame
 * to drop the gesture it holds.
 * @param stored - The selection as the store holds it now.
 * @returns The count, and the function the frame writes through.
 * @throws {never} Never.
 */
export function useWrittenElsewhere<T>(stored: T): { count: number; wrote: (value: T) => void } {
  const ours = React.useRef<T>(stored);
  const seen = React.useRef<T>(stored);
  const count = React.useRef(0);
  if (stored !== seen.current) {
    if (stored !== ours.current) count.current += 1;
    seen.current = stored;
  }
  const wrote = React.useCallback((value: T): void => {
    ours.current = value;
  }, []);
  return { count: count.current, wrote };
}
