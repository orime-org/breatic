// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a turn that found pictures puts on the reply.
 *
 * One row of squares, however many were found: the row does not wrap and does
 * not scroll, so what it cannot fit goes behind a button that opens all of
 * them. A square is a square whatever shape the picture is -- a row of
 * differently-proportioned thumbnails reads as a mess rather than as a set.
 *
 * Every square, and the open view too, is drawn from the thumbnail address.
 * The original is carried alongside it and nothing draws from it: it is the
 * file, hosted by whoever published it, and this row is a view.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { ROW_SLOTS, planRow } from '@web/pages/project/chat/row-fit';
import { toChatMessage } from '@web/pages/project/chat/to-chat-message';
import type { UIMessage } from 'ai';

/**
 * A finished `search_images` call, as the protocol carries it.
 * @param output - What the tool answered with.
 * @returns The part.
 */
function shown(output: Record<string, unknown>): UIMessage['parts'][number] {
  return {
    type: 'tool-search_images',
    toolCallId: 'a',
    state: 'output-available',
    input: output,
    output,
  } as unknown as UIMessage['parts'][number];
}

afterEach(cleanup);

describe('reading the assets off a turn', () => {
  it('keeps both addresses and the page each was found on', () => {
    const message = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [
        shown({
          images: [
            {
              thumbnailUrl: 'https://thumb.example/1.jpg',
              imageUrl: 'https://i.example/1.png',
              pageUrl: 'https://page.example/1',
              title: 'A picture',
            },
          ],
        }),
      ],
    } as UIMessage);

    expect(message.assets).toEqual([
      {
        thumbnailUrl: 'https://thumb.example/1.jpg',
        imageUrl: 'https://i.example/1.png',
        pageUrl: 'https://page.example/1',
        title: 'A picture',
      },
    ]);
  });

  it('keeps an entry that carries only the address a square is drawn from', () => {
    // The square needs the thumbnail and nothing else. An entry the service
    // said less about than usual is still a picture the row can draw.
    const message = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [
        shown({
          images: [{ thumbnailUrl: 'https://thumb.example/1.jpg', title: 'Half an entry' }],
        }),
      ],
    } as UIMessage);

    expect(message.assets).toHaveLength(1);
    expect(message.assets?.[0]?.thumbnailUrl).toBe('https://thumb.example/1.jpg');
  });

  it('leaves out an entry with no thumbnail, rather than drawing a blank square', () => {
    // The square is drawn from the thumbnail and nothing else, so an entry
    // without one has nothing to draw. The two other addresses cannot stand in
    // for it: they are the original and the page, neither of which the panel
    // ever loads.
    const message = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [shown({ images: [{ imageUrl: 'https://i.example/1.png', title: 'No thumbnail' }] })],
    } as UIMessage);

    expect(message.assets).toBeUndefined();
  });

  it('leaves out an entry whose thumbnail is an empty string', () => {
    // Same ending as no address at all, by a different route: the square is
    // drawn from this field, and an empty one draws nothing while holding its
    // place in the row. The tool drops these before they are stored, so this
    // is the panel's own half of a guard written on both sides.
    const message = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [shown({ images: [{ thumbnailUrl: '', title: 'Empty address' }] })],
    } as UIMessage);

    expect(message.assets).toBeUndefined();
  });

  it('gives an entry with no title an empty one rather than passing undefined on', () => {
    // `title` reaches the square's label and the open box's header. Absent, it
    // reads there as the word "undefined".
    const message = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [shown({ images: [{ thumbnailUrl: 'https://thumb.example/1.jpg' }] })],
    } as UIMessage);

    expect(message.assets?.[0]?.title).toBe('');
  });
});

describe('the row of assets', () => {
  /**
   * A reply carrying that many pictures.
   * @param n - How many.
   * @returns The message.
   */
  const withImages = (n: number): Parameters<typeof MessageBubble>[0]['message'] => ({
    id: 'm',
    role: 'assistant',
    content: 'here they are',
    assets: Array.from({ length: n }, (_, i) => ({
      thumbnailUrl: `https://thumb.example/${String(i)}.jpg`,
      imageUrl: `https://i.example/${String(i)}.png`,
      pageUrl: `https://page.example/${String(i)}`,
      title: `Picture ${String(i)}`,
    })),
  });

  it('names each square after the picture in it, and the count after its own words', () => {
    // The picture carries `alt=''`, so the square's name is all there is. The
    // two kinds of square arrive at one differently -- a picture's comes from
    // the title beside it, the count's from the text drawn over it -- and the
    // square they share has no way of telling which it is holding.
    render(<MessageBubble message={withImages(8)} />);

    const squares = screen.getAllByTestId('asset-thumb');
    expect(squares.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Picture 0',
      'Picture 1',
      'Picture 2',
    ]);
    const more = screen.getByTestId('asset-row-more');
    expect(more.getAttribute('aria-label')).toBeNull();
    expect(more.textContent).toContain('5');
  });

  it('draws each one as a square, cropped to fill it', () => {
    render(<MessageBubble message={withImages(1)} />);

    const image = screen.getByTestId('asset-thumb').querySelector('img');
    expect(image?.className).toContain('object-cover');
  });

  it('neither wraps nor scrolls, and puts the rest behind a button', async () => {
    render(<MessageBubble message={withImages(8)} />);

    const row = screen.getByTestId('asset-row');
    expect(row.className).not.toMatch(/flex-wrap|overflow-x-auto/);
    await userEvent.click(screen.getByTestId('asset-row-more'));
    expect(screen.getAllByTestId('asset-box-thumb').length).toBe(8);
  });

  it('draws the squares at the size the row divided its room into', () => {
    // The count of slots is what is fixed; the size follows from the column,
    // so a wider column gets larger pictures rather than more of them. Written
    // as a style because the figure is arithmetic, not a class.
    render(<MessageBubble message={withImages(8)} />);

    const squares = screen.getAllByTestId('asset-thumb');
    expect(squares.length).toBe(ROW_SLOTS - 1);
    const expected = planRow(8, 0, 8).sizePx;
    for (const square of squares) {
      expect(square.style.width).toBe(`${String(expected)}px`);
      expect(square.style.height).toBe(`${String(expected)}px`);
    }
    expect(screen.getByTestId('asset-row-more').style.width).toBe(`${String(expected)}px`);
  });

  it('leaves the focus ring room to paint, rather than clipping it away', () => {
    // The ring is a 1px outset shadow and the row is exactly as tall as the
    // squares in it, so a clip on the row takes the whole indicator off three
    // sides of every square.
    render(<MessageBubble message={withImages(8)} />);

    expect(screen.getByTestId('asset-row').className).not.toMatch(/overflow-hidden/);
  });

  it('fills the button the way a square is filled, not the way the panel is', () => {
    // A picture loads into it like into any other square, so until it arrives
    // the button shows the same recess the rest of the row does. The panel's
    // own colour showing through would make one square in four a hole.
    render(<MessageBubble message={withImages(8)} />);

    expect(screen.getByTestId('asset-row-more').className).toContain('bg-muted');
  });

  it('stands the count on the first picture it stands for', () => {
    // The number counts pictures, so it is drawn over one of them: the first
    // the row had no slot for. An empty square counts them from nowhere.
    render(<MessageBubble message={withImages(8)} />);

    const more = screen.getByTestId('asset-row-more');
    const under = more.querySelector('img');

    // Four slots, three squares drawn, so the first one left over is index 3.
    expect(under).not.toBeNull();
    expect(under?.getAttribute('src')).toBe('https://thumb.example/3.jpg');
  });

  it('lays a scrim over that picture, so the number stays readable on it', () => {
    // Whatever the picture is -- snow, a white wall -- the number has to be
    // read against it, and the picture is not ours to choose.
    render(<MessageBubble message={withImages(8)} />);

    const scrim = screen.getByTestId('asset-row-more-scrim');

    // The value, because the question is how dark it is. Over white -- snow, a
    // white wall, the recess the picture loads onto -- 45% comes to #8c8c8c and
    // white text on it is 3.36:1, under the 4.5:1 that 12px at 500 needs; 50%
    // is 3.98; 55% is 4.74.
    expect(scrim.className).toContain('bg-black/55');

    // And that it lies over the whole picture: a scrim of the right darkness
    // sitting beside what it is meant to darken leaves the number on the bare
    // photograph, which is the case this test exists for.
    expect(scrim.className).toContain('absolute');
    expect(scrim.className).toContain('inset-0');

    // `inset-0` is measured from the nearest positioned ancestor, so the
    // square has to be the one: without it the scrim and the number spread
    // over whatever box above happens to be positioned.
    expect(scrim.parentElement?.className).toContain('relative');
  });

  it('insets the picture in the strip, so the ring around the current one reads', async () => {
    // The ring is 1px of `--color-active-border`, which is the muted
    // foreground: a hairline of mid grey. Measured in a browser, a picture
    // drawn to the padding box leaves it fully visible -- 38px inside a 40px
    // button -- so what it was missing is contrast, not room. Two pixels of
    // the panel behind it put a known colour on the inner side of the line.
    render(<MessageBubble message={withImages(3)} />);
    await userEvent.click(screen.getAllByTestId('asset-thumb')[0] as HTMLElement);

    const thumbs = screen.getAllByTestId('asset-box-thumb');

    // Told apart from zero, because `p-0` is a prefix of `p-0.5` and a looser
    // match would pass on the very thing this replaced.
    expect(thumbs[0]?.className).toContain('p-0.5');
    expect(thumbs[0]?.className).not.toMatch(/\bp-0(?![.\d])/);

    // And the picture carries its own corner: the clip that rounds the others
    // belongs to the button, and inset by 2px the picture no longer reaches
    // it. Measured in a browser: at `p-0` the picture's corner pixel is
    // clipped away, at `p-0.5` it is the picture -- square.
    const inStrip = thumbs[0]?.querySelector('img');
    expect(inStrip?.className).toContain('rounded-chrome-sm');

    // The ring itself, which is the whole of what says which one is being
    // viewed: the inset and the corner only make it easier to read.
    expect(thumbs[0]?.className).toContain('border-active-border');
    expect(thumbs[1]?.className).toContain('border-transparent');
  });

  it('opens one for a proper look, with the rest along the bottom', async () => {
    render(<MessageBubble message={withImages(3)} />);

    await userEvent.click(screen.getAllByTestId('asset-thumb')[0]!);

    expect(screen.getByTestId('asset-box')).toBeInTheDocument();
    expect(screen.getAllByTestId('asset-box-thumb')).toHaveLength(3);
    expect(screen.getAllByTestId('asset-box-thumb')[0]).toHaveAttribute('aria-current', 'true');
  });

  it('cuts the title of the one shown at the end of its own words (inner#2466)', async () => {
    render(<MessageBubble message={withImages(1)} />);
    await userEvent.click(screen.getByTestId('asset-thumb'));
    const title = within(screen.getByTestId('asset-box')).getByRole('heading', { name: 'Picture 0' });
    expect(title).toHaveAttribute('dir', 'auto');
    expect(title).toHaveClass('truncate');
    expect(title.childElementCount).toBe(0);
  });

  it('is the same size whatever the column around it is doing', async () => {
    // The box a reply opens stands on its own: user 2026-09-05 settled that it
    // is not laid out against the agent column, so nothing about the column
    // reaches its geometry.
    render(<MessageBubble message={withImages(3)} />);

    await userEvent.click(screen.getAllByTestId('asset-thumb')[0]!);

    const box = screen.getByTestId('asset-box');
    expect(box.className).toMatch(/w-\[520px\]/);
    expect(box.className).toMatch(/h-\[560px\]/);
    expect(box.className).not.toMatch(/inset-4/);
  });

  it('opens at the first one behind the button, not back at the start', async () => {
    render(<MessageBubble message={withImages(8)} />);

    const drawn = screen.getAllByTestId('asset-thumb').length;
    await userEvent.click(screen.getByTestId('asset-row-more'));

    expect(screen.getAllByTestId('asset-box-thumb')[drawn]).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('is absent on a turn that found none', () => {
    render(<MessageBubble message={{ id: 'm', role: 'assistant', content: 'answer' }} />);

    expect(screen.queryByTestId('asset-row')).not.toBeInTheDocument();
  });
});

describe('getting the user back where they were', () => {
  /**
   * A reply carrying that many pictures.
   * @param n - How many.
   * @returns The message.
   */
  const withImages = (n: number): Parameters<typeof MessageBubble>[0]['message'] => ({
    id: 'm',
    role: 'assistant',
    content: 'here they are',
    assets: Array.from({ length: n }, (_, i) => ({
      thumbnailUrl: `https://thumb.example/${String(i)}.jpg`,
      imageUrl: `https://i.example/${String(i)}.png`,
      pageUrl: `https://page.example/${String(i)}`,
      title: `Picture ${String(i)}`,
    })),
  });

  // 框是从状态开的，不是从 Radix 的 Trigger 开的，而 Radix 的 dialog 关闭时
  // 只把焦点交给 triggerRef（@radix-ui/react-dialog@1.1.23 dist/index.mjs:154）。
  // 没有 trigger 就没人接，键盘用户按完 Escape 焦点落到 body，要从头 Tab 回来。
  it('puts focus back on the square that opened the box', async () => {
    render(<MessageBubble message={withImages(3)} />);
    const thumb = screen.getAllByTestId('asset-thumb')[0]!;
    thumb.focus();

    await userEvent.click(thumb);
    expect(screen.getByTestId('asset-box')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByTestId('asset-box')).toBeNull());
    expect(document.activeElement).toBe(thumb);
  });

  it('puts focus back on the button when the box was opened from it', async () => {
    render(<MessageBubble message={withImages(20)} />);
    const more = screen.getByTestId('asset-row-more');
    more.focus();

    await userEvent.click(more);
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByTestId('asset-box')).toBeNull());
    expect(document.activeElement).toBe(more);
  });
});

describe('which address a square is drawn from', () => {
  /**
   * One picture, whose two addresses are told apart by their host.
   * @returns The message.
   */
  const onePicture = (): Parameters<typeof MessageBubble>[0]['message'] => ({
    id: 'm',
    role: 'assistant',
    content: 'here it is',
    assets: [
      {
        thumbnailUrl: 'https://thumb.example/1.jpg',
        imageUrl: 'https://original.example/1.png',
        pageUrl: 'https://page.example/1',
        title: 'A picture',
      },
    ],
  });

  it('draws the square from the thumbnail', () => {
    // The original is whatever the site that published it hosts -- full size,
    // and reached over a connection nothing here controls. A row of them is a
    // row of full-size downloads to fill a square under a hundred pixels wide.
    render(<MessageBubble message={onePicture()} />);

    const image = screen.getByTestId('asset-thumb').querySelector('img');
    expect(image).toHaveAttribute('src', 'https://thumb.example/1.jpg');
  });

  it('draws the open view from the thumbnail too', async () => {
    // user 2026-09-11: "前端整个来讲都是用缩略图的 URL". Opening one is still
    // the frontend, so it shows the 500px wide copy rather than the original.
    render(<MessageBubble message={onePicture()} />);

    await userEvent.click(screen.getByTestId('asset-thumb'));

    const box = screen.getByTestId('asset-box');
    const stage = box.querySelector('img[alt="A picture"]');
    expect(stage).toHaveAttribute('src', 'https://thumb.example/1.jpg');

    // The strip along the bottom is drawn from the same address. It holds
    // every picture at once, so an original there is N full-size downloads.
    for (const img of box.querySelectorAll('[data-testid="asset-box-thumb"] img')) {
      expect(img).toHaveAttribute('src', 'https://thumb.example/1.jpg');
    }
  });
});
