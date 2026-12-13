// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Motion Space's annotations (#1490 design §7.1, §10.1, §13.8): the one owner of opening a thread. Every entry (a
 * marker on the slider, a pin on the frame, an item in the panel, "Modified from" with open annotations, later a
 * notification) calls `openThread`, which shows the thread's result at its time, opens the annotation panel, makes the
 * thread visible there (All when it is resolved, scrolled to when it is below the fold), closes the details popover and
 * opens the thread's card. Unsent replies are kept here by thread, so a card that unmounts (closed, a result being
 * read, an annotation being added) gets its words back when it shows again; Document keeps them outside its cards too.
 */

import * as React from 'react';
import type { ThreadData } from '@blocknote/core/comments';
import type { WebAnimationAnchor } from '@breatic/shared/space-content';

import { anchorOf, type SendingAnnotation } from '@web/spaces/web-animation/annotation-groups';
import { revealWithin } from '@web/lib/reveal-within';

/** Which threads the annotation panel lists. */
export type AnnotationFilter = 'open' | 'all';

/** A thread with its anchor. */
export interface AnchoredThread {
  thread: ThreadData;
  anchor: WebAnimationAnchor;
}

/** What the annotations are tied to. */
export interface MotionAnnotationsInput {
  /** The Space's threads, from `useThreads`. */
  threads: ThreadData[];
  /** The Space's annotations sent and not yet written. */
  sending: readonly SendingAnnotation[];
  /** The shown result. */
  selectedId: string | null;
  /** The thread the selection was asked to focus, until the playhead reaches its time. */
  focusThreadId: string | null;
  /** The result the shown modification started from. */
  baseExecutionId: string | null;
  /** Runs a change of the shown result once the annotation being written allows it. */
  showResult: (go: () => void) => void;
  /** Shows a result by id, focusing a thread on it. */
  locate: (executionId: string, threadId: string | null) => void;
  /** Opens the annotation panel. */
  openPanel: () => void;
  seek: (seconds: number) => void;
  /** Says the playhead reached the focused thread. */
  onFocused: (threadId: string) => void;
}

/** The annotations and what opens, closes and keeps them. */
export interface MotionAnnotations {
  /** The live threads on the shown result. */
  resultThreads: AnchoredThread[];
  /** Those being sent on the shown result. */
  resultSending: readonly SendingAnnotation[];
  /** The thread whose card is open. */
  activeThread: AnchoredThread | null;
  /** The annotation being sent whose card is open; one card is open at a time. */
  activeSending: SendingAnnotation | null;
  /** Which card is open: the same one while what it holds goes from sent to written. */
  cardKey: string | null;
  unresolvedCount: number;
  /** How many open threads the result a modification started from has. */
  openOnBaseCount: number;
  filter: AnnotationFilter;
  setFilter: (filter: AnnotationFilter) => void;
  /** The annotation panel's scroller. */
  viewportRef: React.RefObject<HTMLDivElement | null>;
  /** Unsent replies by thread. */
  drafts: ReadonlyMap<string, string>;
  setDraft: (threadId: string, body: string) => void;
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
  /** Opens the card of a thread, or of an annotation being sent, on its result. */
  openThread: (id: string) => void;
  /** "Modified from": the base result's earliest open thread, or the base result itself. */
  openBase: () => void;
  closeThread: () => void;
  /** Opens the card of an annotation the user just sent on the shown result. */
  showSent: (id: string) => void;
  /** Puts the written thread's card where the sent annotation's is open. */
  showWritten: (id: string, threadId: string) => void;
}

/**
 * The Motion Space's annotations and the one way to open one.
 * @param input - What the annotations are tied to.
 * @returns The annotations and their controls.
 * @throws {never} Never.
 */
export function useMotionAnnotations(input: MotionAnnotationsInput): MotionAnnotations {
  const { threads, sending, selectedId, focusThreadId, baseExecutionId, showResult, locate, openPanel, seek, onFocused } = input;
  // The thread or the annotation being sent whose card is open, and the card's key: kept when a sent one is written, so
  // the same card takes the thread.
  const [openCard, setOpenCard] = React.useState<{ id: string; key: string } | null>(null);
  const activeThreadId = openCard?.id ?? null;
  const cardKey = openCard?.key ?? null;
  const [filter, setFilter] = React.useState<AnnotationFilter>('open');
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const [drafts, setDrafts] = React.useState<ReadonlyMap<string, string>>(() => new Map());
  // A request to bring a thread's item into view, served once: every request is a new object, and showing the Space
  // again replays the effect with the request already served.
  const [reveal, setReveal] = React.useState<{ threadId: string } | null>(null);
  const served = React.useRef<{ threadId: string } | null>(null);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);

  const resultThreads = React.useMemo(() => threads.flatMap((thread) => {
    const anchor = anchorOf(thread);
    return anchor !== null && anchor.executionId === selectedId ? [{ thread, anchor }] : [];
  }), [threads, selectedId]);
  const activeThread = React.useMemo(() => {
    const thread = threads.find((item) => item.id === activeThreadId);
    const anchor = thread === undefined ? null : anchorOf(thread);
    return thread === undefined || anchor === null ? null : { thread, anchor };
  }, [threads, activeThreadId]);
  const resultSending = React.useMemo(() => sending.filter((item) => item.anchor.executionId === selectedId), [sending, selectedId]);
  const activeSending = resultSending.find((item) => item.id === activeThreadId) ?? null;
  const activeAnchor = activeThread?.anchor ?? sending.find((item) => item.id === activeThreadId)?.anchor ?? null;
  // A thread's card belongs to its result: once another result shows, whichever entry showed it, the card closes and
  // does not come back on returning (design §7.1, §10.1). A result still being read shows none yet and closes nothing.
  const [shownId, setShownId] = React.useState(selectedId);
  if (selectedId !== shownId) {
    setShownId(selectedId);
    if (selectedId !== null && activeAnchor !== null && activeAnchor.executionId !== selectedId) setOpenCard(null);
  }
  const unresolvedCount = threads.filter((thread) => !thread.resolved && thread.deletedAt === undefined).length;
  // The open threads on the result a modification started from, earliest first (design §10.1).
  const openOnBase = React.useMemo(() => threads.flatMap((thread) => {
    const anchor = anchorOf(thread);
    return !thread.resolved && anchor !== null && anchor.executionId === baseExecutionId ? [{ id: thread.id, timeSeconds: anchor.timeSeconds }] : [];
  }).sort((a, b) => a.timeSeconds - b.timeSeconds), [threads, baseExecutionId]);

  const openThread = React.useCallback((threadId: string): void => {
    const thread = threads.find((item) => item.id === threadId);
    const anchor = thread === undefined ? sending.find((item) => item.id === threadId)?.anchor ?? null : anchorOf(thread);
    if (anchor === null) return;
    showResult(() => {
      setDetailsOpen(false);
      setOpenCard({ id: threadId, key: threadId });
      if (thread?.resolved === true) setFilter('all');
      setReveal({ threadId });
      openPanel();
      locate(anchor.executionId, threadId);
    });
  }, [threads, sending, showResult, openPanel, locate]);
  const openBase = React.useCallback((): void => {
    const earliest = openOnBase[0];
    if (earliest !== undefined) {
      openThread(earliest.id);
      return;
    }
    if (baseExecutionId === null) return;
    showResult(() => {
      setDetailsOpen(false);
      locate(baseExecutionId, null);
    });
  }, [openOnBase, openThread, baseExecutionId, showResult, locate]);
  const closeThread = React.useCallback((): void => setOpenCard(null), []);
  const showSent = React.useCallback((id: string): void => {
    setOpenCard({ id, key: id });
  }, []);
  const showWritten = React.useCallback((id: string, threadId: string): void => setOpenCard((open) => (open?.id === id ? { id: threadId, key: open.key } : open)), []);
  const setDraft = React.useCallback((threadId: string, body: string): void => setDrafts((current) => {
    const next = new Map(current);
    if (body === '') next.delete(threadId);
    else next.set(threadId, body);
    return next;
  }), []);

  // The panel opens in the same render as the request, so its scroller and the item are there now.
  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (reveal === null || reveal === served.current || viewport === null) return;
    served.current = reveal;
    const item = [...viewport.querySelectorAll<HTMLElement>('[data-thread-id]')].find((element) => element.dataset.threadId === reveal.threadId);
    if (item !== undefined) revealWithin(viewport, item);
  }, [reveal]);
  // The playhead jumps once the focused thread's result shows, and the focus is spent (design §10.1, §13.2).
  React.useEffect(() => {
    if (focusThreadId === null || activeAnchor === null || activeThreadId !== focusThreadId || activeAnchor.executionId !== selectedId) return;
    seek(activeAnchor.timeSeconds);
    onFocused(focusThreadId);
  }, [focusThreadId, activeAnchor, activeThreadId, selectedId, seek, onFocused]);

  return {
    resultThreads, resultSending, activeThread, activeSending, cardKey, unresolvedCount, openOnBaseCount: openOnBase.length, filter, setFilter, viewportRef,
    drafts, setDraft, detailsOpen, setDetailsOpen, openThread, openBase, closeThread, showSent, showWritten,
  };
}
