// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing extracted items into a document as setting cards (inner#2142
 * design 6.4, 6.5), the way an Agent proposal is written: whether the
 * connection may write first, then whether the Space takes an add, then one
 * undo step. Every insert puts a heading, a note of where the items came from
 * and a new card per item at the end; the cards already in the document are
 * left as they are.
 */

import type { ExtractItem, SettingKind } from '@breatic/shared';

import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { asOneUndoStep, refusedForSize, writeRefusal, type ProposalAdmission } from '@web/spaces/document/document-proposal-landing';
import { settingCardBlock } from '@web/spaces/document/document-setting-card';
import { newSettingCards, type CardSource, type CardStyle } from '@web/spaces/document/document-setting-model';
import type { SpaceRefusal } from '@web/data/yjs/space-write';

/** The document a landing writes into. */
type Landable = Pick<DocumentEditorHandle, 'editor' | 'undoManager'>;

/** What a landing did. */
export type SettingLanding =
  | { readonly outcome: 'written'; readonly added: number; readonly firstId: string | null }
  | { readonly outcome: 'readOnly' | 'failed' }
  | { readonly outcome: 'refused'; readonly refusal: SpaceRefusal };

/** The heading and note new cards go under. */
export interface LandingWords {
  /** The kind's heading, such as "Characters". */
  readonly heading: string;
  /** Where they were extracted from and when. */
  readonly note: string;
}

/**
 * Writes checked items at the end of a document as new setting cards.
 * @param handle - The document written into.
 * @param admission - Whether the connection may write, read now.
 * @param kind - The items' kind.
 * @param items - The checked items.
 * @param style - The style written into every card.
 * @param source - Where the items were extracted from.
 * @param words - The heading and note the cards go under.
 * @returns What was written.
 */
export function landSettingCards(
  handle: Landable,
  admission: ProposalAdmission,
  kind: SettingKind,
  items: readonly ExtractItem[],
  style: CardStyle,
  source: CardSource,
  words: LandingWords,
): SettingLanding {
  const refusal = writeRefusal(admission, handle.editor);
  if (refusal !== null) return { outcome: refusal };
  const sized = refusedForSize(handle);
  if (sized !== null && sized.outcome === 'refused') return { outcome: 'refused', refusal: sized.refusal };
  const { editor, undoManager } = handle;
  const cards = newSettingCards(items, kind, style, source);
  let firstId: string | null = null;
  asOneUndoStep(undoManager, () => {
    editor.transact(() => {
      const blocks = [
        { type: 'heading', props: { level: 1 }, content: words.heading },
        { type: 'paragraph', content: [{ type: 'text', text: words.note, styles: { italic: true } }] },
        ...cards.map(settingCardBlock),
      ];
      const last = editor.document[editor.document.length - 1] as { id: string; type: string; content?: unknown; children?: unknown[] };
      // An empty final paragraph is the end gap, not content to keep above the cards.
      const empty = last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0 && (last.children ?? []).length === 0;
      const written = (empty ? editor.replaceBlocks([last.id], blocks as never) : editor.insertBlocks(blocks as never, last.id, 'after')) as unknown;
      const list = (Array.isArray(written) ? written : (written as { insertedBlocks?: unknown[] }).insertedBlocks ?? []) as { id: string; type: string }[];
      firstId = list.find((block) => block.type === 'docTable')?.id ?? null;
    });
  });
  return { outcome: 'written', added: cards.length, firstId };
}
