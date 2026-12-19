// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as React from 'react';

/**
 * Where the stored legal wording marks the clause it stresses.
 *
 * A purchase's consent sentence marks the clause the buyer most needs to see
 * with `**…**`. The credit consent is read in three places — its dialog, the
 * plain-text confirmation and the HTML one — and each renders the emphasis its
 * own way. Reaching a user untranslated, the markers are asterisks in the
 * middle of the sentence the buyer is agreeing to.
 */
const EMPHASIS = /\*\*(.+?)\*\*/g;

/**
 * The stored wording with its emphasis rendered.
 *
 * Split rather than set as markup: the sentence is ours, but putting any
 * string into the DOM as HTML is a habit this codebase does not keep.
 *
 * The weight is pinned. Preflight ships `strong { font-weight: bolder }`, and
 * `bolder` steps up from the inherited weight, so the same mark lands on a
 * different weight depending on what it sits inside — measured here as 900
 * under a 600 parent, while the repository's own scale stops at 700. The two
 * other renderers of this markup pin it the same way (`index.css`, for the
 * document body and the chat).
 * @param text - The stored wording, as the server hands it over.
 * @returns The words, with the stressed clause in `<strong>`.
 */
export function withEmphasis(text: string): React.ReactNode[] {
  return text.split(EMPHASIS).map((part, index) =>
    // `split` on a capturing group alternates: plain, captured, plain…
    index % 2 === 0 ? (
      part
    ) : (
      <strong className='font-bold' key={`${String(index)}-${part}`}>
        {part}
      </strong>
    ),
  );
}
