// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { getLocale } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';
import { ensureTemplateStyleMessages } from '@web/spaces/canvas/generate/template-style-messages';

/** Whether the style words of the current locale are in yet (inner#1817). */
export type StyleWordsState = 'loading' | 'ready' | 'failed';

/**
 * Whether the template style words of the user's locale are in, fetching them
 * while `active`: for the template menu once it opens, for a prompt's style
 * thumbnails while any is shown (inner#2196). A component reading it draws
 * again when they arrive, which is how the names they hold reach the screen.
 * @param active - Whether the words are needed now.
 * @returns Their state in the current locale.
 */
export function useTemplateStyleWords(active: boolean): StyleWordsState {
  useTranslation();
  const locale = getLocale();
  const [known, setKnown] = React.useState<Readonly<Record<string, boolean>>>({});
  React.useEffect(() => {
    if (!active) return undefined;
    let live = true;
    void ensureTemplateStyleMessages(locale).then((ok) => {
      if (live) setKnown((prev) => ({ ...prev, [locale]: ok }));
    });
    return () => {
      live = false;
    };
  }, [active, locale]);
  const here = known[locale];
  return here === undefined ? 'loading' : here ? 'ready' : 'failed';
}
