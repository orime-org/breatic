// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A setting card as a table (inner#2142 design 4.1): the block a card is
 * written as, and the cards of a document read back into card models.
 *
 * Two columns: the name across both, then the kind's fields two to a row, an
 * odd last one across both. A field's value is what the blocks in its cell
 * say, lines apart (fieldValue).
 */

import { blockToNode } from '@blocknote/core';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { SETTING_FIELDS, SETTING_KINDS, t, type SettingKind } from '@breatic/shared';

import { mediaNameOf } from '@web/spaces/document/document-comment-media';
import { formulaLeafText, holdsFormula, isFormula, textblockWords } from '@web/spaces/document/document-math';
import { isMediaBlockType } from '@web/spaces/document/document-media-types';
import { DOC_TABLE, isSettingCard, isTableCell } from '@web/spaces/document/document-table-nodes';
import type { CardField, CardFieldKey, CardModel } from '@web/spaces/document/document-setting-merge';

/**
 * The card attributes a field's cell holds.
 * @param field - The field.
 * @returns The attributes, by their cell attribute names.
 */
export function cardFieldAttrs(field: CardField): Record<string, unknown> {
  return {
    aiValue: field.ai,
    revised: field.revised,
    revisedFrom: field.revisedFrom,
    suggestion: field.suggestion,
    suggestionBasis: field.suggestionBasis,
  };
}

/** The only blocks the AI writes into a cell: one row a line, each a paragraph (document-setting-landing.ts `valueNodes`). */
const AI_CELL_BLOCKS: ReadonlySet<string> = new Set(['blockContainer', 'paragraph']);

/**
 * Whether a cell holds a block the AI never writes there: anything but a row
 * holding a paragraph, a picture, a heading, a column, a line nested under
 * another alike.
 * @param cell - The cell.
 * @returns True when some block in it is the user's own.
 */
function holdsOwnBlocks(cell: PMNode): boolean {
  let found = false;
  cell.descendants((node) => {
    if (found) return false;
    if (node.isBlock && !AI_CELL_BLOCKS.has(node.type.name)) found = true;
    return !found;
  });
  return found;
}

/**
 * A field read from its cell.
 * @param cell - The cell.
 * @returns The field.
 */
export function cardFieldOf(cell: PMNode): CardField {
  return {
    text: fieldValue(cell),
    ai: cell.attrs['aiValue'] as string,
    ownBlocks: holdsOwnBlocks(cell),
    revised: cell.attrs['revised'] === true,
    revisedFrom: cell.attrs['revisedFrom'] as string,
    suggestion: cell.attrs['suggestion'] as string,
    suggestionBasis: cell.attrs['suggestionBasis'] as string,
  };
}

/**
 * Where a card's header says it came from (design 4.2): the document and its
 * scenes, either alone when the other is not known.
 * @param scenes - The scenes the item appears in, empty when it has none.
 * @param source - The current name of the document it came from, undefined once that is gone.
 * @returns The words, null when neither is known.
 */
export function cardSourceText(scenes: string, source: string | undefined): string | null {
  if (source === undefined) return scenes === '' ? null : t('spaces.document.settings.scenesOnly', { scenes });
  return scenes === '' ? source : t('spaces.document.settings.source', { space: source, scenes });
}

/**
 * A field's cell as a block.
 * @param key - The field.
 * @param field - What it holds.
 * @param colspan - How many columns it spans.
 * @returns The cell block.
 */
function cellBlock(key: CardFieldKey, field: CardField, colspan: 1 | 2): Record<string, unknown> {
  const lines = field.text === '' ? [''] : field.text.split('\n');
  return {
    type: 'docTableCell',
    props: { field: key, ...cardFieldAttrs(field), colspan },
    children: lines.map((line) => (line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: line })),
  };
}

/**
 * A card as the table block the body holds.
 * @param card - The card.
 * @returns The block, for the block API.
 */
export function settingCardBlock(card: CardModel): Record<string, unknown> {
  const keys = SETTING_FIELDS[card.kind].filter((key) => card.fields[key] !== undefined);
  const rows: Record<string, unknown>[][] = [];
  if (card.fields.name !== undefined) rows.push([cellBlock('name', card.fields.name, 2)]);
  for (let at = 0; at < keys.length; at += 2) {
    const pair = keys.slice(at, at + 2);
    rows.push(pair.map((key) => cellBlock(key, card.fields[key]!, pair.length === 1 ? 2 : 1)));
  }
  return {
    type: DOC_TABLE,
    props: {
      settingKind: card.kind,
      styleName: card.styleName,
      styleText: card.styleText,
      sourceSpaceId: card.sourceSpaceId,
      scenes: card.scenes,
    },
    children: rows.map((cells) => ({ type: 'docTableRow', children: cells })),
  };
}

/**
 * A formula in a field: its source, or nothing when it has none, as the card
 * shows an empty formula.
 * @param node - A formula node.
 * @returns Its words.
 */
function fieldFormula(node: PMNode): string {
  return holdsFormula(node) ? formulaLeafText(node) : '';
}

/**
 * A field's value: what each block in its cell says, lines apart. A line reads
 * as its words; a formula block as its source; a picture, video or audio as its
 * caption, else the name a quote gives it, so a field holding one is filled and
 * a merge sees the user put it there.
 * @param cell - The cell.
 * @returns The value.
 */
export function fieldValue(cell: PMNode): string {
  const lines: string[] = [];
  cell.descendants((node) => {
    if (isFormula(node)) {
      lines.push(fieldFormula(node));
      return false;
    }
    if (isMediaBlockType(node.type.name)) {
      const caption = typeof node.attrs['caption'] === 'string' ? node.attrs['caption'] : '';
      const name = typeof node.attrs['name'] === 'string' ? node.attrs['name'] : '';
      lines.push(caption || mediaNameOf({ type: node.type.name, name, caption }, t));
      return false;
    }
    if (!node.isTextblock) return true;
    lines.push(textblockWords(node, fieldFormula));
    return false;
  });
  return lines.join('\n');
}

/** A card of the document, where it stands. */
export interface DocumentCard {
  /** The position before its table. */
  readonly pos: number;
  /** Its block id. */
  readonly id: string;
  readonly card: CardModel;
}

/**
 * A card table read back as a card model.
 * @param table - The card's table.
 * @returns The card.
 */
function cardOf(table: PMNode): CardModel {
  const fields: Partial<Record<CardFieldKey, CardField>> = {};
  table.descendants((node) => {
    if (!isTableCell(node)) return true;
    const key = node.attrs['field'] as string;
    if (key !== '') fields[key as CardFieldKey] = cardFieldOf(node);
    return false;
  });
  const kind = table.attrs['settingKind'] as string;
  return {
    kind: (SETTING_KINDS as readonly string[]).includes(kind) ? (kind as SettingKind) : 'character',
    fields,
    styleName: table.attrs['styleName'] as string,
    styleText: table.attrs['styleText'] as string,
    scenes: table.attrs['scenes'] as string,
    sourceSpaceId: table.attrs['sourceSpaceId'] as string,
  };
}

/**
 * Every setting card in a document, in document order.
 * @param doc - The document.
 * @returns The cards.
 */
export function readSettingCards(doc: PMNode): DocumentCard[] {
  const cards: DocumentCard[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== DOC_TABLE) return true;
    if (isSettingCard(node)) cards.push({ pos, id: node.attrs['id'] as string, card: cardOf(node) });
    return false;
  });
  return cards;
}

/** How a card's fields are named in its Markdown, which the Agent and the model read. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  age: 'Age',
  gender: 'Gender',
  identity: 'Identity',
  look: 'Look',
  outfit: 'Outfit',
  personality: 'Personality',
  place: 'Place',
  interiorExterior: 'Interior or exterior',
  time: 'Time',
  lightWeather: 'Light and weather',
  mood: 'Mood',
  setDressing: 'Set dressing',
  shape: 'Shape',
  material: 'Material',
  color: 'Color',
  owner: 'Owner',
  storyRole: 'Role in the story',
};

/** A block as the block API hands it, as far as a card's Markdown reads one. */
interface CardBlockLike {
  readonly type: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly content?: unknown;
  readonly children?: readonly CardBlockLike[];
}

/**
 * Whether a block, as the block API hands it, is a setting card.
 * @param block - The block.
 * @returns True for a card.
 */
export function isSettingCardBlock(block: CardBlockLike): boolean {
  return block.type === DOC_TABLE && typeof block.props?.['settingKind'] === 'string' && block.props['settingKind'] !== '';
}

/**
 * Blocks with every setting card left out, at any depth: a card indented under
 * another block is still a card, not part of the script (design 4.4).
 * @param blocks - The blocks, as the block API hands them.
 * @returns The blocks without cards.
 */
export function withoutSettingCards<B extends CardBlockLike>(blocks: readonly B[]): B[] {
  return blocks.filter((block) => !isSettingCardBlock(block)).map((block) => ({ ...block, children: withoutSettingCards(block.children ?? []) }));
}

/**
 * A field's value as one Markdown table cell: one line, pipes escaped.
 * @param text - The value.
 * @returns The cell.
 */
function cellText(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|').trim();
}

/**
 * A card as Markdown (inner#2142 design 4.4): its name in bold and its kind,
 * then a two-column table of every field, an empty one as missing. The card
 * is read through the body's own nodes, so every field says what fieldValue
 * says.
 * @param block - The card's table, as the block API hands it.
 * @param schema - The body's schema.
 * @returns The Markdown.
 */
export function settingCardMarkdown(block: CardBlockLike, schema: Schema): string {
  const card = cardOf(blockToNode(block as never, schema));
  const rows = Object.entries(card.fields)
    .filter(([field]) => field !== 'name')
    .map(([field, value]) => {
      const text = cellText(value.text);
      return `| ${FIELD_LABELS[field] ?? field} | ${text === '' ? '(missing)' : text} |`;
    });
  return [`**${cellText(card.fields.name?.text ?? '')}** (${card.kind})`, '', '| Field | Value |', '| --- | --- |', ...rows].join('\n');
}
