// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * Runs when the page comes back from the back/forward cache, just as the user
 * left it, and not on an ordinary load.
 * @param onRestored - What to do; keep it stable.
 */
export function usePageRestored(onRestored: () => void): void {
  React.useEffect(() => {
    /**
     * Pass on a restore.
     * @param event - The page transition; `persisted` is true only on a restore.
     */
    const onPageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) onRestored();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [onRestored]);
}
