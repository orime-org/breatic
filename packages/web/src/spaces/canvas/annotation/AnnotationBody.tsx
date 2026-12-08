// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An annotation's words, drawn.
 *
 * Six marks (#1881 §11.2): bold, italic, strikethrough, links, and the two
 * kinds of list. The author types the markdown; there is no toolbar, which is
 * how Figma, Linear and GitHub all handle a comment box.
 *
 * Inline HTML stays escaped — the pipeline carries no `rehype-raw`, which is
 * what react-markdown means by secure by default, and these words come from
 * another member of the project.
 */

import * as React from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import type { Components, Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { mentionParts } from '@breatic/shared';

import { MentionChip } from '@web/features/annotation-mentions/mention-names';
import { keepUnsupportedAsTyped } from '@web/spaces/canvas/annotation/keep-unsupported-as-typed';

/**
 * The tags this renderer emits. Anything the plugin did not already hand back
 * as text would be dropped here, so the two lists say the same thing twice on
 * purpose: the plugin decides what the user sees, this is the floor under it.
 */
const DRAWN_TAGS = [
  'p',
  'strong',
  'em',
  'del',
  'a',
  'ul',
  'ol',
  'li',
] as const;

/** The part of a markdown node this file reads and writes. */
interface TextTreeNode {
  type: string;
  value?: string;
  url?: string;
  children?: TextTreeNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/**
 * The nodes for a run of text: its plain parts as text, its mentions as links to `mention:<userId>`.
 * @param text - The text, mentions written as markdown.
 * @returns The nodes.
 * @throws {never} Never.
 */
function mentionNodes(text: string): TextTreeNode[] {
  return mentionParts(text).map((part): TextTreeNode => typeof part === 'string'
    ? { type: 'text', value: part }
    : { type: 'link', url: `${MENTION_SCHEME}${part.props.userId}`, children: [{ type: 'text', value: `@${part.props.name}` }] });
}

/**
 * Splits every mention left in a text run into its own link node, which the anchor below draws as the chip. Markdown
 * reads a mention as a link only where links are drawn; after a `!`, a backslash, or inside a structure a sticky keeps
 * as typed (a heading, a quote), it is text, and would otherwise show its address (inner#2342). An address typed with
 * no space before a mention takes the mention's `[@name` into itself (GFM links a bare address up to the next space),
 * so that pair is read again from the source: the address stays a link, the mention becomes the chip.
 * @returns The transform over the tree.
 * @throws {never} Never.
 */
function mentionsInText(): (tree: TextTreeNode, file: { value: unknown }) => void {
  return (tree, file) => {
    const source = String(file.value);
    /**
     * Rewrites one node's children.
     * @param node - The node.
     * @throws {never} Never.
     */
    const walk = (node: TextTreeNode): void => {
      if (!node.children) return;
      const out: TextTreeNode[] = [];
      const children = node.children;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i]!;
        const next = children[i + 1];
        const from = child.position?.start.offset;
        const to = next?.position?.end.offset;
        if (child.type === 'link' && next?.type === 'text' && next.value?.startsWith('](mention:') && from !== undefined && to !== undefined) {
          const [address, ...rest] = mentionNodes(source.slice(from, to));
          if (address?.type === 'text' && address.value) {
            const scheme = /^(?:mailto:|http:\/\/)/.exec(child.url ?? '')?.[0] ?? '';
            const url = address.value.startsWith(scheme) ? address.value : `${scheme}${address.value}`;
            out.push({ type: 'link', url, children: [address] }, ...rest);
            i += 1;
            continue;
          }
        }
        if (child.type === 'text' && child.value !== undefined) out.push(...mentionNodes(child.value));
        else {
          walk(child);
          out.push(child);
        }
      }
      node.children = out;
    };
    walk(tree);
  };
}

const PLUGINS: Options['remarkPlugins'] = [remarkGfm, keepUnsupportedAsTyped, mentionsInText];

const COMPONENTS: Components = {
  // A canvas holds unsaved gestures — a selection, a half-dragged group — and
  // following a link in place would take all of it away. `noreferrer` rides
  // along with `noopener`, which is what keeps the new tab from reaching back.
  // `node` is react-markdown's own prop — the mdast node behind this element.
  // Spread onto the anchor it reaches the DOM as `node="[object Object]"`,
  // which a real board showed and no unit assertion had been looking for.
  a: ({ children, node: _node, ...props }) => {
    // A mention (inner#2342) is written as a link to `mention:<userId>`; it is drawn as the chip, never followed.
    if (props.href?.startsWith(MENTION_SCHEME)) {
      const written = typeof children === 'string' ? children.replace(/^@/, '') : '';
      return <MentionChip userId={props.href.slice(MENTION_SCHEME.length)} name={written} />;
    }
    return (
      <a {...props} target='_blank' rel='noopener noreferrer'>
        {children}
      </a>
    );
  },
};

const MENTION_SCHEME = 'mention:';

/**
 * Keeps a mention's `mention:` address, which the default transform would empty, and treats every other address as
 * react-markdown does.
 * @param url - The address.
 * @returns The address to use.
 */
function keepMentions(url: string): string {
  return url.startsWith(MENTION_SCHEME) ? url : defaultUrlTransform(url);
}

interface AnnotationBodyProps {
  /** The body, as the author typed it. */
  source: string;
}

/**
 * Draw an annotation or reply body.
 * @param root0 - The component props.
 * @param root0.source - The body, as the author typed it.
 * @returns The rendered prose.
 */
export const AnnotationBody = React.memo(function AnnotationBody({
  source,
}: AnnotationBodyProps): React.JSX.Element {
  return (
    // `annotation-body` is the scope the stylesheet writes against (index.css,
    // `@layer components`). Preflight clears a list's markers and a link's
    // colour, and those rules are what put them back — renamed here and
    // nowhere else, two of the six marks silently stop being drawn.
    <div className='annotation-body text-xs'>
      <Markdown
        remarkPlugins={PLUGINS}
        allowedElements={DRAWN_TAGS as unknown as string[]}
        components={COMPONENTS}
        urlTransform={keepMentions}
      >
        {source}
      </Markdown>
    </div>
  );
});
