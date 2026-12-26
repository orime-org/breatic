// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The generation modes the user picks between: text-to-image, image-to-image
 * and the panorama of a place. A model belongs to a mode when its `mode` field includes
 * that value (a model declaring several modes belongs to each of them).
 */

import type { ModeOption } from '@web/spaces/canvas/generate/ModeToggle';
import { resolveAvailableMode } from '@web/spaces/canvas/generate/mode-selection';

export type ImageGenMode = 't2i' | 'i2i' | 'panorama';

/**
 * The image modes, in display order (text-to-image first — the default).
 *
 * Each mode is named by `canvas.generatePanel.mode.<code>` in the interface
 * language (inner#2384); the picker reads it through `generationModeKey`.
 *
 * Here rather than inside `ImageModeToggle` (#1951): the container has to
 * narrow this list to the modes the deployment can serve before the picker
 * ever sees it, and a module-private const in a component file is out of its
 * reach. The video panel's list already lives in a plain module for the same
 * reason.
 */
export const IMAGE_MODE_OPTIONS: ReadonlyArray<ModeOption> = [
  { value: 't2i', testId: 'generate-mode-t2i' },
  { value: 'i2i', testId: 'generate-mode-i2i' },
  { value: 'panorama', testId: 'generate-mode-panorama' },
];

/** Where a node lands when nothing it stored can be served (#1951). */
const NO_AVAILABLE_MODE_FALLBACK: ImageGenMode = 't2i';

/**
 * Reads a node's stored generation sub-mode, resolved against what this
 * deployment can actually serve (#1951).
 *
 * Availability is the test, not legality: a stored `t2i` on a deployment with
 * no text-to-image model resolves to whatever IS offered, because a mode with
 * no model is one this deployment does not have and the picker will not list
 * it. Nothing is written back — this is derived per render.
 *
 * The fallback is only reachable when the panel has no mode at all to offer,
 * and the panel does not open at all in that case (`CatalogGatedFrame`). It
 * exists so the return type stays the narrow union its callers need.
 * @param stored - The node's stored `mode` (free string on the wire).
 * @param availableModes - The image modes with at least one model, in display order.
 * @returns The active {@link ImageGenMode}.
 */
export function resolveMode(
  stored: string | undefined,
  availableModes: readonly { value: string }[],
): ImageGenMode {
  const resolved = resolveAvailableMode(stored, availableModes);
  return resolved === 'i2i' || resolved === 't2i' || resolved === 'panorama'
    ? resolved
    : NO_AVAILABLE_MODE_FALLBACK;
}

/**
 * The i18n key for what the empty prompt box asks for: a panorama wants a place described, not a picture's subject.
 * @param mode - The active mode.
 * @param takesPicture - Whether the active model takes a picture through an `@`.
 * @returns The key.
 */
export function promptPlaceholderKey(mode: ImageGenMode, takesPicture: boolean): string {
  if (mode !== 'panorama') return 'canvas.generatePanel.promptPlaceholder';
  return takesPicture ? 'canvas.generatePanel.panoramaPromptPlaceholder' : 'canvas.generatePanel.panoramaTextPromptPlaceholder';
}
