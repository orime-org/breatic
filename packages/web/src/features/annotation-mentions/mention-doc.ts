// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The write box's editor document and its text (inner#2342): one paragraph per line, plain words as text and each
 * mention as an `annotationMention` node; the text writes a mention as `[@name](mention:userId)`.
 */
import type { JSONContent } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { bodyFromMentionText, mentionMarkdown } from '@breatic/shared';

/** The editor node a mention is. */
export const ANNOTATION_MENTION_NODE = 'annotationMention';

/**
 * The editor document for a write box's text.
 * @param text - The text.
 * @returns The document.
 * @throws {never} Never.
 */
export function docFromMentionText(text: string): JSONContent {
  const paragraphs = text.split('\n').map((line): JSONContent => {
    const [block] = bodyFromMentionText(line) as Array<{ content: Array<{ type: string; text?: string; props?: { userId: string; name: string } }> }>;
    const content = (block?.content ?? []).flatMap((run): JSONContent[] => {
      if (run.type === 'mention' && run.props) return [{ type: ANNOTATION_MENTION_NODE, attrs: { ...run.props } }];
      return run.text ? [{ type: 'text', text: run.text }] : [];
    });
    return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
  });
  return { type: 'doc', content: paragraphs };
}

/**
 * A write box's text for its editor document.
 * @param doc - The document.
 * @returns The text.
 * @throws {never} Never.
 */
export function mentionTextFromDoc(doc: PmNode): string {
  const lines: string[] = [];
  doc.forEach((paragraph) => {
    let line = '';
    paragraph.forEach((child) => {
      if (child.type.name === ANNOTATION_MENTION_NODE) line += mentionMarkdown(String(child.attrs.userId), String(child.attrs.name));
      else line += child.text ?? '';
    });
    lines.push(line);
  });
  return lines.join('\n');
}

/**
 * How many characters the user sees the document as: each mention counts as its "@name".
 * @param doc - The document.
 * @returns The count.
 * @throws {never} Never.
 */
export function visibleLength(doc: PmNode): number {
  let length = Math.max(0, doc.childCount - 1);
  doc.descendants((node) => {
    if (node.type.name === ANNOTATION_MENTION_NODE) length += 1 + String(node.attrs.name).length;
    else if (node.isText) length += node.text?.length ?? 0;
  });
  return length;
}
