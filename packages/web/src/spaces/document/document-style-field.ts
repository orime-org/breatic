// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One input box of the style settings dialog (inner#2142 design 9.3, 13.6).
 * The box shows the stored value until the user types, and a commit sends
 * only a changed value. A failed save shows the stored value again. A style a
 * collaborator deleted keeps what the user typed, and sends nothing more.
 */

/** Where a box stands. */
export type StyleField =
  | { readonly state: 'shown' | 'gone' }
  | { readonly state: 'typing' | 'saving' | 'deleted'; readonly draft: string };

/** What an empty commit means: the stored name back, or null (the film style's own text). */
export type StyleFieldEmpty = 'restore' | 'null';

/** What reaches a box. */
export type StyleFieldEvent =
  | { readonly type: 'type'; readonly draft: string }
  | { readonly type: 'commit'; readonly stored: string | null; readonly empty: StyleFieldEmpty }
  | { readonly type: 'reply'; readonly ok: boolean }
  | { readonly type: 'remoteChanged' | 'remoteDeleted' }
  | { readonly type: 'close'; readonly stored?: string | null; readonly empty?: StyleFieldEmpty };

/** What the dialog carries out for a box. */
export type StyleFieldEffect = { readonly kind: 'send'; readonly value: string | null };

/** A box and what to carry out. */
export interface StyleFieldStep {
  readonly field: StyleField;
  readonly effects: readonly StyleFieldEffect[];
}

/**
 * A commit of what was typed.
 * @param draft - What the box holds.
 * @param stored - The stored value.
 * @param empty - What an empty commit means.
 * @returns The box after and what to send.
 */
function commit(draft: string, stored: string | null, empty: StyleFieldEmpty): StyleFieldStep {
  const blank = draft.trim() === '';
  if (blank && empty === 'restore') return { field: { state: 'shown' }, effects: [] };
  const value = blank ? null : draft;
  if (value === stored) return { field: { state: 'shown' }, effects: [] };
  return { field: { state: 'saving', draft }, effects: [{ kind: 'send', value }] };
}

/**
 * The box after an event (design 13.6).
 * @param field - The box before.
 * @param event - What happened.
 * @returns The box after and what to carry out.
 */
export function reduceStyleField(field: StyleField, event: StyleFieldEvent): StyleFieldStep {
  const same: StyleFieldStep = { field, effects: [] };
  switch (field.state) {
    case 'gone':
      return same;
    case 'shown':
      if (event.type === 'type') return { field: { state: 'typing', draft: event.draft }, effects: [] };
      return event.type === 'remoteDeleted' ? { field: { state: 'gone' }, effects: [] } : same;
    case 'typing':
      switch (event.type) {
        case 'type':
          return { field: { state: 'typing', draft: event.draft }, effects: [] };
        case 'commit':
          return commit(field.draft, event.stored, event.empty);
        case 'close':
          return event.stored === undefined || event.empty === undefined ? same : commit(field.draft, event.stored, event.empty);
        case 'remoteDeleted':
          return { field: { state: 'deleted', draft: field.draft }, effects: [] };
        default:
          return same;
      }
    case 'saving':
      switch (event.type) {
        case 'type':
          return { field: { state: 'saving', draft: event.draft }, effects: [] };
        case 'reply':
          // A failed save was told by the page that sent it; the box shows the stored value again.
          return { field: { state: 'shown' }, effects: [] };
        case 'remoteDeleted':
          return { field: { state: 'deleted', draft: field.draft }, effects: [] };
        default:
          return same;
      }
    case 'deleted':
      if (event.type === 'type') return { field: { state: 'deleted', draft: event.draft }, effects: [] };
      return event.type === 'close' ? { field: { state: 'gone' }, effects: [] } : same;
  }
}
