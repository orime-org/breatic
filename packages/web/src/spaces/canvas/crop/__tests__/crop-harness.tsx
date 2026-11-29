// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A real ReactFlow canvas with media nodes that carry the crop box, for the
 * crop tests (inner#888 §7.4.1). jsdom has no layout, so the media's screen
 * box and layout box are stubbed from {@link IMG_BOX}, and the observers the
 * crop box listens to are recorded so a test can say "the layout changed".
 */

import { QueryClient, QueryClientContext, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import { ReactFlow, type Node, type NodeProps, type ReactFlowProps } from '@xyflow/react';
import * as React from 'react';
import { vi } from 'vitest';

import { CANVAS_MAX_ZOOM, CANVAS_MIN_ZOOM } from '@web/lib/canvas-zoom';
import { NodeCropLayer } from '@web/spaces/canvas/crop/NodeCropLayer';
import { NodeDrawLayer } from '@web/spaces/canvas/mini-tool/NodeDrawLayer';
import { NodeAdjustLayer } from '@web/spaces/canvas/mini-tool/NodeAdjustLayer';
import { NodeExpandLayer } from '@web/spaces/canvas/mini-tool/NodeExpandLayer';
import { NodeGridLayer } from '@web/spaces/canvas/mini-tool/NodeGridLayer';
import { NodeMarkLayer } from '@web/spaces/canvas/mini-tool/NodeMarkLayer';
import { bindVideoDisplay } from '@web/spaces/canvas/video-presentation/video-display-geometry';

/** The media's box on screen, and its layout size unless {@link LAYOUT} says otherwise. Mutable. */
export const IMG_BOX = { left: 100, top: 50, width: 400, height: 300 };

/** The media's layout size when it differs from its screen size (a zoomed canvas). */
export const LAYOUT: { width?: number; height?: number } = {};

/** One media node of the test canvas. */
export interface MediaNodeData extends Record<string, unknown> {
  /** `alpha-video` is a transparent video: the packed renderer's canvas on screen, its native video out of the document. */
  kind: 'img' | 'video' | 'alpha-video';
  src: string;
  /** A video node's registered size (frames-split D07), which its crop tool frames in while no version is selected. */
  width?: number;
  height?: number;
}

/** Each `alpha-video` node's native video, by source URL, as the packed renderer keeps it outside the document. */
export const ALPHA_VIDEOS = new Map<string, HTMLVideoElement>();

/**
 * The packed renderer's display canvas, bound to a native video kept out of the document, as `MediaPlayer` binds it.
 * @param props - Component props.
 * @param props.src - The canonical source URL.
 * @returns The canvas.
 */
function AlphaSurface({ src }: { src: string }): React.JSX.Element {
  const attach = React.useCallback((canvas: HTMLCanvasElement | null): void => {
    if (canvas === null) return;
    const video = document.createElement('video');
    ALPHA_VIDEOS.set(src, video);
    bindVideoDisplay(canvas, video, src);
  }, [src]);
  return <canvas ref={attach} data-testid='media-element' />;
}

/**
 * A media node as the canvas renders one: an outer positioned wrapper holding
 * the picture and the crop box.
 * @param props - ReactFlow node props.
 * @returns The node.
 */
function MediaNode({ id, data }: NodeProps<Node<MediaNodeData>>): React.JSX.Element {
  const [wrapper, setWrapper] = React.useState<HTMLDivElement | null>(null);
  return (
    <div ref={setWrapper} className='relative'>
      {data.kind === 'alpha-video' ? <AlphaSurface src={data.src} /> : data.kind === 'video' ? (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- mirrors MediaPlayer's own element.
        <video data-testid='media-element' src={data.src} />
      ) : (
        <img data-testid='image-node-img' src={data.src} alt='' />
      )}
      <NodeCropLayer nodeId={id} wrapper={wrapper} />
      <NodeDrawLayer nodeId={id} wrapper={wrapper} />
      <NodeGridLayer nodeId={id} wrapper={wrapper} />
      <NodeAdjustLayer nodeId={id} wrapper={wrapper} />
      <NodeExpandLayer nodeId={id} wrapper={wrapper} />
      <NodeMarkLayer nodeId={id} wrapper={wrapper} />
    </div>
  );
}

const NODE_TYPES = { media: MediaNode, video: MediaNode };

/** The query cache a harness canvas uses when its test mounts none: the crop layer reads a video's presentation. */
const HARNESS_CLIENT = new QueryClient({ defaultOptions: { queries: { retry: false } } });

/**
 * Supplies the harness query cache unless the test already mounted one around the canvas.
 * @param props - The canvas.
 * @param props.children - The canvas.
 * @returns The canvas under a query cache.
 */
function WithQueryClient({ children }: { children: React.ReactNode }): React.JSX.Element {
  const outer = React.useContext(QueryClientContext);
  return outer === undefined ? <QueryClientProvider client={HARNESS_CLIENT}>{children}</QueryClientProvider> : <>{children}</>;
}

/**
 * The canvas with its media nodes and whatever else the test mounts on it.
 * @param nodes - The media nodes, by id.
 * @param children - Rendered inside the ReactFlow, where canvas chrome lives.
 * @param zoom - The canvas zoom.
 * @param pan - Where the canvas's origin sits on screen.
 * @param flow - Grid snapping, as the canvas sets it.
 * @returns The tree.
 */
export function cropCanvas(
  nodes: ReadonlyArray<{ id: string } & MediaNodeData>,
  children: React.ReactNode,
  zoom = 1,
  pan = { x: 0, y: 0 },
  flow: Pick<ReactFlowProps, 'snapToGrid' | 'snapGrid'> = {},
): React.JSX.Element {
  return (
    <WithQueryClient><div data-region='space'>
      <ReactFlow
        nodes={nodes.map(({ id, ...data }) => ({ id, type: data.kind === 'video' ? 'video' : 'media', position: { x: 0, y: 0 }, data }))}
        edges={[]}
        nodeTypes={NODE_TYPES}
        defaultViewport={{ ...pan, zoom }}
        minZoom={CANVAS_MIN_ZOOM}
        maxZoom={CANVAS_MAX_ZOOM}
        {...flow}
      >
        {children}
      </ReactFlow>
      <div data-testid='reference-pick-banner' tabIndex={-1} />
    </div></WithQueryClient>
  );
}

/** One recorded size observer, and whether it watches media. */
interface Watcher {
  callback: (entries: unknown[]) => void;
  media: boolean;
}

/** The size observers that watch a media element: the crop box's own. */
const observers = new Set<Watcher>();

/**
 * Stub the layout jsdom does not have. The media reports {@link IMG_BOX}
 * both as its screen box and as its layout size; everything else sits at the
 * origin. Call from `beforeEach`.
 */
export function installLayout(): void {
  observers.clear();
  ALPHA_VIDEOS.clear();
  delete LAYOUT.width;
  delete LAYOUT.height;
  IMG_BOX.left = 100;
  IMG_BOX.top = 50;
  IMG_BOX.width = 400;
  IMG_BOX.height = 300;
  const isMedia = (el: Element): boolean => el.tagName === 'IMG' || el.tagName === 'VIDEO' || (el.tagName === 'CANVAS' && el.hasAttribute('data-canonical-video-display'));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const media = isMedia(this);
    return {
      x: media ? IMG_BOX.left : 0,
      y: media ? IMG_BOX.top : 0,
      left: media ? IMG_BOX.left : 0,
      top: media ? IMG_BOX.top : 0,
      right: media ? IMG_BOX.left + IMG_BOX.width : 1000,
      bottom: media ? IMG_BOX.top + IMG_BOX.height : 1000,
      width: media ? IMG_BOX.width : 1000,
      height: media ? IMG_BOX.height : 1000,
      toJSON: () => ({}),
    } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isMedia(this) ? (LAYOUT.width ?? IMG_BOX.width) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return isMedia(this) ? (LAYOUT.height ?? IMG_BOX.height) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.parentElement;
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly entry: Watcher;

      /**
       * Record the callback.
       * @param callback - What a size change runs.
       */
      constructor(callback: (entries: unknown[]) => void) {
        this.entry = { callback, media: false };
        observers.add(this.entry);
      }

      /**
       * Note whether this observer watches media; the canvas's own observers
       * measure nodes with APIs jsdom lacks and are left alone.
       * @param target - The watched element.
       */
      observe(target: Element): void {
        if (isMedia(target)) this.entry.media = true;
      }

      /** Nothing to stop watching. */
      unobserve(): void {}

      /** Stop recording this observer. */
      disconnect(): void {
        observers.delete(this.entry);
      }
    },
  );
}

/**
 * The layout changed: run every size observer and let the DOM observers
 * deliver.
 */
export async function relayout(): Promise<void> {
  await act(async () => {
    for (const { callback, media } of [...observers]) if (media) callback([]);
    await Promise.resolve();
  });
}

/**
 * Draw a marquee from A to B on a crop box (screen coordinates).
 * @param from - Pointer-down point.
 * @param to - Pointer-up point.
 * @param prefix - Which crop box.
 */
export function draw(
  from: { x: number; y: number },
  to: { x: number; y: number },
  prefix = 'mini-tool-crop',
): void {
  const layer = screen.getByTestId(`${prefix}-layer`);
  fireEvent.pointerDown(layer, { clientX: from.x, clientY: from.y, button: 0 });
  fireEvent.pointerMove(layer, { clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(layer);
}

/**
 * The marquee's geometry, rounded to whole layout pixels.
 * @param prefix - Which crop box.
 * @returns Its left, top, width and height.
 * @throws {Error} When no marquee is drawn.
 */
export function rectSize(prefix = 'mini-tool-crop'): { width: number; height: number; left: number; top: number } {
  const el = screen.getByTestId(`${prefix}-rect`);
  return {
    width: Math.round(parseFloat(el.style.width)),
    height: Math.round(parseFloat(el.style.height)),
    left: Math.round(parseFloat(el.style.left)),
    top: Math.round(parseFloat(el.style.top)),
  };
}
