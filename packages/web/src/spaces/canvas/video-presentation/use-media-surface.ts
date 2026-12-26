// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { createVideoRenderer, readElementState } from '@web/spaces/canvas/video-presentation/create-video-renderer';
import { createPresentedFrameClock, type PresentedFrameClock } from '@web/spaces/canvas/video-presentation/presented-frame-clock';
import { presentedSizeOf, runtimeSourceKeyOf, type PresentedMediaFrame, type MediaSurfaceBinding, type MediaSurfaceSnapshot, type VideoPresentationSource, type VideoRendererFactory, type MediaElementState, type VideoRendererResource } from '@web/spaces/canvas/video-presentation/types';

/** Options for one effect-owned canvas video surface. */
export interface MediaSurfaceOptions {
  host: React.RefObject<HTMLDivElement | null>;
  container?: React.RefObject<HTMLDivElement | null>;
  source: VideoPresentationSource | null;
  active: boolean;
  createRenderer?: VideoRendererFactory;
  onPresentedFrame?: (frame: PresentedMediaFrame) => void;
  /** Called when the page pool releases the renderer; the surface stays detached and never restarts on its own. */
  onEvicted?: () => void;
  /**
   * Told where a bound element stood just before the surface lets it go, for whatever reason (inner#2222 design 4.1.1),
   * so its owner can hand the place to the next element of the same file.
   */
  onLeave?: (leaving: MediaSurfaceLeaving) => void;
}
/** Where a bound element stood when the surface let it go, and why it went. */
export interface MediaSurfaceLeaving extends MediaElementState { canonicalURL: string; cause: 'evicted' | 'lost' | 'failed' | 'released' }
/** Resource state plus an explicit retry action. */
export interface MediaSurfaceApi extends MediaSurfaceSnapshot { retry: () => void }
const DETACHED: MediaSurfaceSnapshot = { status: 'detached', binding: null, error: null };
/** The error of a surface whose WebGL context went and may come back, as opposed to one that failed for good. */
export const CONTEXT_LOST_ERROR = 'webgl-context-lost';

/**
 * Owns a source's actual video resource for the active Space.
 * @param options - Host, validated source and visibility.
 * @param options.host - The element owned exclusively by this renderer.
 * @param options.container - Optional outer container including existing controls.
 * @param options.source - Resolved canonical classification and optional manifest.
 * @param options.active - Whether the owning Space or preview is visible.
 * @param options.createRenderer - Renderer factory, injectable for lifecycle tests.
 * @param options.onPresentedFrame - Synchronous consumer of the committed drawable frame.
 * @param options.onEvicted - Told after the page pool releases the renderer, which the owner builds again only when the user
 *   reaches it: restarting at once would evict the next idle renderer, and a page of them would evict each other forever.
 * @param options.onLeave - Told where a bound element stood before the surface lets it go.
 * @returns Current resource state and a retry command.
 * @throws {never} Resource failures are reported in the snapshot.
 */
export function useMediaSurface({ host, container, source, active, createRenderer = createVideoRenderer, onPresentedFrame, onEvicted, onLeave }: MediaSurfaceOptions): MediaSurfaceApi {
  const [snapshot, setSnapshot] = React.useState<MediaSurfaceSnapshot>(DETACHED);
  const [attempt, setAttempt] = React.useState(0);
  const sourceEpoch = React.useRef(0);
  const onPresentedFrameRef = React.useRef(onPresentedFrame);
  React.useEffect(() => { onPresentedFrameRef.current = onPresentedFrame; }, [onPresentedFrame]);
  const onEvictedRef = React.useRef(onEvicted);
  React.useEffect(() => { onEvictedRef.current = onEvicted; }, [onEvicted]);
  const onLeaveRef = React.useRef(onLeave);
  React.useEffect(() => { onLeaveRef.current = onLeave; }, [onLeave]);
  const retry = React.useCallback((): void => setAttempt((value) => value + 1), []);

  React.useEffect(() => {
    if (!active || !source || !host.current) { setSnapshot(DETACHED); return; }
    // Only a selected version of this very source reaches a renderer (§7.8); the version was validated by the read it came in.
    if (source.presentation.sourceFingerprint !== source.sourceFingerprint) { setSnapshot({ status: 'failed', binding: null, error: 'invalid-presentation' }); return; }
    const original = presentedSizeOf(source.presentation);
    setSnapshot({ status: 'loading', binding: null, error: null });

    const epoch = ++sourceEpoch.current;
    // The key names the version this resource shows; no binding reports it before the resource is ready (§3.3).
    const sourceKey = runtimeSourceKeyOf(source);
    let live = true;
    let terminal = false;
    let contextLost = false;
    let released = false;
    let resource: VideoRendererResource | undefined;
    let binding: MediaSurfaceBinding | null = null;
    let clock: PresentedFrameClock | undefined;
    const drawnListeners = new Set<(mediaTime: number) => void>();

    /**
     * Releases a partially or fully initialized instance exactly once.
     * @throws {never} Renderer cleanup owns its platform errors.
     */
    function release(): void {
      if (released) return;
      released = true;
      clock?.dispose();
      binding?.element.pause();
      binding = null;
      resource?.dispose();
    }
    /**
     * Tells the owner where the bound element stood before it goes: the frame on screen, else what the element read.
     * @param cause - Why it goes.
     * @param read - The element as the renderer read it before clearing it, when the renderer clears first.
     * @throws {never} Never.
     */
    function leave(cause: MediaSurfaceLeaving['cause'], read?: MediaElementState): void {
      if (binding === null || source === null) return;
      const facts = read ?? readElementState(binding.element);
      onLeaveRef.current?.({ ...facts, time: clock?.getFrame()?.mediaTime ?? facts.time, canonicalURL: source.canonicalURL, cause });
    }
    /**
     * Publishes only the current instance's resource failure.
     * @param code - Stable failure code for the existing product error UI.
     * @throws {never} Never.
     */
    function fail(code: string): void {
      if (!live || terminal) return;
      terminal = true;
      leave('failed');
      release();
      setSnapshot({ status: 'failed', binding: null, error: code });
    }
    try {
      resource = createRenderer(host.current, source, {
        ready: (element, surface) => {
          if (!live || terminal) return;
          if (binding?.element === element && binding.surface === surface) return;
          clock?.dispose();
          binding?.element.pause();
          element.pause();
          clock = createPresentedFrameClock(element, surface, sourceKey, epoch, (frame) => { if (live && !terminal) onPresentedFrameRef.current?.(frame); });
          const frameClock = clock;
          binding = {
            sourceKey, sourceEpoch: epoch, element, surface, container: container?.current ?? host.current!, original,
            getSeekEpoch: frameClock.getSeekEpoch,
            getPresentedFrame: frameClock.getFrame,
            seek: (seconds) => {
              if (!live || terminal || !Number.isFinite(seconds)) return;
              const mediaEnd = Number.isFinite(element.duration) && element.duration >= 0 ? element.duration : Infinity;
              const target = Math.min(mediaEnd, Math.max(0, seconds));
              // Chromium keeps currentTime in whole microseconds, truncating the target, and presents no frame for a seek
              // whose truncated target is the current time, so the frame already shown stays current.
              if (Math.trunc(target * 1e6) === Math.round(element.currentTime * 1e6) && frameClock.getFrame() !== null) return;
              frameClock.invalidate();
              element.currentTime = target;
            },
            play: async () => {
              if (!live || terminal) return;
              try { await element.play(); }
              catch (error) {
                // A later pause or load interrupted this play: the player was not refused, and pausing again would stop
                // the playback that superseded it.
                if (error instanceof DOMException && error.name === 'AbortError') throw error;
                if (live && !terminal && binding?.element === element) {
                  element.pause();
                  setSnapshot({ status: 'ready', binding, error: 'play-rejected' });
                }
                throw error;
              }
            },
            pause: () => { if (live && !terminal) element.pause(); },
            onDrawn: (listener) => {
              drawnListeners.add(listener);
              return () => { drawnListeners.delete(listener); };
            },
            repaint: () => {
              if (!live || terminal || element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
              if (surface === element) return true;
              // Drawing again rearms the callback the next frame is waiting on, which would lose that frame's time.
              if (typeof element.requestVideoFrameCallback === 'function' && frameClock.getFrame() === null) return false;
              resource?.repaint?.();
              return true;
            },
          };
          setSnapshot({ status: 'ready', binding, error: null });
        },
        getSeekEpoch: () => clock?.getSeekEpoch() ?? 0,
        frame: (mediaTime, seekEpoch) => {
          if (!live || terminal) return;
          for (const listener of drawnListeners) listener(mediaTime);
          const frame = clock?.commit(mediaTime, seekEpoch);
          if (frame) onPresentedFrameRef.current?.(frame);
        },
        error: fail,
        contextLost: (read) => {
          if (!live || terminal) return;
          leave('lost', read);
          contextLost = true;
          terminal = true;
          clock?.dispose();
          binding?.element.pause();
          binding = null;
          setSnapshot({ status: 'failed', binding: null, error: CONTEXT_LOST_ERROR });
        },
        contextRestored: () => { if (live && contextLost) retry(); },
        // A renderer lost with its context stays in the page pool; its release still puts the owner to rest.
        evicted: (read) => {
          if (!live || (terminal && !contextLost)) return;
          leave('evicted', read);
          terminal = true;
          release();
          setSnapshot(DETACHED);
          onEvictedRef.current?.();
        },
      });
      if (released) resource.dispose();
    } catch {
      fail('renderer-initialization-failed');
    }
    return () => { if (live && !terminal) leave('released'); live = false; terminal = true; release(); };
  }, [active, source, host, container, createRenderer, attempt, retry]);

  return React.useMemo(() => ({ ...snapshot, retry }), [snapshot, retry]);
}
