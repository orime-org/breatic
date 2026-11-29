// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing extracted items into a document as setting cards (inner#2142
 * design 6.4, 6.5), the way an Agent proposal is written: whether the
 * connection may write first, then whether the Space takes an add, then one
 * undo step. Into this document, a card already here is updated in place,
 * field by field, so a collaborator typing in another field keeps their
 * words; the rest go at the end under a heading and a note of where they came
 * from. Into another document, every item goes at its end as a new card.
 */

import type { Node as PMNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import type { ExtractItem, SettingKind } from '@breatic/shared';
import { blockToNode } from '@blocknote/core';

import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { asOneUndoStep, refusedForSize, writeRefusal, type ProposalAdmission } from '@web/spaces/document/document-proposal-landing';
import { readSettingCards, settingCardBlock } from '@web/spaces/document/document-setting-card';
import { applySettingMerge, type CardField, type CardModel, type MergeSource, type MergeStyle } from '@web/spaces/document/document-setting-merge';
import type { SpaceRefusal } from '@web/data/yjs/space-write';

/** The document a landing writes into. */
type Landable = Pick<DocumentEditorHandle, 'editor' | 'undoManager'>;

/** What a landing did. */
export type SettingLanding =
  | { readonly outcome: 'written'; readonly added: number; readonly updated: number; readonly firstId: string | null }
  | { readonly outcome: 'nothing' }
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
 * The attributes a cell takes from a field.
 * @param field - The field.
 * @returns Its card attributes.
 */
function cellAttrs(field: CardField): Record<string, unknown> {
  return {
    aiValue: field.ai,
    revised: field.revised,
    revisedFrom: field.revisedFrom,
    suggestion: field.suggestion,
    suggestionBasis: field.suggestionBasis,
  };
}

/**
 * The blocks a field's value is written as: one paragraph per line.
 * @param text - The value.
 * @param schema - The body's schema.
 * @returns The blocks.
 */
function valueNodes(text: string, schema: PMNode['type']['schema']): PMNode[] {
  return (text === '' ? [''] : text.split('\n')).map((line) =>
    blockToNode((line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: line }) as never, schema),
  );
}

/**
 * Writes one card's update into a transaction: each field's attributes, a
 * field's content only where its value changed, and the card's own attributes.
 * @param tr - The transaction.
 * @param cardId - The card's block id.
 * @param card - The card after the merge.
 * @returns Whether the card changed: a field, a mark or its style and scenes.
 */
function writeUpdate(tr: Transaction, cardId: string, card: CardModel): boolean {
  const found = readSettingCards(tr.doc).find((entry) => entry.id === cardId);
  if (found === undefined) return false;
  const schema = tr.doc.type.schema;
  const was = tr.doc.nodeAt(found.pos)!;
  // Last cell first, so the positions before it stay where they are.
  const cells: { pos: number; node: PMNode }[] = [];
  tr.doc.nodeAt(found.pos)!.descendants((node, rel) => {
    if (typeof node.attrs['field'] === 'string' && node.attrs['field'] !== '') {
      cells.push({ pos: found.pos + 1 + rel, node });
      return false;
    }
    return true;
  });
  for (const { pos, node } of cells.reverse()) {
    const field = card.fields[node.attrs['field'] as keyof CardModel['fields']];
    const before = found.card.fields[node.attrs['field'] as keyof CardModel['fields']];
    if (field === undefined || before === undefined) continue;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...cellAttrs(field) });
    if (field.text !== before.text) {
      tr.replaceWith(pos + 1, pos + node.nodeSize - 1, valueNodes(field.text, schema));
    }
  }
  const table = tr.doc.nodeAt(found.pos)!;
  tr.setNodeMarkup(found.pos, undefined, {
    ...table.attrs,
    styleName: card.styleName,
    styleText: card.styleText,
    scenes: card.scenes,
    sourceSpaceId: card.sourceSpaceId,
  });
  return !tr.doc.nodeAt(found.pos)!.eq(was);
}

/**
 * Writes checked items into a document as setting cards.
 * @param handle - The document written into.
 * @param admission - Whether the connection may write, read now.
 * @param into - This document (update cards already here) or another (all new at its end).
 * @param kind - The items' kind.
 * @param items - The checked items.
 * @param style - The style written into every card.
 * @param source - Where the items were extracted from.
 * @param words - The heading and note new cards go under.
 * @returns What was written.
 */
export function landSettingCards(
  handle: Landable,
  admission: ProposalAdmission,
  into: 'here' | 'other',
  kind: SettingKind,
  items: readonly ExtractItem[],
  style: MergeStyle,
  source: MergeSource,
  words: LandingWords,
): SettingLanding {
  const refusal = writeRefusal(admission, handle.editor);
  if (refusal !== null) return { outcome: refusal };
  const sized = refusedForSize(handle);
  if (sized !== null && sized.outcome === 'refused') return { outcome: 'refused', refusal: sized.refusal };
  const { editor, undoManager } = handle;
  const present = into === 'here' ? readSettingCards(editor.prosemirrorState.doc) : [];
  const { updates, added } = applySettingMerge(present.map((entry) => entry.card), items, kind, style, source);
  let updated = 0;
  let firstId: string | null = null;
  asOneUndoStep(undoManager, () => {
    editor.transact((tr: Transaction) => {
      for (const update of updates) {
        const id = present[update.index]!.id;
        if (writeUpdate(tr, id, update.card)) {
          updated += 1;
          firstId ??= id;
        }
      }
    });
    if (added.length === 0) return;
    editor.transact(() => {
      const blocks = [
        { type: 'heading', props: { level: 1 }, content: words.heading },
        { type: 'paragraph', content: words.note },
        ...added.map(settingCardBlock),
      ];
      const last = editor.document[editor.document.length - 1] as { id: string; type: string; content?: unknown; children?: unknown[] };
      // An empty final paragraph is the end gap, not content to keep above the cards.
      const empty = last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0 && (last.children ?? []).length === 0;
      const written = (empty ? editor.replaceBlocks([last.id], blocks as never) : editor.insertBlocks(blocks as never, last.id, 'after')) as unknown;
      const list = (Array.isArray(written) ? written : (written as { insertedBlocks?: unknown[] }).insertedBlocks ?? []) as { id: string; type: string }[];
      const firstCard = list.find((block) => block.type === 'docTable');
      if (firstId === null && firstCard !== undefined) firstId = firstCard.id;
    });
  });
  if (added.length === 0 && updated === 0) return { outcome: 'nothing' };
  return { outcome: 'written', added: added.length, updated, firstId };
}
