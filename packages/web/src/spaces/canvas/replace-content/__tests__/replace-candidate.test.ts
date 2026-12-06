// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which nodes a Replace pick may take its content from (inner#2329, design 7.1).
 * The pick paints and the click accepts through this one rule.
 */

import { describe, expect, it } from 'vitest';

import { replaceCandidate } from '@web/spaces/canvas/replace-content/replace-candidate';

/**
 * A node as the canvas renders it.
 * @param id - Its id.
 * @param type - Its type.
 * @param content - Its content, if any.
 * @returns The node.
 */
function node(id: string, type: string, content?: string): { id: string; type: string; data: Record<string, unknown> } {
  return { id, type, data: content === undefined ? {} : { content } };
}

const NO_WORDS: ReadonlyMap<string, string> = new Map();

describe('replaceCandidate', () => {
  it.each(['image', 'video', 'audio'])('takes a %s node of the same type holding other content', (type) => {
    expect(replaceCandidate(node('b', type, 'b.bin'), node('a', type, 'a.bin'), NO_WORDS)).toBe(true);
  });

  it('takes any node of the type with content when the target is empty', () => {
    expect(replaceCandidate(node('b', 'image', 'b.png'), node('a', 'image'), NO_WORDS)).toBe(true);
  });

  it('refuses the target itself', () => {
    const a = node('a', 'image', 'a.png');
    expect(replaceCandidate(a, a, NO_WORDS)).toBe(false);
  });

  it('refuses a node of another type', () => {
    expect(replaceCandidate(node('b', 'video', 'b.mp4'), node('a', 'image', 'a.png'), NO_WORDS)).toBe(false);
  });

  it('refuses an empty node', () => {
    expect(replaceCandidate(node('b', 'image'), node('a', 'image', 'a.png'), NO_WORDS)).toBe(false);
    expect(replaceCandidate(node('b', 'image', ''), node('a', 'image', 'a.png'), NO_WORDS)).toBe(false);
  });

  it('refuses a node holding the same content', () => {
    expect(replaceCandidate(node('b', 'image', 'same.png'), node('a', 'image', 'same.png'), NO_WORDS)).toBe(false);
  });

  it('refuses node kinds that keep no history', () => {
    expect(replaceCandidate(node('b', 'group', 'x'), node('a', 'group', 'y'), NO_WORDS)).toBe(false);
  });

  it('judges a text node by the words of its body', () => {
    const words = new Map([
      ['a', 'old words'],
      ['b', 'new words'],
      ['same', 'old words'],
      ['blank', '   '],
    ]);
    expect(replaceCandidate(node('b', 'text'), node('a', 'text'), words)).toBe(true);
    expect(replaceCandidate(node('same', 'text'), node('a', 'text'), words)).toBe(false);
    expect(replaceCandidate(node('blank', 'text'), node('a', 'text'), words)).toBe(false);
    expect(replaceCandidate(node('none', 'text'), node('a', 'text'), words)).toBe(false);
  });
});
