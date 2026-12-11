// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Annotations sent and not yet written (inner#2291 design 7.1). A box that stays open for the next note empties as
 * soon as it sends; the note waits here, shown at the end of its list or thread as sending, until collab answers.
 * Written, it leaves; refused or unanswered, it stays as failed until the user retries or discards it. Kept for the
 * page's session, outside any component, so a closed dialog or a culled sticky finds its notes again.
 *
 * A retry reuses the request id while collab has not answered for good (no answer, or "still running"), so collab
 * runs it once (design 4.7); after a refusal, or once collab would have forgotten the id, a retry is a new request.
 */

import { create } from 'zustand';
import { idempotencyRetryDeadline, newId } from '@breatic/shared';
import {
  AnnotationWriteRefused,
  sendAnnotationWrite,
  type AnnotationWrite,
  type AnnotationWriteResult,
} from '@web/data/yjs/annotation-rpc-client';
import { toast } from '@web/lib/toast';

/** One note sent from a box. */
export interface QueuedAnnotation {
  id: string;
  /** Its list or thread: {@link annotationSendGroup}. */
  group: string;
  /** What the note says, as the box held it. */
  text: string;
  /** Where it points, for a note the list shows with its time (a media note). */
  label?: string;
  status: 'sending' | 'failed';
  /** The request it is, which says where it points (a media note's anchor). */
  write: AnnotationWrite;
}

/** A note with what it takes to send it again. */
interface Held extends QueuedAnnotation {
  docName: string;
  requestId: string;
  /** When its request id was first sent, which bounds how long collab remembers it. */
  pressedAt: number;
  /** Whether collab refused it, so the next send is a new request. */
  refused: boolean;
  failedMessage: string;
  onLanded?: (result: AnnotationWriteResult) => void;
}

interface QueueState {
  held: readonly Held[];
}

const useQueue = create<QueueState>(() => ({ held: [] }));

/**
 * Change one held note.
 * @param id - The note.
 * @param change - What changes.
 * @throws {never} Never.
 */
function update(id: string, change: Partial<Held>): void {
  useQueue.setState((state) => ({ held: state.held.map((note) => (note.id === id ? { ...note, ...change } : note)) }));
}

/**
 * Send one note under its request id and settle it by the answer.
 * @param note - The note.
 * @throws {never} Never; a failure marks the note.
 */
function send(note: Held): void {
  sendAnnotationWrite(note.docName, note.write, note.requestId).then(
    (result) => {
      if (!useQueue.getState().held.some((held) => held.id === note.id)) return;
      useQueue.setState((state) => ({ held: state.held.filter((held) => held.id !== note.id) }));
      note.onLanded?.(result);
    },
    (err: unknown) => {
      const refused = err instanceof AnnotationWriteRefused;
      // A refusal has already said why in its own warning.
      if (!refused) toast.error(note.failedMessage);
      update(note.id, { status: 'failed', refused });
    },
  );
}

/**
 * The key of one list or thread notes are sent to.
 * @param docName - The Space document.
 * @param target - The thread, sticky or picture within it.
 * @returns The group key.
 * @throws {never} Never.
 */
export function annotationSendGroup(docName: string, target: string): string {
  return `${docName}|${target}`;
}

/** What a box hands the queue. */
export interface PostAnnotation {
  docName: string;
  group: string;
  write: AnnotationWrite;
  text: string;
  label?: string;
  /** What an unanswered send says. */
  failedMessage: string;
  /** What follows the note's landing: its notices, its selection. */
  onLanded?: (result: AnnotationWriteResult) => void;
}

/**
 * Send a note and hold it until collab answers.
 * @param post - The note.
 * @returns Its id in the queue.
 * @throws {never} Never.
 */
export function postAnnotation(post: PostAnnotation): string {
  const note: Held = {
    id: newId(),
    group: post.group,
    text: post.text,
    ...(post.label === undefined ? {} : { label: post.label }),
    status: 'sending',
    docName: post.docName,
    write: post.write,
    requestId: newId(),
    pressedAt: Date.now(),
    refused: false,
    failedMessage: post.failedMessage,
    ...(post.onLanded === undefined ? {} : { onLanded: post.onLanded }),
  };
  useQueue.setState((state) => ({ held: [...state.held, note] }));
  send(note);
  return note.id;
}

/**
 * Send a failed note again.
 * @param id - The note.
 * @throws {never} Never.
 */
export function retryAnnotation(id: string): void {
  const note = useQueue.getState().held.find((held) => held.id === id);
  if (note === undefined || note.status !== 'failed') return;
  const fresh = note.refused || Date.now() >= idempotencyRetryDeadline('annotation', note.pressedAt);
  const next: Held = fresh
    ? { ...note, status: 'sending', refused: false, requestId: newId(), pressedAt: Date.now() }
    : { ...note, status: 'sending' };
  update(id, next);
  send(next);
}

/**
 * Rewrite the request a held note is sent with next.
 * @param id - The note.
 * @param revise - The request it becomes.
 * @throws {never} Never.
 */
export function reviseAnnotation(id: string, revise: (write: AnnotationWrite) => AnnotationWrite): void {
  const note = useQueue.getState().held.find((held) => held.id === id);
  if (note !== undefined) update(id, { write: revise(note.write) });
}

/**
 * Throw a failed note away.
 * @param id - The note.
 * @throws {never} Never.
 */
export function discardAnnotation(id: string): void {
  useQueue.setState((state) => ({ held: state.held.filter((held) => held.id !== id) }));
}

/**
 * The notes of one group, in the order they were sent.
 * @param group - The group.
 * @param held - The notes held.
 * @returns Its notes.
 * @throws {never} Never.
 */
function inGroup(group: string, held: readonly Held[]): QueuedAnnotation[] {
  return held.filter((note) => note.group === group).map(({ id, text, label, status, write }) => ({ id, group, text, ...(label === undefined ? {} : { label }), status, write }));
}

/**
 * The notes of one group, kept current.
 * @param group - The group.
 * @returns Its notes, in send order.
 * @throws {never} Never.
 */
export function useQueuedAnnotations(group: string): readonly QueuedAnnotation[] {
  return useQueue((state) => groupOf(group, state.held));
}

/** A group with nothing waiting, the same array however the rest of the queue changes. */
const NONE: QueuedAnnotation[] = [];

const cache = new WeakMap<readonly Held[], Map<string, QueuedAnnotation[]>>();

/**
 * One group's notes, the same array while nothing held changes.
 * @param group - The group.
 * @param held - The notes held.
 * @returns Its notes.
 * @throws {never} Never.
 */
function groupOf(group: string, held: readonly Held[]): readonly QueuedAnnotation[] {
  let byGroup = cache.get(held);
  if (byGroup === undefined) {
    byGroup = new Map();
    cache.set(held, byGroup);
  }
  let notes = byGroup.get(group);
  if (notes === undefined) {
    notes = inGroup(group, held);
    if (notes.length === 0) notes = NONE;
    byGroup.set(group, notes);
  }
  return notes;
}

/**
 * Empty the queue between tests.
 * @throws {never} Never.
 */
export function resetAnnotationSendQueueForTests(): void {
  useQueue.setState({ held: [] });
}
