// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { diffWords, type Change } from 'diff';
import * as React from 'react';

import { getLocale } from '@breatic/shared';

/**
 * How long the word-by-word comparison may run on the page's thread. Two
 * passages that share almost nothing (a table translated whole) take seconds
 * to compare, and past this the card shows the whole passage out and the
 * whole rewrite in.
 */
const DIFF_TIMEOUT_MS = 100;

/**
 * Two texts compared word by word, in the user's language's idea of a word;
 * a comparison that runs out of time shows the whole of each side.
 * @param before - The words as they were.
 * @param after - The words as they become.
 * @returns The runs, kept, removed and added.
 */
function wordChanges(before: string, after: string): Change[] {
  const intlSegmenter = new Intl.Segmenter(getLocale(), { granularity: 'word' });
  return diffWords(before, after, { intlSegmenter, timeout: DIFF_TIMEOUT_MS }) ?? [
    { value: before, removed: true, added: false, count: 0 },
    { value: after, added: true, removed: false, count: 0 },
  ];
}

interface WordDiffProps {
  /** The words as they were. */
  before: string;
  /** The words as they become. */
  after: string;
  /** What the removed and added runs' test ids start with. */
  testIdPrefix: string;
}

/**
 * A changed run with the white space at its two ends left outside its mark, so the mark hugs the words that changed;
 * a run of white space alone is marked whole.
 * @param root0 - The props.
 * @param root0.value - The run.
 * @param root0.children - Draws the mark around the words.
 * @returns The run.
 */
function Marked({ value, children }: { value: string; children: (words: string) => React.ReactNode }): React.JSX.Element {
  const [, lead = '', words = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(value) ?? [];
  if (words === '') return <>{children(value)}</>;
  return <>{lead}{children(words)}{trail}</>;
}

/**
 * Words compared, the removed ones struck through on red and the added ones
 * on green, the rest as they were: what a proposal card shows of a rewrite.
 * @param root0 - The component props.
 * @param root0.before - The words as they were.
 * @param root0.after - The words as they become.
 * @param root0.testIdPrefix - What the runs' test ids start with.
 * @returns The words.
 */
export const WordDiff = React.memo(function WordDiff({ before, after, testIdPrefix }: WordDiffProps): React.JSX.Element {
  // Compared once per pair of texts: a comparison may take up to DIFF_TIMEOUT_MS on the page's thread.
  const changes = React.useMemo(() => wordChanges(before, after), [before, after]);
  return (
    <div dir='auto' className='[unicode-bidi:plaintext] whitespace-pre-wrap rounded-chrome border border-border px-2 py-1.5 text-xs text-foreground'>
      {changes.map((part, i) =>
        part.removed ? (
          <Marked key={i} value={part.value}>
            {(words) => <del data-testid={`${testIdPrefix}-removed`} className='rounded-content-xs bg-status-error-bg line-through'>{words}</del>}
          </Marked>
        ) : part.added ? (
          <Marked key={i} value={part.value}>
            {(words) => <ins data-testid={`${testIdPrefix}-added`} className='rounded-content-xs bg-status-success-bg no-underline'>{words}</ins>}
          </Marked>
        ) : (
          <span key={i}>{part.value}</span>
        ),
      )}
    </div>
  );
});
