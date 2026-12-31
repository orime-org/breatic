// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the running line says a call is doing (inner#1664).
 *
 * `web_fetch` declares `chat.tool.readingPages`, an ICU plural that names the
 * site when one page is being read and the count when several are. The line
 * reads both off the call's `pages` argument, which arrives as a half-built
 * object while the model is still writing it, so the site shows up as its
 * address does (plan §9 Z); until a first address parses, the count is 0 and
 * the sentence names no site.
 */

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setLocale, t } from '@breatic/shared';

import { ToolRunLine } from '@web/pages/project/chat/ToolRunLine';
import type { ToolCall } from '@web/pages/project/chat/types';
import { expectPartsApart } from '@web/test-utils/__tests__/one-piece';

/** The running line `web_fetch` declares. */
const READING = 'chat.tool.readingPages';

/**
 * A call in flight.
 * @param name - Which tool.
 * @param args - What it was called with so far.
 * @param runningLine - The sentence key it declared.
 * @returns The call.
 */
function running(name: string, args: ToolCall['args'], runningLine: string): ToolCall {
  return { id: `c-${name}`, name, args, status: 'pending', runningLine };
}

/** What the line says. */
const said = (): string | null => screen.getByTestId('tool-run-line').textContent;

describe('the line while web_fetch reads pages', () => {
  it('names the site and a count of one for one page', () => {
    render(<ToolRunLine call={running('web_fetch', { pages: [{ url: 'https://www.example.com/x' }] }, READING)} />);

    expect(said()).toBe('Reading www.example.com');
  });

  it('counts every page when several are read', () => {
    render(
      <ToolRunLine
        call={running(
          'web_fetch',
          {
            pages: [
              { url: 'https://a.example.com/1' },
              { url: 'https://b.example.com/2', start: 4000 },
              { url: 'https://c.example.com/3' },
            ],
          },
          READING,
        )}
      />,
    );

    expect(said()).toBe('Reading 3 web pages');
  });

  it.each<[string, ToolCall['args']]>([
    ['no pages yet', {}],
    ['pages that is not a list', { pages: 'https://www.example.com/x' }],
    ['a first link that is not a URL', { pages: [{ url: 'not a url' }] }],
    ['a first entry with no link yet', { pages: [{}] }],
    ['a first link cut before its host', { pages: [{ url: 'https:' }] }],
  ])('says neither site nor count for %s', (_label, args) => {
    render(<ToolRunLine call={running('web_fetch', args, READING)} />);

    expect(said()).toBe('Reading web pages');
  });
});

describe('the line while the arguments of web_fetch are still arriving', () => {
  it('names the site as far as its address has arrived, then the whole site', () => {
    const { rerender } = render(
      <ToolRunLine call={running('web_fetch', { pages: [{ url: 'https://www.exa' }] }, READING)} />,
    );
    expect(said()).toBe('Reading www.exa');

    rerender(<ToolRunLine call={running('web_fetch', { pages: [{ url: 'https://www.example.com/x' }] }, READING)} />);
    expect(said()).toBe('Reading www.example.com');
  });

  it('counts a second page as soon as its entry opens', () => {
    render(
      <ToolRunLine
        call={running('web_fetch', { pages: [{ url: 'https://a.example.com/1' }, {}] }, READING)}
      />,
    );

    expect(said()).toBe('Reading 2 web pages');
  });
});

describe('the line of a local Agent', () => {
  it('has a turning ring ahead of its words, where its steps have their marks', () => {
    render(<ToolRunLine local call={{ id: 'c1', name: 'local_command', args: { detail: 'pnpm build' }, status: 'pending' }} />);
    const line = screen.getByTestId('tool-run-line');
    expect(line.firstElementChild).toHaveClass('animate-spin', 'shrink-0');
    expect(line.querySelector('.chat-waiting-dot')).toBeNull();
  });
});

describe('the line while web_search runs', () => {
  it('says what it searches for', () => {
    render(<ToolRunLine call={running('web_search', { query: 'cyberpunk city' }, 'chat.tool.searching')} />);

    expect(said()).toBe('Searching for “cyberpunk city”');
  });
});

describe('the line in a sentence of either direction (inner#2466)', () => {
  it.each(['en', 'ar'])('sets the query and the site apart in %s', (locale) => {
    setLocale(locale);
    const { rerender } = render(<ToolRunLine call={running('web_search', { query: 'cyberpunk city' }, 'chat.tool.searching')} />);
    const line = screen.getByTestId('tool-run-line');
    expectPartsApart(line, t('chat.tool.searching', { query: 'cyberpunk city' }), ['cyberpunk city']);
    rerender(<ToolRunLine call={running('web_fetch', { pages: [{ url: 'https://www.example.com/x' }] }, READING)} />);
    expectPartsApart(line, t(READING, { host: 'www.example.com', count: 1 }), ['www.example.com']);
  });
});
