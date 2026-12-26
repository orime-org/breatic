// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Camera, LayoutGrid } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import { useTranslation } from '@web/i18n/use-translation';
import { corsUrl } from '@web/lib/cors-url';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';
import { FullscreenLayer } from '@web/spaces/canvas/nodes/_shared/FullscreenLayer';
import type { PanoramaScene } from '@web/spaces/canvas/panorama/panorama-scene';
import { START_VIEW, aroundViews, dragged, zoomed, type PanoramaView } from '@web/spaces/canvas/panorama/panorama-view';

/** How much further a pinch goes than a wheel: the browser reports it as a wheel of a tenth the distance. */
const PINCH = 10;

/** The two ways to save, in the order they are shown. */
const SAVES = [
  { kind: 'view', Icon: Camera, label: 'canvas.panorama.saveView' },
  { kind: 'around', Icon: LayoutGrid, label: 'canvas.panorama.saveAround' },
] as const;

/** Props for {@link PanoramaViewer}. */
interface PanoramaViewerProps {
  /** The picture, kept while it is open whatever becomes of its node. */
  src: string;
  /** Its name, for the dialog's title. */
  name: string;
  /** Whether the person may put pictures on the canvas. */
  canSave: boolean;
  /** Puts the pictures on the canvas; settles, never rejecting, once they are there or were refused. It goes on after the viewer closes. */
  onSave: (pictures: Promise<Blob>[]) => Promise<void>;
  /** Closes it. */
  onClose: () => void;
}

/**
 * A panorama seen from where its camera stood (inner#1696): a drag looks around, the wheel zooms, and what is seen can
 * be saved as ordinary pictures, one of the current view or four all around.
 * @param root0 - Component props.
 * @param root0.src - The picture.
 * @param root0.name - Its name.
 * @param root0.canSave - Whether the person may save.
 * @param root0.onSave - Puts the pictures on the canvas.
 * @param root0.onClose - Closes it.
 * @returns The viewer.
 */
export function PanoramaViewer({ src, name, canSave, onSave, onClose }: PanoramaViewerProps): React.JSX.Element {
  const t = useTranslation();
  const [canvas, setCanvas] = React.useState<HTMLCanvasElement | null>(null);
  const [picture, setPicture] = React.useState<'loading' | 'ready' | 'failed'>('loading');
  const [saving, setSaving] = React.useState<'view' | 'around' | null>(null);
  const scene = React.useRef<PanoramaScene | null>(null);
  const view = React.useRef<PanoramaView>(START_VIEW);
  const pulledFrom = React.useRef<{ x: number; y: number } | null>(null);

  const look = React.useCallback((next: PanoramaView): void => {
    view.current = next;
    scene.current?.draw(next);
  }, []);

  React.useEffect(() => {
    if (canvas === null) return;
    let closed = false;
    /** It cannot be shown: not read, not drawn, or its code could not be fetched. */
    const fail = (): void => {
      if (!closed) setPicture('failed');
    };
    import('@web/spaces/canvas/panorama/panorama-scene')
      .then(({ createPanoramaScene }) => {
        if (closed) return;
        scene.current = createPanoramaScene(canvas, {
          url: corsUrl(src),
          onReady: () => {
            // Not after a failure: its drawing is gone.
            setPicture((was) => (was === 'failed' ? was : 'ready'));
            scene.current?.draw(view.current);
          },
          onFailed: fail,
        });
      })
      .catch(fail);
    /**
     * Zoom. Listened to natively: React's own wheel listener cannot keep a pinch from zooming the page.
     * @param event - The wheel event.
     */
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      look(zoomed(view.current, event.deltaY * (event.ctrlKey ? PINCH : 1)));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      closed = true;
      canvas.removeEventListener('wheel', onWheel);
      scene.current?.dispose();
      scene.current = null;
      // A Space hidden and shown again keeps this state while its drawing is made anew.
      setPicture('loading');
    };
  }, [canvas, src, look]);

  /**
   * Save the current view, or four all around from its direction.
   * @param kind - Which.
   */
  const save = (kind: 'view' | 'around'): void => {
    let pictures: Promise<Blob>[];
    try {
      if (scene.current === null) return;
      pictures = scene.current.shoot(kind === 'view' ? [view.current] : aroundViews(view.current));
    } catch (err) {
      console.warn('panorama view not drawn', err);
      toast.error(t('canvas.panorama.saveFailed'));
      return;
    }
    setSaving(kind);
    void onSave(pictures).finally(() => setSaving(null));
  };

  return (
    <FullscreenLayer onClose={onClose} name={name} className='w-[min(96vw,1600px,calc((90vh-56px)*16/9))]'>
      <div className='w-full'>
        {/* Solid while it loads, so the page behind does not show through the placeholder's tint. */}
        <div className={cn('relative aspect-video w-full overflow-hidden text-white', picture === 'loading' && 'bg-[color-mix(in_srgb,white_19%,black)]')}>
          <canvas
            ref={setCanvas}
            data-testid='panorama-canvas'
            className={picture === 'failed' ? 'hidden' : 'block h-full w-full cursor-grab touch-none active:cursor-grabbing'}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              pulledFrom.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerMove={(event) => {
              const from = pulledFrom.current;
              if (from === null) return;
              pulledFrom.current = { x: event.clientX, y: event.clientY };
              look(dragged(view.current, event.clientX - from.x, event.clientY - from.y, event.currentTarget.clientWidth));
            }}
            onLostPointerCapture={() => { pulledFrom.current = null; }}
            onPointerUp={() => { pulledFrom.current = null; }}
          />
          {picture === 'loading' ? (
            // A white tint, the backdrop being dark in both themes.
            <Skeleton data-testid='panorama-loading' className='absolute inset-0 rounded-none [--color-foreground:white]' />
          ) : null}
          {picture === 'failed' ? (
            <p data-testid='panorama-error' className='absolute inset-0 flex items-center justify-center text-sm'>
              {t('common.mediaViewer.loadFailed')}
            </p>
          ) : null}
        </div>
        <div className='flex h-14 items-center justify-center gap-3 text-xs text-white'>
          {picture === 'failed' ? null : <span className='text-white/70'>{t('canvas.panorama.hint')}</span>}
          {canSave ? SAVES.map(({ kind, Icon, label }) => (
            <Button
              key={kind}
              variant={null}
              size={null}
              type='button'
              data-testid={`panorama-save-${kind}`}
              icon={<Icon className='h-3.5 w-3.5' />}
              loading={saving === kind}
              disabled={picture !== 'ready' || saving !== null}
              onClick={() => save(kind)}
              className='inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-chrome border border-white/30 px-3 font-medium transition-colors hover-enabled:bg-white/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-50'
            >
              {t(label)}
            </Button>
          )) : null}
        </div>
      </div>
    </FullscreenLayer>
  );
}
