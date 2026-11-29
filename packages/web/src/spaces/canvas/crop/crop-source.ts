// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the crop overlays share: how a node's croppable element is found and
 * measured, and where the eight handles sit. The mini-tool crop and the expand
 * frame draw over that element (inner#888 §7.4).
 */

import { originalUrlFor } from '@breatic/shared';

import type { CropHandle } from '@web/lib/crop-math';
import { videoOfDisplay } from '@web/spaces/canvas/video-presentation/video-display-geometry';

/** A node's croppable media, one selector per element kind. */
const MEDIA_SELECTORS = ['[data-testid=image-node-img]', '[data-testid=media-element]'] as const;

/** A node's croppable media, inside the node. */
export const MEDIA_SELECTOR = MEDIA_SELECTORS.join(', ');

/**
 * The croppable element inside ONE target node. Image nodes render an `<img>`;
 * video nodes render the shared media player's element, whose testid audio
 * nodes share — which is why the match is narrowed by TAG below rather than
 * trusted from the selector.
 *
 * A function rather than a constant because a comma in CSS separates whole
 * selectors: `#node img, [testid=x]` means "an img inside #node" OR "any
 * [testid=x] on the page". The node scope has to be repeated in each branch,
 * and the version that forgot to found the FIRST video on the canvas whenever
 * the crop target moved to a second one.
 * @param nodeId - The target node's ReactFlow id.
 * @returns A selector matching only that node's croppable element.
 */
export function cropSourceSelector(nodeId: string): string {
  const scope = `.react-flow__node[data-id="${CSS.escape(nodeId)}"]`;
  return MEDIA_SELECTORS.map((one) => `${scope} ${one}`).join(', ');
}

/** Anything the nine-arg `drawImage` accepts as a source, in our nodes. */
export type CropSourceEl = HTMLImageElement | HTMLVideoElement;

/**
 * Whether a matched element is one we can crop.
 *
 * An audio node's `<audio>` carries the same testid as a video's `<video>`,
 * so the tag is the judge: `drawImage` has nothing to read off a sound.
 * @param el - The element the selector matched, if any.
 * @returns Whether it is croppable.
 */
export function isCropSource(el: Element | null): el is CropSourceEl {
  return el instanceof HTMLImageElement || el instanceof HTMLVideoElement;
}

/**
 * A node's media as a crop reads it: the element on screen, where the box is measured and whose canonical address it
 * carries, and the element the size and the clock come from. They are one element except for a transparent video,
 * whose screen element is the packed renderer's canvas and whose clock is the binding's native video; a video's
 * pixels come from the backend, never from the screen.
 */
export interface CropMedia {
  readonly shown: HTMLElement;
  readonly source: CropSourceEl;
}

/**
 * The crop media behind a matched element: an image or a video as it is, or a canonical display surface with the
 * native video it shows. An audio element is neither.
 * @param el - The element the selector matched, if any.
 * @returns The crop media, or null when there is none to crop.
 * @throws {never} Never.
 */
export function cropMediaOf(el: Element | null): CropMedia | null {
  if (isCropSource(el)) return { shown: el, source: el };
  if (!(el instanceof HTMLElement) || !el.hasAttribute('data-canonical-video-display')) return null;
  const video = videoOfDisplay(el);
  return video === null ? null : { shown: el, source: video };
}

/**
 * The source's pixel size — the space crop rects are expressed in.
 *
 * An image node showing its preview declares the original's size in its
 * `width` / `height` attributes (inner#1320); the preview's own pixels are not
 * the space a crop is cut in. An element with no declared size shows the
 * original, whose natural size is its own. Zero means "not decodable yet": a
 * bitmap still loading, a broken URL, or a video whose metadata has not
 * arrived.
 * A video's own size is the played file's; the crop tools frame it through `useMediaGeometry` in the selected
 * version's display or, with none, the size the upload was registered at (frames-split §5.5, §7.8).
 * @param el - The crop source.
 * @returns The original's size, possibly `0 × 0`.
 */
export function intrinsicSize(el: CropSourceEl): { width: number; height: number } {
  if (el instanceof HTMLVideoElement) return { width: el.videoWidth, height: el.videoHeight };
  const width = Number(el.getAttribute('width'));
  const height = Number(el.getAttribute('height'));
  if (width > 0 && height > 0 && el.naturalWidth > 0) return { width, height };
  return { width: el.naturalWidth, height: el.naturalHeight };
}

/**
 * Run a step once a picture still decoding has decoded: decoding ends when
 * the browser has the bitmap, not after a count of frames. A picture that
 * cannot decode never runs it.
 * @param el - The node's picture, or what stands in its place.
 * @param then - The step.
 * @returns True when it waits on the decode; false when there is none to wait on.
 * @throws {never} Never.
 */
export function whenDecoded(el: Element | null, then: () => void): boolean {
  if (!(el instanceof HTMLImageElement) || el.naturalWidth > 0) return false;
  el.decode().then(then, () => undefined);
  return true;
}

/**
 * The address of the original the element shows, with any preview suffix
 * removed: a preview falling back to its original is the same picture, and a
 * video playing its presentation carrier is the original the player marks it
 * with (frames-split §5.5).
 * @param el - The element on screen.
 * @returns The original's address, or null when the element has none.
 */
export function originalSrc(el: Element): string | null {
  const canonical = el.getAttribute('data-canonical-video-display');
  if (canonical !== null) return canonical;
  const src = el.getAttribute('src');
  return src === null ? null : originalUrlFor(src);
}

/** A resize handle's press area: 24 px around its 8 px square, the WCAG 2.2 minimum target size (SC 2.5.8). */
export const HANDLE_HIT_AREA = 'before:absolute before:-inset-2';

/** The eight resize handles with their anchor and press-area classes (compass layout). */
export const CROP_HANDLES: ReadonlyArray<{ id: CropHandle; className: string }> = ([
  { id: 'nw', className: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
  { id: 'n', className: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize' },
  { id: 'ne', className: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
  { id: 'e', className: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize' },
  { id: 'se', className: 'bottom-0 right-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' },
  { id: 's', className: 'bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2 cursor-ns-resize' },
  { id: 'sw', className: 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
  { id: 'w', className: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize' },
] as const).map((handle) => ({ ...handle, className: `${handle.className} ${HANDLE_HIT_AREA}` }));

