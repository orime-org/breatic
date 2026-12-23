// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Skeleton } from '@web/components/ui/skeleton';
import type { ImageNodeView } from '@web/data/yjs/node-view';
import { cn } from '@web/lib/utils';
import { usePreviewSrc } from '@web/lib/preview-src';
import { TRANSPARENCY_BACKDROP } from '@web/spaces/canvas/_shared/checkerboard';
import { ContentNodeFrame } from '@web/spaces/canvas/nodes/_shared/ContentNodeFrame';
import { NodeContent } from '@web/spaces/canvas/nodes/_shared/NodeContent';
import { useMediaFullscreen } from '@web/spaces/canvas/nodes/_shared/use-media-fullscreen';
import { NodeMediaInset } from '@web/spaces/canvas/nodes/_shared/NodeMediaInset';
import { NodePlaceholder } from '@web/spaces/canvas/nodes/_shared/NodePlaceholder';
import { useZoomedPastPreview } from '@web/spaces/canvas/nodes/_shared/preview-zoom';
import { useNodeResolution } from '@web/spaces/canvas/nodes/_shared/use-node-resolution';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { orientPreviewTransform, useOrientPreview } from '@web/spaces/canvas/mini-tool/orient-preview';
import { MediaAnnotationBadge } from '@web/spaces/canvas/media-annotation/MediaAnnotationBadge';

interface ImageNodeProps {
  data: ImageNodeView;
  selected?: boolean;
  locked?: boolean;
  onActivate?: () => void;
  onRename?: (name: string) => void;
}

/**
 * Image node — displays the bound image URL, or a placeholder when the
 * node is empty. Click-to-generate lives in the toolbar left zone (PR 7);
 * here we just render the asset.
 * @param root0 - Image node props.
 * @param root0.data - Image node payload (asset URL).
 * @param root0.selected - Whether the node is selected, driving the selection ring.
 * @param root0.locked - Whether the node is locked, showing the lock indicator.
 * @param root0.onActivate - Called from the empty-state placeholder to open the generate/load popover.
 * @param root0.onRename - Commit a rename of this node's name (pre-bound to the node id by the canvas).
 * @returns The image node element (placeholder or rendered image).
 */
export const ImageNode = React.memo(function ImageNode({
  data,
  selected,
  locked,
  onActivate,
  onRename,
}: ImageNodeProps): React.JSX.Element {
  const hasContent = Boolean(data.content);
  const fullscreen = useMediaFullscreen({ name: data.name ?? '', currentSrc: data.content });
  const { resolution, setResolution } = useNodeResolution(data.content, data.width, data.height);
  // A rotate & flip panel open on this node previews its result on the
  // picture itself (inner#888 §7.4); nothing is written until Run.
  const orient = useOrientPreview(React.useContext(NodeIdContext));
  const preview =
    orient === undefined || resolution === undefined
      ? undefined
      : orientPreviewTransform(orient, resolution.width, resolution.height);
  // The preview stands in only when the image's own size is known: that size
  // reserves the node's height before anything loads, and it is what the badge
  // shows. A node without one shows the original and measures it.
  const knowsSize = typeof data.width === 'number' && typeof data.height === 'number';
  const shown = usePreviewSrc(data.content, { enabled: knowsSize });
  const src = shown.src ?? '';
  // The address whose load has finished, one way or the other. The skeleton
  // covers the box until the address on the element is that one.
  const [settled, setSettled] = React.useState<string | null>(null);
  const loading = settled !== src;
  // Zoomed past the preview, the original is laid over it. Until it loads the
  // stretched preview is hidden under the skeleton (inner#1472); an original
  // that fails gives the node back its preview.
  const zoomedPast = useZoomedPastPreview(data.content);
  const [originalSettled, setOriginalSettled] = React.useState<
    { url: string | undefined; loaded: boolean } | undefined
  >(undefined);
  const originalOutcome = originalSettled?.url === data.content ? originalSettled : undefined;
  const laysOriginal = zoomedPast && !shown.isOriginal && originalOutcome?.loaded !== false;
  const awaitsOriginal = laysOriginal && originalOutcome === undefined;
  const { onError: fallBack, isOriginal } = shown;
  const onError = React.useCallback((): void => {
    // A missing preview falls back to the original, which then loads in its
    // place; only the original failing ends the wait.
    if (isOriginal) setSettled(src);
    fallBack();
  }, [fallBack, isOriginal, src]);
  return (
    <ContentNodeFrame
      modality='image'
      name={data.name}
      selected={selected}
      locked={locked}
      onRename={onRename}
      testId='image-node'
      resolution={resolution}
    >
      <NodeContent
        hasContent={hasContent}
        emptySize={knowsSize ? { width: data.width!, height: data.height! } : undefined}
        placeholder={
          <NodePlaceholder modality='image' onActivate={onActivate} />
        }
        content={
          <NodeMediaInset
            onFullscreen={() =>
              fullscreen.open({
                kind: 'image',
                src: data.content ?? '',
                size: knowsSize ? { width: data.width!, height: data.height! } : undefined,
              })
            }
            badge={<MediaAnnotationBadge kind='image' content={data.content} />}
          >
            <div
              className='relative transition-transform duration-200'
              style={preview === undefined ? undefined : { transform: preview }}
            >
              <img
                src={src}
                alt=''
                width={knowsSize ? data.width : undefined}
                height={knowsSize ? data.height : undefined}
                // Offscreen nodes still mount once on canvas load (xyflow #3883,
                // see onlyRenderVisibleElements in CanvasSpace) — lazy defers
                // their fetch to viewport proximity (#1772).
                loading='lazy'
                decoding='async'
                data-testid='image-node-img'
                style={TRANSPARENCY_BACKDROP}
                // Under the skeleton the picture is hidden: a half-decoded or
                // stretched picture would show through it (inner#1472). With
                // no size it also leaves the flow, so the skeleton alone sizes
                // the node until the picture brings its own.
                className={cn(
                  'block h-auto w-full',
                  (loading || awaitsOriginal) && 'opacity-0',
                  loading && !knowsSize && 'absolute inset-x-0 top-0',
                )}
                onError={onError}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  setSettled(src);
                  shown.onLoad(e);
                  // A preview's pixels are not the image's size.
                  if (!shown.isOriginal) return;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setResolution({
                      width: img.naturalWidth,
                      height: img.naturalHeight,
                    });
                  }
                }}
              />
              {/* With a size the skeleton covers the box the img reserves.
                Without one the loading img is out of the flow, and the empty
                node's 288x192 holds the place until the picture brings its
                own. */}
              {loading || awaitsOriginal ? (
                <Skeleton
                  data-testid='image-node-skeleton'
                  className={cn(
                    'rounded-none',
                    knowsSize ? 'pointer-events-none absolute inset-0' : 'aspect-[3/2] w-full',
                  )}
                />
              ) : null}
              {laysOriginal ? (
                <img
                  src={data.content}
                  alt=''
                  decoding='async'
                  data-testid='image-node-original'
                  className={cn(
                    'pointer-events-none absolute inset-0 block size-full',
                    awaitsOriginal && 'opacity-0',
                  )}
                  onLoad={() => setOriginalSettled({ url: data.content, loaded: true })}
                  onError={() => setOriginalSettled({ url: data.content, loaded: false })}
                />
              ) : null}
            </div>
            {fullscreen.layer}
          </NodeMediaInset>
        }
      />
    </ContentNodeFrame>
  );
});
