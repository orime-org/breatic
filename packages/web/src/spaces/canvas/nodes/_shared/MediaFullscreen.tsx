// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { Skeleton } from '@web/components/ui/skeleton';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { TRANSPARENCY_BACKDROP } from '@web/spaces/canvas/_shared/checkerboard';
import { FullscreenLayer } from '@web/spaces/canvas/nodes/_shared/FullscreenLayer';
import { MediaPlayer, type MediaPlayerHandle } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { PresentedMediaPlayer } from '@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer';
import type { MediaElementState } from '@web/spaces/canvas/video-presentation/types';

/** What a full-screen view shows. */
export interface MediaFullscreenSource {
  /** Image or video. */
  kind: 'image' | 'video';
  /** The original file. */
  src: string;
  /** A video's cover. */
  poster?: string;
  /** The media's own size when known; the box is reserved from it before it loads. */
  size?: { width: number; height: number };
  /** The Project of a registered video, which then plays its selected version's playback file (frames-split §7.8). */
  projectId?: string;
}

/** Props for {@link MediaFullscreen}. */
interface MediaFullscreenProps extends MediaFullscreenSource {
  /** Closes it, with where a video stood. */
  onClose: (state?: MediaElementState) => void;
  /** The file's name, for the dialog's title. */
  name: string;
  /** The content's id, for a host that points at it. */
  id?: string;
  /** Where a video starts. */
  start?: MediaElementState;
  /** Where the focus goes as it closes. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * The one full-screen view for images and videos (inner#1844): the media
 * centred on the layer {@link FullscreenLayer} draws.
 *
 * Hosts mount it only while open (`useMediaFullscreen`), so each opening
 * starts fresh.
 * @param root0 - Component props.
 * @param root0.onClose - Closes it, with where a video stood.
 * @param root0.kind - Image or video.
 * @param root0.src - The original file.
 * @param root0.poster - A video's cover.
 * @param root0.name - The file's name, for the dialog's title.
 * @param root0.size - The media's own size when known.
 * @param root0.projectId - The Project of a registered video.
 * @param root0.id - The content's id.
 * @param root0.start - Where a video starts.
 * @param root0.onCloseAutoFocus - Where the focus goes as it closes.
 * @returns The view.
 */
export function MediaFullscreen({
  onClose,
  kind,
  src,
  poster,
  name,
  size,
  projectId,
  id,
  start,
  onCloseAutoFocus,
}: MediaFullscreenProps): React.JSX.Element {
  const t = useTranslation();
  const player = React.useRef<MediaPlayerHandle>(null);
  const [image, setImage] = React.useState<'loading' | 'loaded' | 'failed'>('loading');

  // One sizing rule for images and videos: as wide as fits the viewport at
  // the media's own shape, so a tall one is held to the viewport's height and
  // a video's bar is as wide as its picture. With the shape known the box is
  // there before the file arrives; a video of unknown size has it from its
  // own metadata. A picture is never shown wider than it is. A picture that
  // failed gives the box back: the error sits centred on the backdrop.
  const [measured, setMeasured] = React.useState<{ width: number; height: number } | undefined>(undefined);
  const box = image === 'failed' ? undefined : (size ?? measured);
  const boxStyle = box
    ? ({
      '--media-aspect': box.width / box.height,
      ...(kind === 'image' && { '--media-width': `${box.width}px` }),
    } as React.CSSProperties)
    : undefined;

  return (
    <FullscreenLayer
      onClose={() => onClose(player.current?.read())}
      name={name}
      id={id}
      onCloseAutoFocus={onCloseAutoFocus}
      // As wide as the media, so the dark either side is backdrop and a press there closes.
      className={kind === 'image' && !box ? 'w-fit' : 'w-[min(96vw,1600px,calc(90vh*var(--media-aspect,100)),var(--media-width,100vw))]'}
      style={boxStyle}
    >
      {kind === 'image' ? (
        <div className={cn('relative', box ? 'aspect-[var(--media-aspect)] w-full' : image === 'loading' && 'min-h-40 min-w-40')}>
          {image === 'failed' ? (
            <p data-testid='media-fullscreen-error' className='px-4 py-8 text-sm text-white'>
              {t('common.mediaViewer.loadFailed')}
            </p>
          ) : null}
          <img
            src={src}
            alt=''
            draggable={false}
            data-testid='media-fullscreen-image'
            style={TRANSPARENCY_BACKDROP}
            onLoad={() => setImage('loaded')}
            onError={() => setImage('failed')}
            className={image === 'failed' ? 'hidden' : box ? 'h-full w-full object-contain' : 'h-auto max-h-[90vh] w-auto max-w-full object-contain'}
          />
          {image === 'loading' ? (
            // The backdrop is dark in both themes, so the shimmer is a white
            // tint here, square like the picture it stands for.
            <Skeleton data-testid='media-fullscreen-skeleton' className='absolute inset-0 rounded-none [--color-foreground:white]' />
          ) : null}
        </div>
      ) : (
        <div className='w-full [&_video]:max-h-[90vh]'>
          {projectId ? <PresentedMediaPlayer ref={player} projectId={projectId} src={src} poster={poster} fullPoster size={size} start={start} onDimensions={setMeasured} />
            : <MediaPlayer ref={player} modality='video' src={src} poster={poster} fullPoster size={size} start={start} onDimensions={setMeasured} />}
        </div>
      )}
    </FullscreenLayer>
  );
}
