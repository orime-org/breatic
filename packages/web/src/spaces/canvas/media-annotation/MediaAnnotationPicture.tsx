// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a media annotation dialog lays over the picture (inner#2222 design §4): the pins and drawings
 * of the threads on it now, the pin of the one being written, and, while the user draws, the drawing
 * canvas of the markup tools. Everything is placed as shares of the picture's box.
 */

import * as React from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { MarkObject } from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import type { MarkCanvasController } from '@web/spaces/canvas/mini-tool/mark-canvas';
import { markHostOf, type MarkStoreState } from '@web/stores/mark-draft';
import { cn } from '@web/lib/utils';

/** A pin to draw. */
export interface PicturePin {
  readonly id: string;
  /** Its number in the list. */
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

/** What a press on the picture does. */
export type PictureTool = 'pin' | 'draw' | null;

interface MediaAnnotationPictureProps {
  /** The pins shown now. */
  pins: readonly PicturePin[];
  /** The drawings shown now, apart from the selected thread's. */
  marks: readonly MarkObject[];
  /** The selected thread's drawings, drawn over the others, which fade while a thread is selected. */
  selectedMarks: readonly MarkObject[];
  selectedId: string | null;
  onSelect: (threadId: string) => void;
  /** The pin of the annotation being written. */
  draftPin: { x: number; y: number } | null;
  tool: PictureTool;
  /** A press placed the pin. */
  onPin: (point: { x: number; y: number }) => void;
  /** The drawing being written, while the user may write. */
  drawing: StoreApi<MarkStoreState> | null;
}

/**
 * The picture box's size, followed as it resizes.
 * @param el - The box.
 * @returns Its size, or null before it is laid out.
 * @throws {never} Never.
 */
function useBoxSize(el: HTMLElement | null): { width: number; height: number } | null {
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);
  React.useEffect(() => {
    if (el === null) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setSize((held) => (held !== null && held.width === width && held.height === height ? held : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}

/**
 * Drawings drawn as they are stored, without taking presses.
 * @param root0 - Props.
 * @param root0.marks - The drawings.
 * @param root0.box - The picture's drawn size.
 * @param root0.box.width - Its width.
 * @param root0.box.height - Its height.
 * @param root0.faded - Whether it gives way to a selected thread's drawings.
 * @returns The layer.
 */
function MarkPreview({ marks, box, faded }: { marks: readonly MarkObject[]; box: { width: number; height: number }; faded: boolean }): React.JSX.Element {
  const host = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const el = host.current;
    if (el === null) return undefined;
    let live = true;
    /**
     * Let go of the scene once it is built; nothing before.
     * @returns Nothing.
     */
    let dispose = (): void => undefined;
    void Promise.all([import('fabric'), import('@web/spaces/canvas/mini-tool/mark-fabric')]).then(async ([{ StaticCanvas }, { loadMarkFonts, toFabric }]) => {
      await loadMarkFonts(marks, box);
      if (!live) return;
      const scene = new StaticCanvas(el, { ...box, renderOnAddRemove: false });
      for (const object of marks) scene.add(toFabric(object, box));
      scene.renderAll();
      dispose = () => {
        void scene.dispose();
      };
    });
    return () => {
      live = false;
      dispose();
    };
  }, [marks, box]);
  return <canvas ref={host} data-testid='media-annotation-marks' className={cn('pointer-events-none absolute inset-0', faded && 'opacity-40')} />;
}

/**
 * The markup tools' canvas over the picture, drawing the annotation being written.
 * @param root0 - Props.
 * @param root0.store - The drawing.
 * @param root0.box - The picture's drawn size.
 * @param root0.box.width - Its width.
 * @param root0.box.height - Its height.
 * @param root0.active - Whether presses draw.
 * @returns The layer.
 */
function DrawSurface({ store, box, active }: { store: StoreApi<MarkStoreState>; box: { width: number; height: number }; active: boolean }): React.JSX.Element {
  const host = React.useRef<HTMLDivElement>(null);
  const controller = React.useRef<MarkCanvasController | null>(null);
  const built = React.useRef(box);
  built.current = box;
  React.useEffect(() => {
    let live = true;
    /**
     * Stop following the store; nothing to stop until the canvas is built.
     * @returns Nothing.
     */
    let unsubscribe = (): void => undefined;
    void import('@web/spaces/canvas/mini-tool/mark-canvas').then(({ MarkCanvasController: Controller }) => {
      const el = host.current;
      if (!live || el === null) return;
      const canvasEl = document.createElement('canvas');
      el.appendChild(canvasEl);
      const made = new Controller(canvasEl, built.current, markHostOf(store, () => live), 1);
      controller.current = made;
      // A store write is drawn once the code that made it has returned; the
      // controller's own pointer handlers draw what they commit at once.
      let queued = false;
      unsubscribe = store.subscribe(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (live) made.sync();
        });
      });
      made.sync();
      store.getState().registerChannel(made.channel);
    });
    return () => {
      live = false;
      unsubscribe();
      const made = controller.current;
      controller.current = null;
      if (made === null) return;
      made.dispose();
      if (store.getState().channel === made.channel) store.getState().registerChannel(null);
    };
  }, [store]);
  React.useEffect(() => {
    controller.current?.setBox(box);
  }, [box]);
  return <div ref={host} data-testid='media-annotation-draw' className={cn('absolute inset-0', active ? 'pointer-events-auto' : 'pointer-events-none')} />;
}

/**
 * The layer over the picture. A video player's overlay host takes no presses
 * (`MediaPlayer`'s `video-tool-overlay-host`), so whatever here takes one says
 * `pointer-events-auto`, as the video tools' overlays do.
 * @param props - What it shows and what a press does.
 * @returns The layer.
 */
export const MediaAnnotationPicture = React.memo(function MediaAnnotationPicture(props: MediaAnnotationPictureProps): React.JSX.Element {
  const { pins, marks, selectedMarks, selectedId, onSelect, draftPin, tool, onPin, drawing } = props;
  const [el, setEl] = React.useState<HTMLDivElement | null>(null);
  const box = useBoxSize(el);
  /**
   * Places the pin where the picture was pressed.
   * @param event - The press.
   */
  const pinAt = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || el === null) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    onPin({
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    });
  };
  return (
    <div ref={setEl} data-testid='media-annotation-picture' className='absolute inset-0'>
      {box !== null && marks.length > 0 ? <MarkPreview marks={marks} box={box} faded={selectedId !== null} /> : null}
      {box !== null && selectedMarks.length > 0 ? <MarkPreview marks={selectedMarks} box={box} faded={false} /> : null}
      {box !== null && drawing !== null ? <DrawSurface store={drawing} box={box} active={tool === 'draw'} /> : null}
      {/* Only a pin press is taken here; with no tool the picture passes presses to the player under it. */}
      {tool === 'pin' ? <div data-testid='media-annotation-pin-target' className='pointer-events-auto absolute inset-0 cursor-crosshair' onPointerDown={pinAt} /> : null}
      {pins.map((pin) => (
        <Button
          key={pin.id}
          type='button'
          variant={null}
          size={null}
          data-testid={`media-annotation-pin-${pin.id}`}
          aria-pressed={pin.id === selectedId}
          onClick={() => onSelect(pin.id)}
          className={cn(
            'pointer-events-auto absolute flex size-6 -translate-x-1/2 -translate-y-full items-center justify-center rounded-full rounded-bl-none border border-comment-outline bg-comment-outline text-2xs font-medium text-comment-pin-foreground',
            pin.id === selectedId && 'border-status-selected',
          )}
          style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }}
        >
          {pin.label}
        </Button>
      ))}
      {draftPin !== null ? (
        <span
          data-testid='media-annotation-draft-pin'
          className='pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-full rounded-full rounded-bl-none border border-status-selected bg-card'
          style={{ left: `${draftPin.x * 100}%`, top: `${draftPin.y * 100}%` }}
        />
      ) : null}
    </div>
  );
});
