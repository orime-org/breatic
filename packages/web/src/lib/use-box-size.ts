// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * An element's laid-out size, followed as it resizes.
 * @param el - The element.
 * @returns Its size, or null before it is laid out.
 * @throws {never} Never.
 */
export function useBoxSize(el: HTMLElement | null): { width: number; height: number } | null {
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);
  React.useEffect(() => {
    if (el === null) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setSize((held) => (held !== null && held.width === width && held.height === height ? held : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}
