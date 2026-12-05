// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stops a media node playing when its annotations open, so one player sounds at a time (as `use-media-fullscreen.tsx`
 * pauses the host): its presented video, whose element a transparent renderer keeps outside the node, and any video
 * or audio drawn in the node.
 * @param node - The node's element on the canvas, null when it is not drawn.
 * @param binding - The node's presented video, if it has one.
 * @param binding.pause - Pauses it.
 * @throws {never} Never.
 */
export function pauseNodePlayback(node: Element | null, binding: { pause: () => void } | null | undefined): void {
  binding?.pause();
  for (const media of node?.querySelectorAll<HTMLMediaElement>('video, audio') ?? []) media.pause();
}
