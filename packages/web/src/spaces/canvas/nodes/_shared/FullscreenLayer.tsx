// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { X } from 'lucide-react';

import { Dialog, DialogClose, DialogContent, DialogTitle } from '@web/components/ui/dialog';
import { useTranslation } from '@web/i18n/use-translation';
import { takeStray } from '@web/lib/stray-file-drop';
import { cn } from '@web/lib/utils';

/** Props for {@link FullscreenLayer}. */
interface FullscreenLayerProps {
  /** Closes it. */
  onClose: () => void;
  /** What it shows, for the dialog's title. */
  name: string;
  /** The content's id, for a host that points at it. */
  id?: string;
  /** Where the focus goes as it closes. */
  onCloseAutoFocus?: (event: Event) => void;
  /** The content box's width. */
  className?: string;
  /** The content box's own style. */
  style?: React.CSSProperties;
  /** What it shows. */
  children: React.ReactNode;
}

/**
 * Stops a React event from reaching the host. React events cross the portal
 * back up the component tree, and a canvas node answers clicks, keys, the
 * context menu and file drops of its own.
 * @param event - The event.
 */
function stop(event: React.SyntheticEvent): void {
  event.stopPropagation();
}

/**
 * Stops a file drag from reaching the host, and cancels the browser's own
 * opening of the file: the window's stray-file guard never sees it now.
 * @param event - A `dragover` or a `drop`.
 */
function stopDrop(event: React.DragEvent): void {
  event.stopPropagation();
  takeStray(event.nativeEvent);
}

/**
 * The dark full-screen layer images, videos (inner#1844) and panoramas
 * (inner#1696) open on: a close button at the viewport's top end corner, Esc
 * and a press on the backdrop closing it. It only shows, so it stays open for
 * someone who may no longer edit.
 *
 * Press events are left to bubble: Radix tells a press outside a layer from a
 * document listener in the bubble phase, which the backdrop close and the
 * volume popover rely on, and no host answers presses.
 * @param root0 - Component props.
 * @param root0.onClose - Closes it.
 * @param root0.name - What it shows.
 * @param root0.id - The content's id.
 * @param root0.onCloseAutoFocus - Where the focus goes as it closes.
 * @param root0.className - The content box's width.
 * @param root0.style - The content box's own style.
 * @param root0.children - What it shows.
 * @returns The layer.
 */
export function FullscreenLayer({ onClose, name, id, onCloseAutoFocus, className, style, children }: FullscreenLayerProps): React.JSX.Element {
  const t = useTranslation();
  return (
    // Not a control: it only keeps the layer's events from its host. A span,
    // because a hover preview hosts it inside a line of text.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <span
      className='contents'
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onKeyDown={stop}
      onDragEnter={stop}
      onDragOver={stopDrop}
      onDrop={stopDrop}
    >
      <Dialog
        open
        keepWithoutEditRight
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DialogContent
          id={id}
          data-testid='media-fullscreen'
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
          // No entry zoom: a transform on the content would hold the fixed
          // close button to the content's box until the animation ends.
          className={cn(
            'max-w-[min(96vw,1600px)] items-center border-0 bg-transparent shadow-none data-[state=closed]:animate-none data-[state=open]:animate-none',
            className,
          )}
          style={style}
        >
          <DialogTitle className='sr-only'>{name}</DialogTitle>
          {children}
          <DialogClose
            data-testid='media-fullscreen-close'
            aria-label={t('common.mediaViewer.close')}
            className='fixed inset-e-4 top-4 inline-flex h-[var(--btn-chrome)] w-[var(--btn-chrome)] items-center justify-center rounded-chrome text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white'
          >
            <X className='h-[18px] w-[18px]' />
          </DialogClose>
        </DialogContent>
      </Dialog>
    </span>
  );
}
