// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel's session (inner#2142 design 13.2), the one place it
 * changes. Pure, as the AI dialog's session is (`document-ai-session.ts`):
 * it returns the next session and the effects the panel carries out (send,
 * abort, write, toast). A new seq voids the old one, so a frame of an earlier
 * request never reaches the items.
 */

import { mergeExtractItems, sectionMergeTarget, type ExtractItem, type SettingKind } from '@breatic/shared';

/** Where a session stands; no session means the panel is closed. */
export type ExtractSessionState = 'streaming' | 'stopped' | 'done' | 'failed';

/** One item in the panel; each becomes a new card. */
export interface ExtractEntry {
  readonly item: ExtractItem;
  readonly checked: boolean;
  /** The sections of a long document it has taken items from (design 17.6). */
  readonly sections: readonly number[];
}

/** The open panel's session. */
export interface ExtractSession {
  readonly state: ExtractSessionState;
  readonly kind: SettingKind;
  /** The request the session listens to. */
  readonly seq: number;
  readonly entries: readonly ExtractEntry[];
  /** The style chosen for the insert, null for none. */
  readonly styleId: string | null;
}

/** Where the checked items go. */
export type ExtractTarget = { readonly kind: 'here' } | { readonly kind: 'other'; readonly spaceId: string };

/** Why an insert was refused before writing. */
export type ExtractRefusal = 'readOnly' | 'full' | 'unavailable';

/** What reaches the session. */
export type ExtractSessionEvent =
  | { readonly type: 'open'; readonly kind: SettingKind; readonly styleId: string | null }
  | { readonly type: 'item'; readonly seq: number; readonly section: number; readonly item: ExtractItem }
  | { readonly type: 'done' | 'error'; readonly seq: number }
  | { readonly type: 'stop' | 'retry' | 'close' }
  | { readonly type: 'toggle'; readonly index: number }
  | { readonly type: 'style'; readonly styleId: string | null }
  | { readonly type: 'insert'; readonly target: ExtractTarget; readonly refusal: ExtractRefusal | null };

/** What the panel carries out. */
export type ExtractEffect =
  | { readonly kind: 'request'; readonly seq: number; readonly extract: SettingKind }
  | { readonly kind: 'abort'; readonly seq: number }
  | {
    readonly kind: 'write';
    readonly target: ExtractTarget;
    readonly extract: SettingKind;
    readonly items: readonly ExtractItem[];
    readonly styleId: string | null;
  }
  | { readonly kind: 'toastFailure' }
  | { readonly kind: 'toastRefused'; readonly refusal: ExtractRefusal };

/** A session and what to carry out. */
export interface ExtractStep {
  readonly session: ExtractSession | null;
  readonly effects: readonly ExtractEffect[];
}

/**
 * No change.
 * @param session - The session.
 * @returns It, with no effects.
 */
function unchanged(session: ExtractSession | null): ExtractStep {
  return { session, effects: [] };
}

/**
 * A new request, with no items.
 * @param session - The session before.
 * @param kind - What to extract.
 * @param styleId - The chosen style.
 * @returns The streaming session and its request.
 */
function request(session: ExtractSession | null, kind: SettingKind, styleId: string | null): ExtractStep {
  const seq = (session?.seq ?? 0) + 1;
  return { session: { state: 'streaming', kind, seq, entries: [], styleId }, effects: [{ kind: 'request', seq, extract: kind }] };
}

/**
 * The session after an event (design 13.2).
 * @param session - The session before, null when the panel is closed.
 * @param event - What happened.
 * @returns The session after and what to carry out.
 */
export function reduceExtractSession(session: ExtractSession | null, event: ExtractSessionEvent): ExtractStep {
  if (event.type === 'open') {
    if (session === null) return request(null, event.kind, event.styleId);
    if (session.state !== 'failed' && session.kind === event.kind) return unchanged(session);
    const next = request(session, event.kind, session.styleId);
    return session.state === 'streaming' ? { ...next, effects: [{ kind: 'abort', seq: session.seq }, ...next.effects] } : next;
  }
  if (session === null) return unchanged(null);
  const streaming = session.state === 'streaming';
  const finished = session.state === 'stopped' || session.state === 'done';
  switch (event.type) {
    case 'item': {
      if (!streaming || event.seq !== session.seq) return unchanged(session);
      // An item of a name another section already gave merges into that entry (design 17.6).
      const at = sectionMergeTarget(session.entries, session.kind, event.item, event.section);
      const entries = at === -1
        ? [...session.entries, { item: event.item, checked: true, sections: [event.section] }]
        : session.entries.map((entry, index) =>
          index === at ? { ...entry, item: mergeExtractItems(entry.item, event.item), sections: [...entry.sections, event.section] } : entry);
      return unchanged({ ...session, entries });
    }
    case 'done':
      return streaming && event.seq === session.seq ? unchanged({ ...session, state: 'done' }) : unchanged(session);
    case 'error':
      // Failures toast here, in this branch only (design 13.2 invariant).
      return streaming && event.seq === session.seq
        ? { session: { ...session, state: 'failed', entries: [] }, effects: [{ kind: 'toastFailure' }] }
        : unchanged(session);
    case 'stop':
      return streaming ? { session: { ...session, state: 'stopped' }, effects: [{ kind: 'abort', seq: session.seq }] } : unchanged(session);
    case 'retry':
      return streaming ? unchanged(session) : request(session, session.kind, session.styleId);
    case 'close':
      return { session: null, effects: streaming ? [{ kind: 'abort', seq: session.seq }] : [] };
    case 'toggle':
      return unchanged({
        ...session,
        entries: session.entries.map((entry, at) => (at === event.index ? { ...entry, checked: !entry.checked } : entry)),
      });
    case 'style':
      return unchanged({ ...session, styleId: event.styleId });
    case 'insert': {
      const items = session.entries.filter((entry) => entry.checked).map((entry) => entry.item);
      if (!finished || items.length === 0) return unchanged(session);
      if (event.refusal !== null) return { session, effects: [{ kind: 'toastRefused', refusal: event.refusal }] };
      return { session: null, effects: [{ kind: 'write', target: event.target, extract: session.kind, items, styleId: session.styleId }] };
    }
  }
}
