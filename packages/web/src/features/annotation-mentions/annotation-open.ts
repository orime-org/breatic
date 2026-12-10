// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening an annotation a notice points at (inner#2342).
 *
 * The bell navigates to the Project with `{ annotationOpen: { spaceId, target } }` in the navigation state. The Project
 * page reads it, waits for its Space list, and either says the Space is gone or opens the Space and leaves the target
 * here; the Space takes it once, when it is on screen, and opens the annotation.
 */
import * as React from 'react';
import { create } from 'zustand';
import { annotationTargetSchema, type AnnotationTarget } from '@breatic/shared';
import { z } from 'zod';

/** An annotation to open: the Space it is in and where in that Space. */
export interface AnnotationOpenRequest {
  spaceId: string;
  target: AnnotationTarget;
}

const requestSchema = z.object({ spaceId: z.string().min(1), target: annotationTargetSchema });

/**
 * The request a notice put in the navigation state, if there is one.
 * @param state - `location.state`.
 * @returns The request, or null.
 * @throws {never} Never.
 */
export function readAnnotationOpen(state: unknown): AnnotationOpenRequest | null {
  const raw = typeof state === 'object' && state !== null ? (state as { annotationOpen?: unknown }).annotationOpen : undefined;
  const parsed = requestSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** What the Project page does with a request once it has its Space list. */
export type AnnotationOpenPlan = { kind: 'space-gone' } | { kind: 'open'; spaceId: string; target: AnnotationTarget };

/**
 * What to do with a request, given the Spaces the Project has.
 * @param request - The request.
 * @param spaceIds - The Project's Spaces.
 * @returns The plan.
 * @throws {never} Never.
 */
export function planAnnotationOpen(request: AnnotationOpenRequest, spaceIds: ReadonlySet<string>): AnnotationOpenPlan {
  return spaceIds.has(request.spaceId) ? { kind: 'open', ...request } : { kind: 'space-gone' };
}

interface AnnotationOpenState {
  pending: AnnotationOpenRequest | null;
  /** Leave a request for its Space. */
  request: (request: AnnotationOpenRequest) => void;
  /** The target waiting for this Space, taken so it opens once; null when none is. */
  take: (spaceId: string) => AnnotationTarget | null;
}

export const useAnnotationOpenStore = create<AnnotationOpenState>((set, get) => ({
  pending: null,
  request: (request) => set({ pending: request }),
  take: (spaceId) => {
    const pending = get().pending;
    if (pending === null || pending.spaceId !== spaceId) return null;
    set({ pending: null });
    return pending.target;
  },
}));

/**
 * Hands this Space the annotation a notice asked it to open, once, while it is mounted and on screen.
 * @param spaceId - This Space; nothing is taken without one.
 * @param onTake - Opens the annotation.
 * @throws {never} Never.
 */
export function useTakeAnnotationOpen(spaceId: string | null | undefined, onTake: (target: AnnotationTarget) => void): void {
  const pending = useAnnotationOpenStore((s) => s.pending);
  const onTakeRef = React.useRef(onTake);
  onTakeRef.current = onTake;
  React.useEffect(() => {
    if (!spaceId || pending?.spaceId !== spaceId) return;
    const target = useAnnotationOpenStore.getState().take(spaceId);
    if (target !== null) onTakeRef.current(target);
  }, [spaceId, pending]);
}
