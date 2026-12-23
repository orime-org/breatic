// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, it, expect, vi } from 'vitest';
import { renderHook, screen, fireEvent } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import userEvent from '@testing-library/user-event';

import { resetPreviewRecords, usePreviewWidth } from '@web/lib/preview-src';
import { ImageNode } from '@web/spaces/canvas/nodes/ImageNode';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { canvasSessions } from '@web/stores/canvas-session';
import { NodeZoomedPastPreviewContext } from '@web/spaces/canvas/nodes/_shared/preview-zoom';

/**
 * jsdom never decodes images, so `naturalWidth`/`naturalHeight` stay 0. Stub
 * them on the element and fire the load event to exercise the onLoad read path.
 * @param img - The image element to stub.
 * @param width - The intrinsic width to report.
 * @param height - The intrinsic height to report.
 * @returns Nothing.
 */
function fireImageLoad(img: HTMLElement, width: number, height: number): void {
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', {
    value: height,
    configurable: true,
  });
  fireEvent.load(img);
}

describe('ImageNode', () => {
  it('renders placeholder when no url', () => {
    renderWithTooltips(<ImageNode data={{ handling: false }} />);
    expect(screen.getByTestId('node-placeholder')).toBeInTheDocument();
  });

  // inner#1303 §6.7: a tool's result node is built with the size its picture
  // will have; until the picture arrives it holds that shape, and it shows no
  // pixel size for a picture that is not there.
  it('holds the planned shape and shows no pixel size while it waits for its picture', () => {
    renderWithTooltips(<ImageNode data={{ handling: false, width: 1600, height: 400 }} />);
    expect(screen.getByTestId('node-content-empty').style.aspectRatio).toBe('1600 / 400');
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  it('renders the image when url is present', () => {
    renderWithTooltips(
      <ImageNode
        data={{ content: 'https://e.com/x.jpg', handling: false }}
      />,
    );
    expect(
      screen.getByTestId('image-node-img').getAttribute('src'),
    ).toBe('https://e.com/x.jpg');
  });

  it('lays the picture on the transparency checkerboard, so a transparent one reads as such', () => {
    renderWithTooltips(<ImageNode data={{ content: 'https://e.com/layer.png', handling: false }} />);
    expect(screen.getByTestId('image-node-img').style.backgroundImage).toContain('repeating-conic-gradient');
  });

  // The media must not touch the shell's 1px border: with no inset the image
  // edge and the border line merge into one, and the node's boundary stops
  // reading as a boundary (user 2026-07-29). The hover preview card already
  // insets its image by 4px (`HoverCardContent`'s `p-1`); this matches it.
  it('insets the image from the shell border', () => {
    renderWithTooltips(
      <ImageNode
        data={{ content: 'https://e.com/x.jpg', handling: false }}
      />,
    );
    const media = screen.getByTestId('node-media-inset');
    expect(media.className).toContain('p-1');
    expect(media).toContainElement(screen.getByTestId('image-node-img'));
  });

  it('keeps showing its image while a task runs on it', () => {
    renderWithTooltips(
      <ImageNode
        data={{ content: 'https://e.com/x', handling: true }}
      />,
    );
    expect(screen.getByTestId('image-node-img')).toBeInTheDocument();
  });

  it('DOUBLE-clicking placeholder fires onActivate (opens upload); a single click does not', async () => {
    const user = userEvent.setup();
    const onActivate = vi.fn();
    renderWithTooltips(
      <ImageNode
        data={{ handling: false }}
        onActivate={onActivate}
      />,
    );
    const ph = screen.getByTestId('node-placeholder');
    await user.click(ph);
    expect(onActivate).not.toHaveBeenCalled();
    await user.dblClick(ph);
    expect(onActivate).toHaveBeenCalled();
  });

  // #1772: onlyRenderVisibleElements culls offscreen nodes AFTER the initial
  // mount, but the initial mount renders every node once (xyflow #3883) — an
  // eager <img> would start fetching every image in the space on load. Native
  // lazy loading defers offscreen fetches to viewport proximity.
  it('the image is viewport-lazy and decodes off the main thread (#1772)', () => {
    renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/x.jpg' }}
      />,
    );
    const img = screen.getByTestId('image-node-img');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
  });

  it('the shell clips the filled image - no corner gap (#1550 follow-up)', () => {
    renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'blob:img' }}
      />,
    );
    // Concentric-radius geometry: the shell is rounded-sm (6px) + 1px border,
    // so a child carrying its own 6px radius would curve faster than the
    // border's inner arc and open a gap in all four corners. The shell clips
    // every child to its rounded box; the img carries NO radius.
    //
    // Since 2026-07-29 the media is also inset 4px (NodeMediaInset), so it no
    // longer reaches those corners and the clip does not engage — but both
    // properties are kept: remove the inset and the clip is load-bearing
    // again, and a radius on the img would be wrong either way.
    expect(screen.getByTestId('image-node').className).toContain(
      'overflow-hidden',
    );
    expect(screen.getByTestId('image-node-img').className).not.toContain(
      'rounded',
    );
  });

  // #1616: non-empty image nodes show their pixel resolution top-right once the
  // image loads; read from the DOM (naturalWidth/Height), no data-model field.
  it('shows the resolution badge after the image loads (#1616)', () => {
    renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/x.jpg' }}
      />,
    );
    fireImageLoad(screen.getByTestId('image-node-img'), 1920, 1080);
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent(
      '1920×1080',
    );
  });

  it('empty image node shows no resolution badge (#1616)', () => {
    renderWithTooltips(<ImageNode data={{ handling: false }} />);
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  it('no badge before the image loads — broken/loading src (#1616)', () => {
    renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/x.jpg' }}
      />,
    );
    // No load event fired (still loading, or onError for a broken src).
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  // The ledger row was measured at ingest (#209), so the badge no longer waits
  // for the browser to decode the image. Two nodes on the same asset show the
  // same number, and a node that has not scrolled into view shows one at all.
  it('shows the resolution the node already carries, before any load (#209)', () => {
    renderWithTooltips(
      <ImageNode
        data={{
          handling: false,
          content: 'https://e.com/x.jpg',
          width: 1920,
          height: 1080,
        }}
      />,
    );
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent(
      '1920×1080',
    );
  });

  it('still measures the DOM when the node carries no numbers (#209)', () => {
    renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/x.jpg' }}
      />,
    );
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
    fireImageLoad(screen.getByTestId('image-node-img'), 800, 600);
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent(
      '800×600',
    );
  });

  it('ignores a lone dimension, which describes no frame (#209)', () => {
    renderWithTooltips(
      <ImageNode
        data={{
          handling: false,
          content: 'https://e.com/x.jpg',
          width: 1920,
        }}
      />,
    );
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  it('keeps the ledger numbers when the decoded image disagrees (#209)', () => {
    renderWithTooltips(
      <ImageNode
        data={{
          handling: false,
          content: 'https://e.com/x.jpg',
          width: 1920,
          height: 1080,
        }}
      />,
    );
    // Both were measured over the same bytes, so a disagreement means the
    // browser is showing something else — a re-encoded variant, a proxy. The
    // ledger is what every other user of this asset sees.
    fireImageLoad(screen.getByTestId('image-node-img'), 800, 600);
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent(
      '1920×1080',
    );
  });

  it('resets the badge when the content URL changes (no stale value) (#1616)', () => {
    const { rerender } = renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/a.jpg' }}
      />,
    );
    fireImageLoad(screen.getByTestId('image-node-img'), 1920, 1080);
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent(
      '1920×1080',
    );
    // Swap the image: the badge must clear until the NEW image loads, never
    // showing the previous image's dimensions.
    rerender(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/b.jpg' }}
      />,
    );
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  // Regenerating a loaded node in place flips status to 'handling' while
  // keeping the SAME content URL. The image stays on screen through it
  // (user 2026-09-06), so the badge describes what is actually shown and
  // stays with it.
  it('keeps the badge on the image it is describing through a task (#1616)', () => {
    const { rerender } = renderWithTooltips(
      <ImageNode
        data={{ handling: false, content: 'https://e.com/x.jpg' }}
      />,
    );
    fireImageLoad(screen.getByTestId('image-node-img'), 1920, 1080);
    expect(screen.getByTestId('node-resolution-badge')).toBeInTheDocument();
    rerender(
      <ImageNode
        data={{ handling: true, content: 'https://e.com/x.jpg' }}
      />,
    );
    expect(screen.getByTestId('node-resolution-badge')).toBeInTheDocument();
  });
});

// inner#888 A10: a rotate & flip panel open on the node previews its result
// on the picture, and only on that node.
describe('ImageNode orientation preview', () => {
  afterEach(() => canvasSessions.of('').getState().closeActivePanel());

  /**
   * The node inside its id context, holding a 1600×1000 picture.
   * @param id - The node's id.
   */
  function mountNode(id: string): void {
    renderWithTooltips(
      <NodeIdContext.Provider value={id}>
        <ImageNode data={{ handling: false, content: 'https://e.com/x.jpg', width: 1600, height: 1000 }} />
      </NodeIdContext.Provider>,
    );
  }

  it('turns the picture while the panel holds a turn', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.rotate', {
      sourceContent: 'https://e.com/x.jpg',
      params: { orient: { turns: 1, flipX: false, flipY: false } },
    });
    mountNode('n1');
    expect(screen.getByTestId('image-node-img').parentElement?.style.transform).toBe('scale(1, 1) rotate(90deg) scale(0.625)');
  });

  it('leaves another node alone', () => {
    canvasSessions.of('').getState().openMiniTool('n1', 'image.rotate', {
      sourceContent: 'https://e.com/x.jpg',
      params: { orient: { turns: 1, flipX: false, flipY: false } },
    });
    mountNode('n2');
    expect(screen.getByTestId('image-node-img').parentElement?.style.transform).toBe('');
  });
});

// A node shows the preview (at most 576 wide) stored beside its image, and keeps the
// original's size for its badge and its placeholder (inner#1320).
describe('ImageNode with a stored image', () => {
  const UUID = '18f58aed-b802-4243-a8ea-02d377de9679';
  const STORED = `https://resource-dev.breatic.cc/image/2026-09-30/1_${UUID}.png`;

  it('shows the preview when it knows the image size', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    const img = screen.getByTestId('image-node-img');

    expect(img.getAttribute('src')).toBe(`${STORED}.preview.webp`);
    // The browser sizes the box off these before a byte arrives.
    expect(img.getAttribute('width')).toBe('4096');
    expect(img.getAttribute('height')).toBe('2048');
  });

  // The canvas compares the node against this, so the switch to the original
  // follows the preview the container actually wrote (inner#1320 round 5).
  it('records how wide its preview is once the preview loads', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 1080, height: 64800, handling: false }}
      />,
    );
    const width = renderHook(() => usePreviewWidth(STORED));

    fireImageLoad(screen.getByTestId('image-node-img'), 273, 16383);

    expect(width.result.current).toBe(273);
  });

  it('keeps the original size on the badge after the preview loads', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    fireImageLoad(screen.getByTestId('image-node-img'), 576, 288);

    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent('4096');
  });

  it('shows the original and measures it when it knows no size', () => {
    resetPreviewRecords();
    renderWithTooltips(<ImageNode data={{ content: STORED, handling: false }} />);
    const img = screen.getByTestId('image-node-img');

    expect(img.getAttribute('src')).toBe(STORED);
    expect(img.hasAttribute('width')).toBe(false);
    fireImageLoad(img, 1200, 800);
    expect(screen.getByTestId('node-resolution-badge')).toHaveTextContent('1200');
  });

  it('falls back to the original when the preview is missing', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    fireEvent.error(screen.getByTestId('image-node-img'));

    expect(screen.getByTestId('image-node-img').getAttribute('src')).toBe(STORED);
  });
});

describe('ImageNode zoomed past its preview (inner#1320)', () => {
  const UUID = '18f58aed-b802-4243-a8ea-02d377de9679';
  const STORED = `https://resource-dev.breatic.cc/image/2026-09-30/1_${UUID}.png`;
  const DATA = { content: STORED, width: 4096, height: 2048, handling: false } as const;

  /**
   * The node under a given zoom answer from the canvas.
   * @param past - Whether the canvas says the node is past its preview.
   * @returns The element tree.
   */
  function zoomed(past: boolean): React.JSX.Element {
    return (
      <NodeZoomedPastPreviewContext.Provider value={past}>
        <ImageNode data={DATA} />
      </NodeZoomedPastPreviewContext.Provider>
    );
  }

  it('shows only the preview while the canvas is not zoomed past it', () => {
    resetPreviewRecords();
    renderWithTooltips(zoomed(false));

    expect(screen.queryByTestId('image-node-original')).toBeNull();
  });

  it('lays the original over the preview and shows it once it loads', () => {
    resetPreviewRecords();
    renderWithTooltips(zoomed(true));
    const original = screen.getByTestId('image-node-original');

    expect(original.getAttribute('src')).toBe(STORED);
    expect(original.className).toContain('opacity-0');
    // The preview stays underneath until the original is ready.
    expect(screen.getByTestId('image-node-img').getAttribute('src')).toBe(`${STORED}.preview.webp`);

    fireImageLoad(original, 4096, 2048);
    expect(screen.getByTestId('image-node-original').className).not.toContain('opacity-0');
  });

  // inner#1472: the stretched preview is not shown while the original loads.
  it('hides the preview behind a skeleton until the original loads', () => {
    resetPreviewRecords();
    const { rerender } = renderWithTooltips(zoomed(false));
    fireImageLoad(screen.getByTestId('image-node-img'), 576, 288);
    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();

    rerender(zoomed(true));
    expect(screen.getByTestId('image-node-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('image-node-img').className).toContain('opacity-0');

    fireImageLoad(screen.getByTestId('image-node-original'), 4096, 2048);
    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();
  });

  it('goes back to the preview when the original fails', () => {
    resetPreviewRecords();
    renderWithTooltips(zoomed(true));
    fireImageLoad(screen.getByTestId('image-node-img'), 576, 288);
    fireEvent.error(screen.getByTestId('image-node-original'));

    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();
    expect(screen.queryByTestId('image-node-original')).toBeNull();
    expect(screen.getByTestId('image-node-img').className).not.toContain('opacity-0');
  });

  it('keeps the original after the canvas zooms back out', () => {
    resetPreviewRecords();
    const { rerender } = renderWithTooltips(zoomed(true));
    rerender(zoomed(false));

    expect(screen.getByTestId('image-node-original').getAttribute('src')).toBe(STORED);
  });

  it('shows the preview of a new image after zooming back out', () => {
    resetPreviewRecords();
    const { rerender } = renderWithTooltips(zoomed(true));
    rerender(zoomed(false));
    const next = `https://resource-dev.breatic.cc/image/2026-09-30/2_${UUID}.png`;
    rerender(
      <NodeZoomedPastPreviewContext.Provider value={false}>
        <ImageNode data={{ ...DATA, content: next }} />
      </NodeZoomedPastPreviewContext.Provider>,
    );

    expect(screen.queryByTestId('image-node-original')).toBeNull();
    expect(screen.getByTestId('image-node-img').getAttribute('src')).toBe(`${next}.preview.webp`);
  });

  it('lays nothing over an image already showing its original', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <NodeZoomedPastPreviewContext.Provider value>
        <ImageNode data={{ content: STORED, handling: false }} />
      </NodeZoomedPastPreviewContext.Provider>,
    );

    expect(screen.queryByTestId('image-node-original')).toBeNull();
  });
});

describe('ImageNode while its picture loads (inner#1320)', () => {
  const UUID = '18f58aed-b802-4243-a8ea-02d377de9679';
  const STORED = `https://resource-dev.breatic.cc/image/2026-09-30/1_${UUID}.png`;

  it('covers the reserved box with a skeleton until the picture loads', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    expect(screen.getByTestId('image-node-skeleton')).toBeInTheDocument();

    fireImageLoad(screen.getByTestId('image-node-img'), 576, 288);
    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();
  });

  it('keeps the skeleton through a missing preview and drops it when the original loads', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    fireEvent.error(screen.getByTestId('image-node-img'));
    expect(screen.getByTestId('image-node-skeleton')).toBeInTheDocument();

    fireImageLoad(screen.getByTestId('image-node-img'), 4096, 2048);
    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();
  });

  it('drops the skeleton when the original itself fails', () => {
    resetPreviewRecords();
    renderWithTooltips(<ImageNode data={{ content: STORED, handling: false }} />);
    fireEvent.error(screen.getByTestId('image-node-img'));

    expect(screen.queryByTestId('image-node-skeleton')).toBeNull();
  });

  it('gives a node of unknown size the empty node footprint while it loads', () => {
    resetPreviewRecords();
    renderWithTooltips(<ImageNode data={{ content: STORED, handling: false }} />);

    expect(screen.getByTestId('image-node-skeleton').className).toContain('aspect-[3/2]');
  });

  // inner#1472: the skeleton alone fills the content area while it shows; a
  // half-decoded picture neither shows through it nor pushes it down.
  it('hides a loading picture under the skeleton', () => {
    resetPreviewRecords();
    renderWithTooltips(
      <ImageNode
        data={{ content: STORED, width: 4096, height: 2048, handling: false }}
      />,
    );
    expect(screen.getByTestId('image-node-img').className).toContain('opacity-0');

    fireImageLoad(screen.getByTestId('image-node-img'), 576, 288);
    expect(screen.getByTestId('image-node-img').className).not.toContain('opacity-0');
  });

  it('takes a loading picture of unknown size out of the flow, so only the skeleton sizes the node', () => {
    resetPreviewRecords();
    renderWithTooltips(<ImageNode data={{ content: STORED, handling: false }} />);
    const img = screen.getByTestId('image-node-img');
    expect(img.className).toContain('absolute');
    expect(img.className).toContain('opacity-0');

    fireImageLoad(img, 1024, 1024);
    expect(screen.getByTestId('image-node-img').className).not.toContain('absolute');
    expect(screen.getByTestId('image-node-img').className).not.toContain('opacity-0');
  });
});
