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
import { blockDirectionPlugin } from '@web/lib/block-direction-plugin';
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
  // A size keeps its order in it (blockDirectionPlugin).
  'bdi',
] as const;

/** The part of a markdown node this file reads and writes. */
interface TextTreeNode {
  type: string;
  value?: string;
  url?: string;
  children?: TextTreeNode[];
}

/** A mention as the renderer sees it: an angle-bracket token holding the user id and, encoded, the written name. */
const MENTION_TOKEN = /<(mention:[0-9a-fA-F-]{36}#[^<>\s]*)>/g;

/**
 * The address a mention token carries: the user id, then the name it was written with, encoded so that no space,
 * `<` or `>` breaks the autolink.
 * @param userId - Who is mentioned.
 * @param name - The name the mention was written with.
 * @returns The address.
 * @throws {never} Never.
 */
function mentionAddress(userId: string, name: string): string {
  return `${MENTION_SCHEME}${userId}#${encodeURIComponent(name)}`;
}

/**
 * The written name a token carries, read back. A token typed by hand may hold text that does not decode; it reads as
 * no name, and the chip shows the member's current one.
 * @param encoded - The name as the token carries it.
 * @returns The name.
 * @throws {never} Never.
 */
function writtenName(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return '';
  }
}

/**
 * The body with every mention made one token markdown cannot take apart. A mention is stored as a markdown link, which
 * markdown reads by its surroundings (an image after `!`, part of an address typed up to it, an escaped bracket after a
 * backslash); a `<mention:id#name>` token is an autolink, and a bare address stops at its `<` -- the way Slack's and
 * Discord's `<@id>` tokens stand apart from the text around them (inner#2342).
 * @param source - The body, mentions written as markdown.
 * @returns The body with tokens.
 * @throws {never} Never.
 */
function tokenizeMentions(source: string): string {
  return mentionParts(source).map((part) => typeof part === 'string' ? part : `<${mentionAddress(part.props.userId, part.props.name)}>`).join('');
}

/**
 * Splits the mention tokens left in a text run -- inside a structure a sticky keeps as typed (a heading, a quote,
 * code), or after a backslash -- into link nodes, which the anchor draws as the chip.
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
      return child.value.split(MENTION_TOKEN).map((piece, i): TextTreeNode => i % 2 === 0
        ? { type: 'text', value: piece }
        : { type: 'link', url: piece, children: [] });
    });
  };
  return walk;
}

const PLUGINS: Options['remarkPlugins'] = [remarkGfm, keepUnsupportedAsTyped, mentionsInText];

const DIRECTION: Options['rehypePlugins'] = [blockDirectionPlugin];

const MENTION_SCHEME = 'mention:';

const COMPONENTS: Components = {
  // A canvas holds unsaved gestures — a selection, a half-dragged group — and
  // following a link in place would take all of it away. `noreferrer` rides
  // along with `noopener`, which is what keeps the new tab from reaching back.
  // `node` is react-markdown's own prop — the mdast node behind this element.
  // Spread onto the anchor it reaches the DOM as `node="[object Object]"`,
  // which a real board showed and no unit assertion had been looking for.
  a: ({ children, node: _node, ...props }) => {
    // A mention (inner#2342) reaches here as a link to `mention:<userId>#<encoded written name>`; it is drawn as the
    // chip, never followed.
    if (props.href?.startsWith(MENTION_SCHEME)) {
      const [userId = '', written = ''] = props.href.slice(MENTION_SCHEME.length).split('#');
      return <MentionChip userId={userId} name={writtenName(written)} />;
    }
    return (
      <a {...props} target='_blank' rel='noopener noreferrer'>
        {children}
      </a>
    );
  },
};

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
  const text = React.useMemo(() => tokenizeMentions(source), [source]);
  return (
    // `annotation-body` is the scope the stylesheet writes against (index.css,
    // `@layer components`). Preflight clears a list's markers and a link's
    // colour, and those rules are what put them back — renamed here and
    // nowhere else, two of the six marks silently stop being drawn.
    <div className='annotation-body text-xs'>
      <Markdown
        remarkPlugins={PLUGINS}
        rehypePlugins={DIRECTION}
        allowedElements={DRAWN_TAGS as unknown as string[]}
        components={COMPONENTS}
        urlTransform={keepMentions}
      >
        {text}
      </Markdown>
    </div>
  );
});
