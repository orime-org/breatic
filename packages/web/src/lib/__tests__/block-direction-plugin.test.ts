// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A size such as 1920×1080 keeps its order in a right-to-left sentence
 * (inner#2466): the plugin the Agent's replies and the annotations share sets
 * each one apart as `<bdi dir="ltr">`.
 */
import type { Element, ElementContent, Root } from 'hast';
import { describe, expect, it } from 'vitest';

import { blockDirectionPlugin } from '@web/lib/block-direction-plugin';

/**
 * An element of a tree.
 * @param tagName - Its tag.
 * @param children - What is in it; a string is a text.
 * @returns The element.
 */
function el(tagName: string, ...children: (ElementContent | string)[]): Element {
  return { type: 'element', tagName, properties: {}, children: children.map((one) => (typeof one === 'string' ? { type: 'text', value: one } : one)) };
}

/**
 * A tree as text, each `<bdi dir="ltr">` in angle brackets and any other tag by its name.
 * @param node - The tree.
 * @returns The text.
 */
function written(node: Root | ElementContent): string {
  if (node.type === 'text') return node.value;
  if (!('children' in node)) return '';
  const inside = node.children.map((child) => written(child as ElementContent)).join('');
  if (node.type === 'root' || /^(?:p|h[1-6]|li|td|th|ul|ol|table|tr|tbody)$/.test(node.tagName)) return inside;
  if (node.tagName === 'bdi') return node.properties['dir'] === 'ltr' ? `⟨${inside}⟩` : `<bdi without ltr>${inside}`;
  return `<${node.tagName}>${inside}</${node.tagName}>`;
}

/**
 * Run the plugin over some blocks.
 * @param blocks - The blocks.
 * @returns The tree as text.
 */
function marked(...blocks: Element[]): string {
  const tree: Root = { type: 'root', children: blocks };
  blockDirectionPlugin()(tree);
  return written(tree);
}

describe('sizes in prose', () => {
  it.each([
    ['a size in a sentence', 'بمقاس 1920×1080 فقط', 'بمقاس ⟨1920×1080⟩ فقط'],
    ['a size with spaces', 'بمقاس 1920 × 1080 فقط', 'بمقاس ⟨1920 × 1080⟩ فقط'],
    ['an asterisk', 'بمقاس 1920*1080 فقط', 'بمقاس ⟨1920*1080⟩ فقط'],
    ['an asterisk with spaces', 'بمقاس 1920 * 1080 فقط', 'بمقاس ⟨1920 * 1080⟩ فقط'],
    ['three factors', 'صندوق 10×20×30 سم', 'صندوق ⟨10×20×30⟩ سم'],
    ['three factors with spaces', 'صندوق 10 × 20 × 30 سم', 'صندوق ⟨10 × 20 × 30⟩ سم'],
    ['two sizes in one sentence', 'من 1920×1080 إلى 3840×2160 الآن', 'من ⟨1920×1080⟩ إلى ⟨3840×2160⟩ الآن'],
    ['a size against a bracket and a comma', '(16:9، 1920×1080)', '(16:9، ⟨1920×1080⟩)'],
    ['a size that is the whole text', '1920×1080', '⟨1920×1080⟩'],
    ['a size in an English sentence', 'at 1920×1080 only', 'at ⟨1920×1080⟩ only'],
  ])('sets apart %s, its text unchanged', (_, text, shown) => {
    expect(marked(el('p', text))).toBe(shown);
    expect(shown.replace(/[⟨⟩]/g, '')).toBe(text);
  });

  it('sets a size apart wherever prose holds it', () => {
    expect(marked(
      el('h2', 'مقاس 1920×1080'),
      el('ul', el('li', el('p', 'لقطة ', el('strong', 'بمقاس 1280×720')))),
      el('table', el('tbody', el('tr', el('td', '640×480')))),
    )).toBe('مقاس ⟨1920×1080⟩لقطة <strong>بمقاس ⟨1280×720⟩</strong>⟨640×480⟩');
  });

  it.each([
    ['a ratio', 'بنسبة 16:9 فقط'],
    ['a size with the letter x, which shows right', 'بمقاس 1920x1080 فقط'],
    ['a sign with a number on one side only', 'كرر المشهد 3× ثم توقف × 2 مرات'],
    ['two numbers a list of words stands between', '3 لقطات × 4 مشاهد'],
  ])('leaves %s alone', (_, text) => {
    expect(marked(el('p', text))).toBe(text);
  });

  it('touches nothing inside code, on its own line or in a sentence', () => {
    expect(marked(
      el('p', 'اكتب ', el('code', 'size=1920×1080'), ' ثم 640×480'),
      el('pre', el('code', el('span', '1920×1080'), '\n10 * 20')),
    )).toBe('اكتب <code>size=1920×1080</code> ثم ⟨640×480⟩<pre><code><span>1920×1080</span>\n10 * 20</code></pre>');
  });
});
