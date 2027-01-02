// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing a proposal's or a template's prompt into a generation node's shared
 * fragment (#229, inner#977).
 *
 * The user presses one button and the prompt is in the box, with each node
 * the proposal wired into the pool already mentioned (inner#1315) and what is
 * still theirs to do marked: a template's reference to @ by hand, words to
 * fill in, and notes on operating the panel at the top.
 *
 * Written straight into the Yjs types rather than through the editor, for the
 * same two reasons `canvas/text-body.ts` in `@breatic/shared` gives: an editor
 * write needs a ProseMirror `Schema`, which belongs to the extension list
 * above this layer, and the editor is not mounted at placing time. What keeps
 * the hand-built shape honest is the round-trip test, which binds a real
 * prompt editor to what is written here.
 */

import * as Y from 'yjs';

import { type CanvasProposal, type NodeType, promptLines, type PromptSegment, setTemplateStyle, type TemplateStyleIdentity, typedSpeaker } from '@breatic/shared';

import { PROMPT_NOTE_LABEL_ATTR, PROMPT_NOTE_NODE } from '@web/features/prompt-note/prompt-note';
import { MENTION_SOURCE_ID_ATTR, REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import { SPEAKER_ATTR } from '@web/spaces/canvas/generate/dialogue-line';
import { MENTION_OPTIONAL_ATTR } from '@web/spaces/canvas/generate/optional-paragraph';
import {
  MENTION_KIND_ATTR,
  MENTION_LABEL_ATTR,
  MENTION_THUMBNAIL_ATTR,
} from '@web/spaces/canvas/generate/reference-mention';

/** The block element a line of the prompt becomes. */
const BLOCK = 'paragraph';

/** What one ref mentions: the attrs a mention picked with @ carries. */
export interface ProposalMention {
  /** The placed node the ref points at. */
  sourceNodeId: string;
  /** Its name. */
  label: string;
  /** Its kind, for the chip's icon. */
  kind: NodeType;
  /** Its picture, when it lands holding one. */
  thumbnail?: string;
  /** The ref is to a template input the user may leave empty (inner#1811). */
  optional?: true;
}

/** Answers what a ref at a proposal index mentions; undefined when nothing was placed there. */
export type MentionOf = (index: number) => ProposalMention | undefined;

/**
 * What each ref in a placed proposal mentions: the node placed for that
 * index, under the name and kind the proposal gave it. A picture or a clip
 * it lands holding shows on the chip as its reference row does (an image's
 * file, a video's cover); any other chip starts without one, the way a
 * mention of an empty node does, and follows the node once it fills.
 * @param proposal - The proposal being placed.
 * @param nodeIds - The id placed for each of its nodes, in order.
 * @returns The answer for each index.
 * @throws {never} Never.
 */
export function proposalMentionOf(proposal: CanvasProposal, nodeIds: readonly string[]): MentionOf {
  return (index) => {
    const node = proposal.nodes[index];
    const sourceNodeId = nodeIds[index];
    if (!node || !sourceNodeId) return undefined;
    const thumbnail = node.type === 'image' ? node.material : node.type === 'video' ? (node.materialMedia?.coverUrl ?? undefined) : undefined;
    return { sourceNodeId, label: node.name, kind: node.type, ...(thumbnail === undefined ? {} : { thumbnail }) };
  };
}

/** A stretch of one line: words, or a mention. */
type Part = string | ProposalMention;

/**
 * Lay the segments out as notes and lines of parts.
 *
 * A newline inside a text segment starts a new line: a raw newline inside a
 * text node is not something the editor's schema allows. Notes are gathered
 * wherever they were written, since the box holds them above the words. A
 * ref answered by nothing is left out rather than written as a mention of a
 * node that is not there.
 * @param segments - The prompt as the model or template wrote it.
 * @param mentionOf - What each ref mentions.
 * @returns The notes in order, and the parts of each line.
 * @throws {never} Never.
 */
function layOut(
  segments: readonly PromptSegment[],
  mentionOf: MentionOf,
): { notes: string[]; lines: Part[][]; styles: (TemplateStyleIdentity | undefined)[] } {
  const notes = segments.flatMap((segment) => (segment.slot?.kind === 'note' ? [segment.slot.label] : []));
  const laid = promptLines(segments);
  // A style is a line of its own (shared `promptLines`), its one segment carrying which style it is.
  const styles = laid.map((line) => line[0]?.style);
  const lines = laid.map((line) => {
    const parts: Part[] = [];
    for (const segment of line) {
      if (segment.ref !== undefined) {
        const mention = mentionOf(segment.ref);
        if (mention) parts.push(segment.optional === true ? { ...mention, optional: true } : mention);
        continue;
      }
      // Words running on from words join them: the schema holds a line's text
      // as one run between mentions.
      const last = parts[parts.length - 1];
      if (typeof last === 'string') parts[parts.length - 1] = last + (segment.text ?? '');
      else parts.push(segment.text ?? '');
    }
    return parts;
  });
  return { notes, lines, styles };
}

/**
 * Build one mention element.
 * @param mention - What it mentions.
 * @returns The element, its attrs those `referenceMentionContent` writes.
 * @throws {never} Never.
 */
function mentionElement(mention: ProposalMention): Y.XmlElement {
  const element = new Y.XmlElement(REFERENCE_MENTION_NODE);
  element.setAttribute(MENTION_SOURCE_ID_ATTR, mention.sourceNodeId);
  element.setAttribute(MENTION_LABEL_ATTR, mention.label);
  element.setAttribute(MENTION_KIND_ATTR, mention.kind);
  if (mention.thumbnail !== undefined) element.setAttribute(MENTION_THUMBNAIL_ATTR, mention.thumbnail);
  if (mention.optional === true) element.setAttribute(MENTION_OPTIONAL_ATTR, true as unknown as string);
  return element;
}

/**
 * A line's parts with a space on each side of every mention, one space shared
 * by two neighbouring mentions: the prompt editor's whitespace rule
 * (`planWhitespaceInsertions`), written here so no editor that shows the
 * prompt adds the spaces on its own afterwards.
 * @param parts - The line's words and mentions.
 * @returns The parts as written.
 * @throws {never} Never.
 */
function spacedAroundMentions(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out[out.length - 1];
    if (typeof part === 'string') {
      if (part.length === 0) continue;
      out.push(last !== undefined && typeof last !== 'string' && !part.startsWith(' ') ? ` ${part}` : part);
      continue;
    }
    if (typeof last === 'string') {
      if (!last.endsWith(' ')) out[out.length - 1] = `${last} `;
    } else {
      out.push(' ');
    }
    out.push(part);
  }
  if (out.length > 0 && typeof out[out.length - 1] !== 'string') out.push(' ');
  return out;
}

/**
 * Build one line's block.
 * @param parts - The line's words and mentions.
 * @returns The paragraph element; a blank line is a paragraph with no children,
 *   since one holding an empty text node is rejected by the schema.
 * @throws {never} Never.
 */
function lineBlock(parts: readonly Part[]): Y.XmlElement {
  const block = new Y.XmlElement(BLOCK);
  const children = spacedAroundMentions(parts).map((part) => (typeof part === 'string' ? new Y.XmlText(part) : mentionElement(part)));
  if (children.length > 0) block.insert(0, children);
  return block;
}

/**
 * Build one note's block.
 * @param label - What the note says.
 * @returns The note element, its words in an attribute.
 * @throws {never} Never.
 */
function noteBlock(label: string): Y.XmlElement {
  const block = new Y.XmlElement(PROMPT_NOTE_NODE);
  block.setAttribute(PROMPT_NOTE_LABEL_ATTR, label);
  return block;
}

/**
 * Write a prompt into a generation node's prompt fragment.
 *
 * Replacement, not append: a proposal placed twice, or a template picked
 * twice, has to read as one prompt rather than two spliced together.
 * @param prompt - The node's prompt fragment for that mode.
 * @param segments - The prompt as the model or template wrote it.
 * @param mentionOf - What each ref mentions; a template's prompt has none.
 * @throws {never} Never.
 */
export function writeProposalPrompt(
  prompt: Y.XmlFragment,
  segments: readonly PromptSegment[],
  mentionOf: MentionOf = () => undefined,
): void {
  const { notes, lines, styles } = layOut(segments, mentionOf);
  const blocks = [
    ...notes.map(noteBlock),
    ...lines.map((parts, at) => {
      const block = lineBlock(parts);
      const style = styles[at];
      // A style's line is its words alone, the newline before it already a line break.
      if (style !== undefined) setTemplateStyle(block, style, parts.filter((part): part is string => typeof part === 'string').join(''));
      return block;
    }),
  ];
  /**
   * Swap the fragment's whole content for the new blocks.
   */
  const replace = (): void => {
    if (prompt.length > 0) prompt.delete(0, prompt.length);
    prompt.insert(0, blocks);
  };
  if (prompt.doc) prompt.doc.transact(replace);
  else replace();
}

/**
 * Write a dialogue's lines into a generation node's prompt fragment
 * (inner#1825 design 8.5): each line one paragraph carrying its speaker, the
 * notes of every line on top. Replacement, as {@link writeProposalPrompt}.
 * @param prompt - The node's prompt fragment for that mode.
 * @param lines - Each line's speaker, from 1, and words.
 * @param names - The speakers' names, from speaker 1.
 * @param mentionOf - What each ref mentions; a template's lines have none.
 * @throws {never} Never.
 */
export function writeDialogueLines(
  prompt: Y.XmlFragment,
  lines: ReadonlyArray<{ readonly speaker: number; readonly prompt: readonly PromptSegment[] }>,
  names: readonly string[],
  mentionOf: MentionOf = () => undefined,
): void {
  const laid = lines.map((line) => ({ speaker: line.speaker, ...layOut(line.prompt, mentionOf) }));
  const blocks = [
    ...laid.flatMap(({ notes }) => notes.map(noteBlock)),
    ...laid.map(({ speaker, lines: parts }) => {
      // A line is one paragraph: a break inside it reads as a space.
      const joined: Part[] = [];
      for (const part of parts.flatMap((line, at) => (at === 0 ? line : [' ', ...line]))) {
        const last = joined[joined.length - 1];
        if (typeof part === 'string' && typeof last === 'string') joined[joined.length - 1] = last + part;
        else joined.push(part);
      }
      // A name in front is taken off as the editor would, so that opening it changes nothing.
      const typed = typeof joined[0] === 'string' ? typedSpeaker(joined[0], names) : null;
      const block = lineBlock(typed === null ? joined : [(joined[0] as string).slice(typed.strip), ...joined.slice(1)]);
      block.setAttribute(SPEAKER_ATTR, (typed?.speaker ?? speaker) as unknown as string);
      return block;
    }),
  ];
  /**
   * Swap the fragment's whole content for the new blocks.
   */
  const replace = (): void => {
    if (prompt.length > 0) prompt.delete(0, prompt.length);
    prompt.insert(0, blocks);
  };
  if (prompt.doc) prompt.doc.transact(replace);
  else replace();
}
