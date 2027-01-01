// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One part of a page whose code is fetched when it first draws (inner#2214).
 * A bare `React.lazy` throws when that fetch fails (a tab left open across a
 * deploy, a dropped connection), and takes the whole page or Space down with
 * it; a part only gives up its own place.
 */

import { captureException } from '@sentry/react';
import * as React from 'react';

/**
 * A lazy part that stands a replacement in its place when its code cannot be
 * fetched, and reports why.
 * @param part - Its name in the report.
 * @param load - Fetches its code.
 * @param Unavailable - What stands in its place; takes the part's own props.
 * @returns The part, to draw inside a `React.Suspense`.
 */
export function lazyPart<Props extends object>(
  part: string,
  load: () => Promise<{ default: React.ComponentType<Props> }>,
  Unavailable: React.ComponentType<Props>,
): React.LazyExoticComponent<React.ComponentType<Props>> {
  return React.lazy(() =>
    load().catch((err: unknown) => {
      captureException(err, { tags: { error_boundary: 'part-chunk', part } });
      return { default: Unavailable };
    }),
  );
}
