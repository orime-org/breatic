// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Focus-crop orchestration (#1782, breatic#1532 design 4.6a): a confirmed
 * marquee becomes a standalone uploaded asset that the backend appends to the
 * panel node's `focusImages`.
 *
 * Pipeline: export the crop (offscreen canvas, natural pixels) → wrap the
 * blob as a PNG File named from the source-node snapshot → run it through
 * the standard media-upload pipeline, its ticket naming the pool the crop
 * lands in (hash → ticket dedup → parts to the ingest Worker → finish). The
 * page writes nothing into Yjs: once the upload registers, collab appends
 * the crop, whether or not this page is still open. The caller hears when the
 * bytes are handed over and when the upload is stored, and a failure at
 * either stage through `onFailure`.
 */

import type { FocusImage } from '@breatic/shared';

import {
  isUploadFailureReason,
  type UploadFailureReason,
} from '@web/data/upload/media-upload';
import type { FocusTicket } from '@web/data/upload/ingest-upload';
import type { CropRect } from '@web/lib/crop-math';
import type { CropSource } from '@web/spaces/canvas/focus/crop-export';
import { uploadFailureMessageKey } from '@web/spaces/canvas/upload-failure';

/** Everything `runFocusCrop` needs injected (all unit-mockable). */
export interface FocusCropDeps {
  /** Export the natural-pixel crop of the source as a PNG blob. */
  exportCrop: (source: CropSource, crop: CropRect) => Promise<Blob>;
  /**
   * Upload the file with its ticket naming where the crop lands, telling
   * `onHandedOver` once its bytes are handed over and the server told, and
   * resolve the stored address (throws on failure). A crop the studio already
   * holds resolves with nothing handed over.
   */
  uploadFile: (file: File, focus: FocusTicket, onHandedOver: () => void) => Promise<string>;
  /** The bytes are handed over: the backend lands the crop from here on. */
  onHandedOver: () => void;
  /** The upload is stored; the crop as the backend writes it into the pool. */
  onStored: (image: FocusImage) => void;
  /**
   * Failure sink, discriminated by stage (for the toast wording). Two of these
   * are not retryable and must not share the retryable wording: `hash` means
   * the browser could not fingerprint the crop, whose remedy is a reload, and
   * `storage` means the account is out of room, whose remedy is the admin's to
   * apply. The upload pipeline already tells these apart, so this carries its
   * verdict out rather than folding everything but `hash` into `upload`.
   */
  onFailure: (stage: 'export' | UploadFailureReason) => void;
  /** Id factory (uuid v4 in production; fixed in tests). */
  makeId: () => string;
}

/** What one confirmed marquee carries into the pipeline. */
export interface FocusCropParams {
  /** The source node's asset URL (the content being cropped). */
  sourceUrl: string;
  /** The source node's display name, snapshotted at crop time. */
  sourceName: string;
  /**
   * For a video source, the frame the user parked on, in seconds; `null` for
   * a still image. Required rather than optional so the object literals that
   * build these params cannot omit it. The `exportCrop` assignment is outside
   * that reach: parameter contravariance accepts an implementation that never
   * reads this field, which is what the end-to-end test in
   * `focus/__tests__/crop-export.test.ts` holds down.
   */
  sourceTimeSeconds: number | null;
  /** The confirmed crop in natural (source-resolution) pixels. */
  crop: CropRect;
  /** Owning project (authorizes the ticket). */
  projectId: string;
  /** The generate panel's node, whose reference pool the crop lands in. */
  nodeId: string;
}

/**
 * Build the upload filename for a crop: `focus-<source snapshot>.png`,
 * sanitized to the filename rules the ticket endpoint enforces (no path
 * separators / control chars; ≤255 chars) with a `crop` fallback when nothing
 * survives.
 * @param sourceName - The source node's display name.
 * @returns A filename the ticket endpoint accepts.
 */
export function focusCropFilename(sourceName: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control chars IS the intent (mirrors the ticket endpoint's whitelist)
  const cleaned = sourceName.replace(/[/\\\x00-\x1f\x7f]/g, '').slice(0, 200);
  return `focus-${cleaned.length > 0 ? cleaned : 'crop'}.png`;
}

/**
 * Run one confirmed focus crop end to end. Never throws — both failure
 * stages route through `deps.onFailure` so the caller clears its pending
 * entry and toasts.
 * @param params - The confirmed crop (source URL / name, natural rect, project, panel node).
 * @param deps - Injected export / upload / outcome sinks.
 */
export async function runFocusCrop(
  params: FocusCropParams,
  deps: FocusCropDeps,
): Promise<void> {
  let blob: Blob;
  try {
    blob = await deps.exportCrop(
      { url: params.sourceUrl, timeSeconds: params.sourceTimeSeconds },
      params.crop,
    );
  } catch {
    deps.onFailure('export');
    return;
  }
  const focus: FocusTicket = {
    nodeId: params.nodeId,
    id: deps.makeId(),
    name: params.sourceName,
    width: params.crop.width,
    height: params.crop.height,
  };
  try {
    const file = new File([blob], focusCropFilename(params.sourceName), {
      type: 'image/png',
    });
    const url = await deps.uploadFile(file, focus, deps.onHandedOver);
    deps.onStored({ id: focus.id, url, name: focus.name, width: focus.width, height: focus.height });
  } catch (err) {
    // The upload pipeline tags every refusal it can tell apart, so the caller
    // can offer the right remedy. Anything it did not tag is transient.
    const tagged = err instanceof Error ? err.message : '';
    deps.onFailure(isUploadFailureReason(tagged) ? tagged : 'upload');
  }
}

/**
 * The sentence a failed focus crop shows.
 *
 * A reason that names its cause reads as the canvas's upload sentence for it;
 * the catch-all and a transfer read as the crop's own.
 * @param stage - Where it failed: the export, or why the upload ended.
 * @returns The message key.
 */
export function focusFailureMessageKey(stage: 'export' | UploadFailureReason): string {
  if (stage === 'export') return 'canvas.generatePanel.focusExportFailed';
  if (stage === 'upload' || stage === 'transfer') return 'canvas.generatePanel.focusUploadFailed';
  return uploadFailureMessageKey(stage);
}
