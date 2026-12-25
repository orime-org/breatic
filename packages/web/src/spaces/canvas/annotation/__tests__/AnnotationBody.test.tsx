// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { mentionMarkdown } from '@breatic/shared';
import { AnnotationBody } from '@web/spaces/canvas/annotation/AnnotationBody';

/**
 * Render some markdown and hand back the container to read tags off.
 * @param source - The annotation body as the author typed it.
 * @returns The rendered root element.
 */
const body = (source: string): HTMLElement => {
  const { container } = render(<AnnotationBody source={source} />);
  return container;
};

describe('the six marks an annotation understands', () => {
  it('draws bold, italic and strikethrough', () => {
    const el = body('**loud** and *soft* and ~~gone~~');
    expect(el.querySelector('strong')).toHaveTextContent('loud');
    expect(el.querySelector('em')).toHaveTextContent('soft');
    expect(el.querySelector('del')).toHaveTextContent('gone');
  });

  it('draws a link, and opens it away from the canvas', () => {
    // A canvas is a workspace with unsaved gestures in it. Following a link in
    // place would take the user off it, so the link opens elsewhere.
    body('see [the brief](https://example.com/brief)');
    const link = screen.getByRole('link', { name: 'the brief' });
    expect(link).toHaveAttribute('href', 'https://example.com/brief');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  });

  it('keeps the renderer own props off the element', () => {
    // The component override receives a `node` prop carrying the mdast node.
    // Spreading it onto the anchor puts `node="[object Object]"` in the DOM —
    // caught on a real board, not by any assertion above.
    body('see [the brief](https://example.com/brief)');
    expect(screen.getByRole('link')).not.toHaveAttribute('node');
  });

  it('carries the newline the author typed through to the DOM', () => {
    // Shift+Enter is offered as a line inside the note, and markdown treats a
    // single newline as a space. The character has to survive this far for the
    // stylesheet's `pre-wrap` to have anything to honour.
    const el = body('first line\nsecond line');
    expect(el.querySelector('p')?.textContent).toContain('\n');
  });

  it('names the scope the stylesheet writes against', () => {
    // Lists and links arrive with no appearance of their own — preflight takes
    // the markers and the link colour away — so the rules that put them back
    // hang off this class. Renamed here and nowhere else, the six marks
    // silently become four.
    expect(body('x').querySelector('.annotation-body')).not.toBeNull();
  });

  it('draws both kinds of list', () => {
    const bullets = body('- one\n- two');
    expect(bullets.querySelectorAll('ul li')).toHaveLength(2);
    const numbers = body('1. one\n2. two');
    expect(numbers.querySelectorAll('ol li')).toHaveLength(2);
  });
});

describe('what an annotation deliberately does not understand', () => {
  it('leaves a heading as the characters that were typed', () => {
    // Not dropped and not promoted: the user sees what the author typed, and
    // a 200px sticky never grows a page heading.
    const el = body('# not a heading');
    expect(el).toHaveTextContent('# not a heading');
    expect(el.querySelector('h1')).toBeNull();
  });

  it('leaves a fenced block as the characters that were typed', () => {
    const el = body('```\nnpm run dev\n```');
    expect(el.textContent).toContain('```');
    expect(el.textContent).toContain('npm run dev');
    expect(el.querySelector('pre')).toBeNull();
    expect(el.querySelector('code')).toBeNull();
  });

  it('leaves inline backticks, a quote and a rule as typed', () => {
    expect(body('run `pnpm dev` first')).toHaveTextContent('run `pnpm dev` first');
    expect(body('> quoted')).toHaveTextContent('> quoted');
    expect(body('---')).toHaveTextContent('---');
  });

  it('renders no image, whatever the author wrote', () => {
    const el = body('![shot](https://example.com/a.png)');
    expect(el.querySelector('img')).toBeNull();
    expect(el).toHaveTextContent('![shot](https://example.com/a.png)');
  });

  it('escapes inline HTML rather than rendering it', () => {
    const el = body('<b>not bold</b> <script>alert(1)</script>');
    expect(el.querySelector('b')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    expect(el).toHaveTextContent('<b>not bold</b>');
  });

  it('leaves a task list marker as the characters that were typed', () => {
    // A checkbox is not one of the six marks, so the marker goes back as
    // written — the same answer this file already pins for a heading, a fence
    // and a quote. Without it remark-gfm eats `[x]` into the item and done and
    // not-done reach the user as the same two words.
    const el = body('- [x] shipped\n- [ ] not shipped');
    expect(el).toHaveTextContent('[x] shipped');
    expect(el).toHaveTextContent('[ ] not shipped');
  });

  it('leaves an ordered task list its marker too', () => {
    // Both kinds of list are drawn, so both kinds carry the marker back.
    const el = body('1. [x] shipped\n2. [ ] not shipped');
    expect(el).toHaveTextContent('[x] shipped');
    expect(el).toHaveTextContent('[ ] not shipped');
  });

  it('keeps an ordinary list free of any marker', () => {
    const el = body('- plain one\n- plain two');
    expect(el.textContent).not.toContain('[');
  });
});

describe('a mention in a sticky (inner#2342)', () => {
  it('sizes a mention by the words around it (inner#2342 visual 5)', () => {
    const root = body(`ask ${mentionMarkdown('11111111-1111-4111-8111-111111111111', 'Ann')} now`);
    const chip = root.querySelector('[data-annotation-mention]')!;
    expect(chip.className).not.toMatch(/(^|\s)text-xs(\s|$)/);
    expect(chip.className).not.toContain('h-[18px]');
  });

  it('draws a mention as @name, not as a link', () => {
    const el = body('ask [@Ann](mention:11111111-1111-4111-8111-111111111111) now');
    expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent('@Ann');
    expect(el.querySelector('a')).toBeNull();
  });
});

describe('a mention of a name that holds markdown punctuation (inner#2342)', () => {
  it('draws the whole name in the chip and nothing around it', () => {
    for (const name of ['Ann [PM]', '*Ann*', 'x`y`']) {
      const el = body(`hi ${mentionMarkdown('11111111-1111-4111-8111-111111111111', name)} ok`);
      expect(el.textContent).toBe(`hi @${name} ok`);
      expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent(`@${name}`);
    }
  });
});

describe('a mention where markdown reads something a sticky does not draw (inner#2342)', () => {
  it('still draws the chip, and never the address behind it', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    for (const [before, shown] of [['great!', 'great!'], ['> quote ', '> quote '], ['# Notes ', '# Notes '], ['C:\\', 'C:']]) {
      const el = body(`${before}${mentionMarkdown(id, 'Bob')}`);
      expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent('@Bob');
      expect(el.textContent).toBe(`${shown}@Bob`);
      expect(el.textContent).not.toContain('mention:');
    }
  });

  it('draws a punctuated name whole when the mention is kept as typed', () => {
    const el = body(`# Notes ${mentionMarkdown('11111111-1111-4111-8111-111111111111', 'Ann [PM]')}`);
    expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent('@Ann [PM]');
  });
});

describe('a mention typed straight after a bare address (inner#2342)', () => {
  it('keeps the address a link and draws the mention as the chip', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    for (const [typed, href] of [['https://x.com', 'https://x.com'], ['www.example.com/', 'http://www.example.com/']]) {
      const el = body(`see ${typed}${mentionMarkdown(id, 'Bob')} ok`);
      expect(el.textContent).toBe(`see ${typed}@Bob ok`);
      expect(el.querySelector('a')).toHaveAttribute('href', href);
      expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent('@Bob');
    }
  });
});

describe('a mention is one token whatever markdown surrounds it (inner#2342)', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  it('keeps a bare address a link and the mention a chip, for names with spaces or trailing punctuation', () => {
    for (const name of ['Bob Smith', 'Bob.', 'Ann [PM]']) {
      const el = body(`see https://x.com${mentionMarkdown(id, name)} ok`);
      expect(el.querySelector('a')).toHaveAttribute('href', 'https://x.com');
      expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent(`@${name}`);
      expect(el.textContent).toBe(`see https://x.com@${name} ok`);
    }
  });

  it('reads the text after a mention as markdown, as it reads any text', () => {
    const el = body(`https://x.com${mentionMarkdown(id, 'Bob')} a \\* b &amp; c`);
    expect(el.textContent).toBe('https://x.com@Bob a * b & c');
  });

  it('draws a punctuated name whole after a backslash', () => {
    const el = body(`C:\\${mentionMarkdown(id, 'Ann [PM]')}`);
    expect(el.querySelector('[data-annotation-mention]')).toHaveTextContent('@Ann [PM]');
  });
});

describe('a mention keeps the name it was written with (inner#2342)', () => {
  it('shows each mention of one member by its own written name once they are off the roster', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const el = body(`${mentionMarkdown(id, 'Bob')} and ${mentionMarkdown(id, 'Robert <R> & 100%')}`);
    expect([...el.querySelectorAll('[data-annotation-mention]')].map((chip) => chip.textContent)).toEqual(['@Bob', '@Robert <R> & 100%']);
  });

  it('draws a token whose name does not decode, without failing the sticky', () => {
    const el = body('see <mention:11111111-1111-4111-8111-111111111111#%E0%A4%A> ok');
    expect(el.querySelector('[data-annotation-mention]')).not.toBeNull();
    expect(el.textContent).toContain('see');
  });
});

describe('the direction of what was written (inner#2466)', () => {
  it.each([
    ['a paragraph', 'Hello there.\n\nاستخدم نموذج Kling في اللقطة 3.', 'استخدم نموذج Kling في اللقطة 3.'],
    ['an English paragraph under an Arabic one', 'مرحبا\n\nMake it brighter, please!', 'Make it brighter, please!'],
    ['a list item', '- first shot\n- اللقطة الثانية', 'اللقطة الثانية'],
    ['a numbered item', '1. first shot\n2. اللقطة الثانية', 'اللقطة الثانية'],
    ['a heading kept as typed', 'Hello there.\n\n## المشهد الأول', '## المشهد الأول'],
  ])('%s follows its own words', (_, source, words) => {
    const block = [...body(source).querySelectorAll('p, li')].find((one) => one.textContent === words);
    expect(block).toHaveAttribute('dir', 'auto');
  });
});

describe('a size in an Arabic note (inner#2466)', () => {
  it('runs left to right, and the note keeps every character of it', () => {
    const el = body('- بمقاس 1920×1080 فقط');
    expect(el.querySelector('bdi[dir="ltr"]')?.textContent).toBe('1920×1080');
    expect(el.querySelector('li')?.textContent).toBe('بمقاس 1920×1080 فقط');
  });
});
