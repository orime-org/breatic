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
}

/**
 * Splits every mention left in a text run into its own link node, which the anchor below draws as the chip. Markdown
 * reads a mention as a link only where links are drawn; after a `!`, a backslash, or inside a structure a sticky keeps
 * as typed (a heading, a quote), it is text, and would otherwise show its address (inner#2342).
 * @returns The transform over the tree.
 * @throws {never} Never.
 */
function mentionsInText(): (tree: TextTreeNode) => void {
  /**
   * Rewrites one node's children.
   * @param node - The node.
   * @throws {never} Never.
   */
  const walk = (node: TextTreeNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child): TextTreeNode[] => {
      if (child.type !== 'text' || child.value === undefined) {
        walk(child);
        return [child];
      }
      return mentionParts(child.value).map((part): TextTreeNode => typeof part === 'string'
        ? { type: 'text', value: part }
        : { type: 'link', url: `${MENTION_SCHEME}${part.props.userId}`, children: [{ type: 'text', value: `@${part.props.name}` }] });
    });
  };
  return walk;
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
