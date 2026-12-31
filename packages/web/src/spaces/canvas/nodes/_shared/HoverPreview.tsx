// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@web/components/ui/hover-card';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { useTranslation } from '@web/i18n/use-translation';
import { TRANSPARENCY_BACKDROP } from '@web/spaces/canvas/_shared/checkerboard';
import type { MediaFullscreenSource } from '@web/spaces/canvas/nodes/_shared/MediaFullscreen';
import { MediaFullscreenButton } from '@web/spaces/canvas/nodes/_shared/MediaFullscreenButton';
import { MediaPlayer, type MediaPlayerHandle } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { useMediaFullscreen } from '@web/spaces/canvas/nodes/_shared/use-media-fullscreen';
import { PresentedMediaPlayer } from '@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer';
import {
  HOVER_OPEN_DELAY_MS,
  HOVER_CLOSE_DELAY_MS,
} from '@web/spaces/canvas/nodes/_shared/hover-preview-timing';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { PreviewImg } from '@web/components/PreviewImg';

/** How far the preview stays from the viewport edge when pushed against it, in px. */
const HOVER_PREVIEW_EDGE_GAP = 6;

/** How far the preview stays from what it opens beside, in px. */
const HOVER_PREVIEW_GAP = 4;

/** Which content form the large preview renders. */
export type HoverPreviewKind = 'image' | 'text' | 'audio' | 'video';

/** Props for `HoverPreview`. */
export interface HoverPreviewProps {
  /** Content form — decides how the large preview renders. */
  kind: HoverPreviewKind;
  /** Media / image URL (image / audio / video). `text` form uses `text`. */
  src?: string;
  /** Video poster (video only); ignored for audio / image. */
  poster?: string;
  /**
   * The Project of a registered video: with it the preview plays through the presentation query, as the canvas node does
   * (frames-split §7.8 surface list), showing only the reason when the candidate failed.
   */
  projectId?: string;
  /** Static text body (`text` form; #1815 chip). */
  text?: string;
  /** Image alt text. */
  alt?: string;
  /** Hint shown when the source is empty (no src / text; #1815 chip not-yet-generated). */
  emptyHint?: string;
  /**
   * Resolves the text body + hint at HOVER-OPEN time from the live source
   * (#1815 prompt `@` chip live projection). A ProseMirror NodeView chip does
   * not re-render when its source text changes, so its body must be read when
   * the card opens rather than captured at render. When present it OVERRIDES
   * `text` / `emptyHint`. The resolved value is cached (seeded at mount,
   * refreshed on open, kept on close) so the preview stays live yet does not
   * blank during the close animation.
   */
  resolveOnOpen?: () => { text?: string; emptyHint?: string };
  /**
   * Keep the open card glued to its trigger while the ReactFlow canvas pans /
   * zooms (#1814 node history, which lives inside the canvas). Activity-feed
   * usage omits it — its Sheet is screen-space and never transforms. When set,
   * the card opens to the `top` and does not flip on collision (clip-not-jump,
   * matching the canvas pickers); otherwise it opens to the `left`, the
   * right in a right-to-left interface (toward screen centre, since the
   * activity Sheet hugs the end edge), and may flip.
   */
  followCanvas?: boolean;
  /**
   * A preview of the caller's own, for a form this component does not draw
   * (the chat's attached cards list canvas nodes as rows). When present it is
   * the card's content and the kind-driven forms are not used.
   */
  body?: React.ReactNode;
  /**
   * Which side of the trigger the card opens on, for a surface whose free
   * room is known (the chat's cards sit above its input box, so they open
   * upward). Radix still flips it when that side has no room.
   */
  side?: 'top' | 'right' | 'bottom' | 'left';
  /**
   * What the card opens above, when that starts higher than the trigger: the
   * rows a trigger sits among, so a card opened from a lower row leaves the
   * rows over it free to point at (inner#2467). Only for a card on the `top`.
   */
  above?: React.RefObject<HTMLElement | null>;
  /**
   * What full screen shows when it is not the preview itself (inner#1844): a
   * chip previews a thumbnail but opens its source. A function is read when
   * the card opens; null means there is nothing to open.
   */
  fullscreen?: MediaFullscreenSource | null | (() => MediaFullscreenSource | null);
  /**
   * Holds the card shut, closing one already open: a trigger being dragged
   * keeps the pointer over itself, so the card would otherwise ride along.
   */
  suppressed?: boolean;
  /**
   * What the model is told beside this picture (inner#1827), shown under it. A
   * function is read when the card opens.
   */
  note?: string | (() => string | undefined);
  /** The trigger element (the small thumbnail / chip). */
  children: React.ReactNode;
}

/**
 * Unified hover preview (#1622): hovering a small thumbnail / chip pops a large
 * preview whose form depends on `kind` — a static `<img>` for image, the static
 * text body for text, and a PLAYABLE {@link MediaPlayer} (`variant='preview'`)
 * for audio / video so the user can sense the content, not just see a frame.
 * Backed by a Radix HoverCard (auto-closes on leave, hosts interactive content),
 * it is the single mechanism for every hover surface — activity feed here, node
 * history (#1814) and generate chips (#1815) migrate onto it next.
 *
 * The content is portaled (escapes container `overflow` / ReactFlow transform
 * clipping) and carries `pointer-events: auto` so its play / seek stay clickable
 * even inside a modal Sheet (whose body is `pointer-events: none`). Media never
 * autoplays — click-to-play. With no source at all it opens no card, while
 * still mounting the trigger inside the HoverCard: the wrapper's shape does
 * not depend on having content, which is what lets a caller whose content
 * comes and goes keep the same element (#1946).
 * @param root0 - Component props.
 * @param root0.kind - Content form (image / text / audio / video).
 * @param root0.src - Media / image URL.
 * @param root0.poster - Video poster (video only).
 * @param root0.projectId - The Project of a registered video, read through Qp.
 * @param root0.text - Static text body (text form).
 * @param root0.alt - Image alt text.
 * @param root0.emptyHint - Hint shown when the source is empty.
 * @param root0.resolveOnOpen - Live text/hint resolver read at hover-open (overrides text/emptyHint).
 * @param root0.followCanvas - Follow the ReactFlow viewport while open (canvas surfaces).
 * @param root0.body - A preview of the caller's own, used in place of the kind's form.
 * @param root0.side - The side the card opens on, in place of the default.
 * @param root0.above - What the card opens above, when that starts higher than the trigger.
 * @param root0.fullscreen - What full screen shows, when not the preview itself.
 * @param root0.suppressed - Holds the card shut.
 * @param root0.note - What the model is told beside the picture.
 * @param root0.children - The trigger element (thumbnail / chip).
 * @returns The trigger with (when it has content) a hover preview.
 */
export function HoverPreview({
  kind,
  src,
  poster,
  projectId,
  text,
  alt = '',
  emptyHint,
  resolveOnOpen,
  followCanvas = false,
  body,
  side,
  above,
  fullscreen,
  suppressed = false,
  note,
  children,
}: HoverPreviewProps): React.JSX.Element {
  const t = useTranslation();
  // Live-at-open cache (decision C, the prompt `@` chip's live projection):
  // seed at mount, refresh on every open, NEVER clear on close — Radix keeps
  // the content mounted through the close animation, so an open-gated resolve
  // would blank the box mid-fade. Static props are the fallback (no resolver).
  const [resolved, setResolved] = React.useState<
    { text?: string; emptyHint?: string } | undefined
  >(() => resolveOnOpen?.());
  // Track open so the canvas-follow nudge is inert while closed and the
  // live-at-open resolvers fire at the right moment.
  const [open, setOpen] = React.useState(false);
  // Closed the moment it is held shut; a later hover opens it again.
  if (suppressed && open) setOpen(false);
  useFollowCanvasViewport(followCanvas ? open : false);
  // A `fullscreen` function is read when the card opens, and kept through
  // the close animation; the button only exists in the open card.
  const [resolvedFullscreen, setResolvedFullscreen] = React.useState<MediaFullscreenSource | null>(null);
  const [resolvedNote, setResolvedNote] = React.useState<string | undefined>(undefined);
  const shownNote = typeof note === 'function' ? resolvedNote : note;
  const player = React.useRef<MediaPlayerHandle>(null);
  // A press on the trigger lands outside the card, which the card would read as leaving it: it would close, and open
  // again under the pointer still on the trigger.
  const trigger = React.useRef<HTMLAnchorElement>(null);
  // How far down inside `above` the trigger was when the card opened, in screen px.
  const [depth, setDepth] = React.useState(0);
  const fullscreenLayer = useMediaFullscreen({
    name: alt,
    currentSrc: src,
    player,
    // The trigger opens the card when it takes the focus, and most triggers
    // cannot hold it anyway.
    onCloseAutoFocus: (event) => event.preventDefault(),
  });

  const previewText = resolveOnOpen ? resolved?.text : text;
  const previewHint = resolveOnOpen ? resolved?.emptyHint : emptyHint;

  // No image, no text, no hint, no resolver → the card never opens, so an
  // unhandled / empty source gets nothing rather than an empty box. Expressed
  // by withholding the CONTENT rather than by returning the bare trigger: the
  // wrapper's shape must not depend on whether there is something to show,
  // because a caller whose content comes and goes (a generate slot being filled
  // and cleared) would otherwise have its trigger unmounted and remounted on
  // every flip — dropping keyboard focus to <body> (#1946).
  const hasAnything = Boolean(body || src || text || emptyHint || resolveOnOpen);

  const isMedia = kind === 'audio' || kind === 'video';
  const showsPicture = !body && (kind === 'image' || kind === 'video') && Boolean(src);
  const chosen: MediaFullscreenSource | null = !showsPicture
    ? null
    : fullscreen === undefined
      ? { kind: kind as 'image' | 'video', src: src!, poster }
      : (typeof fullscreen === 'function' ? resolvedFullscreen : fullscreen) ?? null;
  // Full screen opens in the preview's Project, so a registered video plays its selected version there too.
  const fullscreenSource = chosen && projectId ? { ...chosen, projectId: chosen.projectId ?? projectId } : chosen;

  /** Closes the card and opens full screen where the preview player is. */
  const openFullscreen = (): void => {
    if (!fullscreenSource) return;
    setOpen(false);
    fullscreenLayer.open(fullscreenSource);
  };

  let content: React.ReactNode = null;
  if (body) {
    content = body;
  } else if (isMedia && src) {
    content = kind === 'video' && projectId ? <PresentedMediaPlayer ref={player} projectId={projectId} retry={false} src={src} poster={poster} variant='preview' />
      : <MediaPlayer ref={player} modality={kind} src={src} poster={poster} variant='preview' />;
  } else if (kind === 'image' && src) {
    // Filling the preview's width, height following its aspect, sharp corners
    // like video / audio (user 2026-07-23, decisions A and B).
    content = <PreviewImg src={src} alt={alt} draggable={false} className='block w-full' style={TRANSPARENCY_BACKDROP} />;
  } else if (previewText) {
    content = (
      <div dir='auto' className='[unicode-bidi:plaintext] max-h-[220px] overflow-hidden whitespace-pre-wrap p-1 text-xs text-popover-foreground'>
        {previewText}
      </div>
    );
  } else if (previewHint) {
    content = (
      <div className='px-2 py-1 text-xs text-muted-foreground'>{previewHint}</div>
    );
  }

  return (
    <>
      <HoverCard
        open={open}
        openDelay={HOVER_OPEN_DELAY_MS}
        closeDelay={HOVER_CLOSE_DELAY_MS}
        onOpenChange={(next) => {
        // Nothing to show means nothing opens — and `open` must stay false so
        // the viewport follower is not armed for a card that will never
        // render. The wrapper still mounts (that is what keeps the trigger
        // stable), but it costs nothing while empty.
          setOpen(next && hasAnything && !suppressed);
          if (next) {
            if (above?.current && trigger.current) {
              setDepth(trigger.current.getBoundingClientRect().top - above.current.getBoundingClientRect().top);
            }
            if (resolveOnOpen) setResolved(resolveOnOpen());
            if (typeof fullscreen === 'function') setResolvedFullscreen(fullscreen());
            if (typeof note === 'function') setResolvedNote(note());
          }
        }}
      >
        <HoverCardTrigger ref={trigger} asChild>{children}</HoverCardTrigger>
        {hasAnything ? (
          <HoverCardContent
            data-testid='hover-preview-content'
            side={side ?? (followCanvas ? 'top' : 'left')}
            sideOffset={HOVER_PREVIEW_GAP + depth}
            avoidCollisions={followCanvas ? false : undefined}
            // Pushed in from the viewport edge rather than flush against it.
            collisionPadding={HOVER_PREVIEW_EDGE_GAP}
            // Re-enable clicks inside a modal Sheet: the modal sets the body to
            // `pointer-events: none`, which the portaled content inherits; an
            // explicit `auto` on the content lets its play / seek subtree be
            // clicked (verified with elementFromPoint). Harmless outside a modal
            // (already auto there). See the hover-preview spec §3.10 / INV-11.
            style={{ pointerEvents: 'auto' }}
            onPointerDownOutside={(event) => {
              if (event.target instanceof Node && trigger.current?.contains(event.target)) event.preventDefault();
            }}
          >
            {/* One width for every form, so a short text or a hint opens as
              wide as a picture does. */}
            <div className='group/media relative w-[220px]'>
              {content}
              {fullscreenSource ? (
                <MediaFullscreenButton onOpen={openFullscreen} className='absolute inset-e-1.5 top-1.5' />
              ) : null}
            </div>
            {shownNote ? (
              <div data-testid='hover-preview-note' className='flex w-[220px] flex-col gap-1 px-1 pt-2 pb-1 text-xs'>
                <span className='text-muted-foreground'>{t('canvas.pose.note')}</span>
                {/* Thirteen whole lines, about as tall as a text's preview. */}
                <ScrollArea viewportClassName='max-h-[208px]'>
                  <div className='pe-2'>
                    <p dir='auto'>{shownNote}</p>
                  </div>
                </ScrollArea>
              </div>
            ) : null}
          </HoverCardContent>
        ) : null}
      </HoverCard>
      {fullscreenLayer.layer}
    </>
  );
}
