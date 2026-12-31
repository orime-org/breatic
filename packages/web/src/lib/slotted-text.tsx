// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A translated sentence with React nodes in it. `t()` interpolates a unique
 * marker for each slot; the localized string is then split on the markers and
 * each slot's node is dropped in at the position the language puts it.
 */

import * as React from 'react';

/** A NUL control char — never present in any user-facing locale string. */
const SLOT_DELIM = String.fromCodePoint(0);
/** Matches `<NUL>name<NUL>` markers, capturing the slot name. */
const SLOT_PATTERN = new RegExp(`${SLOT_DELIM}(\\w+)${SLOT_DELIM}`);

/**
 * Build the marker `t()` interpolates for a slot — split back out at render.
 * @param name - The key of this slot's node in the `nodes` map passed to `renderSlottedText`.
 * @returns The delimited marker string.
 */
export function slotMarker(name: string): string {
  return `${SLOT_DELIM}${name}${SLOT_DELIM}`;
}

/**
 * Split a localized string carrying slot markers and interpolate each slot's
 * React node at its marker position. Even indices are literal text; odd indices
 * are slot names resolved against `nodes`.
 * @param text - The localized string with `slotMarker(...)` markers embedded.
 * @param nodes - The React node to render for each slot name.
 * @returns The interleaved text + node sequence.
 */
export function renderSlottedText(
  text: string,
  nodes: Record<string, React.ReactNode>,
): React.ReactNode[] {
  return text.split(SLOT_PATTERN).map((part, i) =>
    i % 2 === 1 ? (
      <React.Fragment key={i}>{nodes[part] ?? ''}</React.Fragment>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
}

type Translate = (key: string, params?: Record<string, string | number | Date>) => string;
type Params = Readonly<Record<string, string | number>>;

/** The placeholders that carry words a user or the Agent wrote, or an address: a name, a file, a request, an email. */
const USER_WORDS = new Set([
  'actor', 'base', 'basis', 'contract', 'detail', 'document', 'email', 'entity', 'file', 'filename', 'from', 'host', 'inviterName', 'message', 'name',
  'newSlug', 'note', 'oldSlug', 'oldSpaceName', 'other', 'project', 'query', 'request', 'scenes', 'space', 'spaceName', 'studio', 'style',
  'targetName', 'to',
]);

/**
 * A translated sentence whose user-written parts each stand in a `<bdi>`, so a
 * name in another direction never reorders the words around it (inner#2466).
 * A message that branches on one of these placeholders keeps `t()`: here it
 * would branch on the marker.
 * @param t - The translator.
 * @param key - The message key.
 * @param params - The message's parameters.
 * @returns The sentence's words and names in order.
 */
export function withNames(t: Translate, key: string, params: Params = {}): React.ReactNode[] {
  return named(t, key, params, (name, value) => <bdi key={name}>{value}</bdi>);
}

/**
 * The same sentence on one line too narrow for it: each name is cut at its own
 * end, and a short one leaves its room to the others. It goes in an element with `flex whitespace-pre`.
 * @param t - The translator.
 * @param key - The message key.
 * @param params - The message's parameters.
 * @returns The sentence's words and names in order.
 */
export function cutNames(t: Translate, key: string, params: Params): React.ReactNode[] {
  return named(t, key, params, (name, value) => <span key={name} dir='auto' className='min-w-0 max-w-max flex-1 truncate'>{value}</span>);
}

/**
 * A translated sentence with a node for each part a user wrote.
 * @param t - The translator.
 * @param key - The message key.
 * @param params - The message's parameters.
 * @param node - Draws one of those parts from its placeholder and its words.
 * @returns The sentence's words and nodes in order.
 */
function named(t: Translate, key: string, params: Params, node: (name: string, value: string | number) => React.ReactNode): React.ReactNode[] {
  const names = Object.entries(params).filter(([name, value]) => USER_WORDS.has(name) && typeof value === 'string');
  return renderSlottedText(
    t(key, { ...params, ...Object.fromEntries(names.map(([name]) => [name, slotMarker(name)])) }),
    Object.fromEntries(names.map(([name, value]) => [name, node(name, value)])),
  );
}

/**
 * The words a sentence reads as on screen.
 * @param sentence - What `renderSlottedText` or `withNames` built.
 * @returns Its text.
 */
export function plainWords(sentence: React.ReactNode): string {
  if (Array.isArray(sentence)) return sentence.map(plainWords).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(sentence)) return plainWords(sentence.props.children);
  return typeof sentence === 'string' || typeof sentence === 'number' ? String(sentence) : '';
}
