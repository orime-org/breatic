// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { TextToolRunDetail, TextToolRunPage } from '@breatic/shared';
import type { TextResultScope } from '@web/features/text-results/text-results-context';
export type { TextResultScope } from '@web/features/text-results/text-results-context';

/** One result read, separate from the original producer's four states. */
export interface TextResultReading {
  readonly phase: 'closed' | 'reading' | 'waiting' | 'terminal' | 'read_error' | 'unavailable';
  readonly seq: number;
  readonly runId: string | null;
  readonly known: TextToolRunDetail | null;
}

/** One bounded list shared by the Project and current Document entrances. */
export interface TextResultListing {
  readonly phase: 'closed' | 'loading' | 'empty' | 'ready' | 'error' | 'unavailable';
  readonly seq: number;
  readonly scope: TextResultScope;
  readonly page: TextToolRunPage | null;
}

export const INITIAL_TEXT_READING: TextResultReading = { phase: 'closed', seq: 0, runId: null, known: null };
export const INITIAL_TEXT_LISTING: TextResultListing = { phase: 'closed', seq: 0, scope: { kind: 'project' }, page: null };

/** Events observed by the detail; old response sequence numbers never own it. */
export type TextResultReadEvent =
  | { readonly type: 'read'; readonly runId: string }
  | { readonly type: 'received'; readonly seq: number; readonly run: TextToolRunDetail }
  | { readonly type: 'error'; readonly seq: number }
  | { readonly type: 'unavailable' }
  | { readonly type: 'close' };

/** Events observed by the list, whose refresh never starts a generation. */
export type TextResultListEvent =
  | { readonly type: 'load'; readonly scope: TextResultScope }
  | { readonly type: 'received'; readonly seq: number; readonly page: TextToolRunPage }
  | { readonly type: 'error'; readonly seq: number }
  | { readonly type: 'unavailable' }
  | { readonly type: 'close' };

/**
 * Observe a private result without changing its producer.
 * @param state - The prior observation.
 * @param event - The current request or response.
 * @returns Its new observation.
 */
export function reduceTextResultReading(state: TextResultReading, event: TextResultReadEvent): TextResultReading {
  if (event.type === 'close') return { ...INITIAL_TEXT_READING, seq: state.seq + 1 };
  if (event.type === 'read') return { phase: 'reading', seq: state.seq + 1, runId: event.runId, known: state.runId === event.runId ? state.known : null };
  if (event.type === 'unavailable') return state.phase === 'closed' ? state : { phase: 'unavailable', seq: state.seq + 1, runId: state.runId, known: null };
  if (state.phase !== 'reading' || event.seq !== state.seq) return state;
  if (event.type === 'error') return { ...state, phase: 'read_error' };
  if (event.run.id !== state.runId) return state;
  if (state.known !== null && state.known.status !== 'running'
    && (event.run.status !== state.known.status || event.run.result !== state.known.result)) return { ...state, phase: 'read_error' };
  return { ...state, phase: event.run.status === 'running' ? 'waiting' : 'terminal', known: event.run };
}

/**
 * Observe a Project's current-person records.
 * @param state - The prior page.
 * @param event - The current request or response.
 * @returns Its new page observation.
 */
export function reduceTextResultListing(state: TextResultListing, event: TextResultListEvent): TextResultListing {
  if (event.type === 'close') return { ...INITIAL_TEXT_LISTING, seq: state.seq + 1 };
  if (event.type === 'load') {
    const same = state.scope.kind === event.scope.kind && (state.scope.kind === 'project' || (event.scope.kind === 'document' && state.scope.spaceId === event.scope.spaceId));
    return { phase: 'loading', seq: state.seq + 1, scope: event.scope, page: same ? state.page : null };
  }
  if (event.type === 'unavailable') return state.phase === 'closed' ? state : { ...state, phase: 'unavailable', seq: state.seq + 1, page: null };
  if (state.phase !== 'loading' || event.seq !== state.seq) return state;
  if (event.type === 'error') return { ...state, phase: 'error' };
  return { ...state, phase: event.page.runs.length === 0 ? 'empty' : 'ready', page: event.page };
}
