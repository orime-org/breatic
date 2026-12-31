// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The question a change made of a take-away and a put-in asks before the
 * first of the two (inner#1314 design §5.2): a full Space takes the delete
 * and refuses the add, which would leave the user with neither.
 */

import type { EditorState } from '@tiptap/pm/state';
import type * as Y from 'yjs';
import { ySyncPluginKey } from 'y-prosemirror';

import { docNameOf } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';

/**
 * Whether the Space of an editor's body can take an add now, with the toast
 * the refusal calls for.
 * @param state - The editor state.
 * @returns False when it cannot, and nothing may be taken away for it.
 */
export function takesAdd(state: EditorState): boolean {
  const name = docNameOf((ySyncPluginKey.getState(state) as { doc?: Y.Doc } | undefined)?.doc ?? null);
  return name === null || checkAdd(name).ok;
}
