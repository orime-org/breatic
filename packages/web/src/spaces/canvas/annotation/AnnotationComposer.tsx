// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The box that opens where somebody put a new note, before the note exists.
 *
 * The node is created on Enter, not on the click (#1881 §8.6). Creating it
 * first and then editing it would put a note with an empty body into the
 * document for every collaborator to see, which is the invariant §6.3 rests
 * on.
 *
 * The draft runs through `reduceDraft` with the `annotation` use — the same
 * reducer the sticky's edit box and reply box use, so one transition table
 * covers all three.
 */

import { NOTE_MAX_CHARS } from '@breatic/shared';
import * as React from 'react';

import { MentionTextBox } from '@web/features/annotation-mentions/MentionTextBox';
import { useWriteInFlight } from '@web/features/annotation-send/use-write-in-flight';
import { useTranslation } from '@web/i18n/use-translation';
import { whenBlurLeaves } from '@web/lib/blur-left';
import {
  pressLandedOnTheBox,
  usePressKeepsFocus,
} from '@web/lib/use-press-keeps-focus';
import { cn } from '@web/lib/utils';
import {
  NOTE_BOX_MAX_HEIGHT,
  NOTE_EDITOR_CLASS,
  NOTE_MENTION_CLASS,
} from '@web/spaces/canvas/annotation/caps';
import { useNoteBox } from '@web/spaces/canvas/annotation/note-box-keys';
import { NoteScroller } from '@web/spaces/canvas/annotation/NoteScroller';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import {
  CLOSED_DRAFT,
  reduceDraft,
  type DraftAction,
  type DraftState,
} from '@web/stores/annotation-draft';

interface AnnotationComposerProps {
  /**
   * Called with the body when the author presses Enter on something worth
   * writing; false when the Space had no room for it.
   */
  onCommit: (content: string) => boolean | Promise<boolean>;
  /** Called whenever the box closes, whether or not anything was written. */
  onClose: () => void;
}

/**
 * Draw the new-note box.
 * @param root0 - The component props.
 * @param root0.onCommit - Receives the body worth writing, and says (or resolves to) whether it was written.
 * @param root0.onClose - Runs when the box closes, committed or not.
 * @returns The floating composer.
 */
export function AnnotationComposer({
  onCommit,
  onClose,
}: AnnotationComposerProps): React.JSX.Element {
  const t = useTranslation();
  const { spaceId } = useCanvasContext();
  // A press anywhere in the shell but the box leaves the caret where it is:
  // losing focus is how this box is told the person is done, and for a note
  // that does not exist yet that means the words go.
  const [shell, setShell] = React.useState<HTMLDivElement | null>(null);
  usePressKeepsFocus(shell, pressLandedOnTheBox);
  const [draft, setDraft] = React.useState<DraftState>(() =>
    reduceDraft(CLOSED_DRAFT, { type: 'open', use: 'annotation', text: '' }),
  );
  // The draft as it stands at the moment of an event: a state updater must
  // stay pure, and under StrictMode it runs twice, so the commit is written
  // from the handler instead. `apply` is the only writer of both.
  const draftRef = React.useRef(draft);
  const { busy, inFlight, run } = useWriteInFlight();

  const apply = React.useCallback(
    (action: DraftAction): void => {
      if (inFlight()) return;
      const next = reduceDraft(draftRef.current, action);
      if (next === draftRef.current) return;
      /** Take the next state, once whatever it commits has landed. */
      const take = (): void => {
        draftRef.current = next;
        setDraft(next);
        if (next.mode === 'closed') onClose();
      };
      const words = next.commit;
      if (words === undefined) {
        take();
        return;
      }
      // Refused, or never answered: the box stays as it was, words and all.
      run(async () => {
        if (await onCommit(words)) take();
      });
    },
    [onCommit, onClose, inFlight, run],
  );
  // §6.2's one criterion for the IME, asked by every way out of this box —
  // here that is the blur as well as the keyboard.
  const placingBoxKeys = useNoteBox(apply);

  return (
    <div
      ref={setShell}
      className={cn('w-[200px] rounded-chrome border border-note-border bg-note p-2 text-note-foreground shadow-md', NOTE_MENTION_CLASS)}
      data-testid='annotation-composer'
    >
      <NoteScroller
        cap={NOTE_BOX_MAX_HEIGHT}
        data-testid='annotation-composer-scroller'
      >
        <div
          onCompositionStart={placingBoxKeys.box.onCompositionStart}
          onCompositionEnd={placingBoxKeys.box.onCompositionEnd}
          onBlur={() => {
            // This box is the one whose content exists nowhere else, so a
            // blur that is not the user leaving must not end it.
            if (placingBoxKeys.composing()) return;
            whenBlurLeaves(spaceId, () => apply({ type: 'blur' }));
          }}
        >
          {/* Somebody pressed the tool and then clicked a spot; typing is the
              next thing they mean to do. */}
          <MentionTextBox
            value={draft.text}
            onChange={(text) => apply({ type: 'type', text })}
            onSubmit={() => apply({ type: 'save' })}
            onEscape={() => {
              apply({ type: 'escape' });
              return true;
            }}
            placeholder={t('canvas.annotation.placeholder')}
            busy={busy}
            maxLength={NOTE_MAX_CHARS}
            focusOnArrival
            testId='annotation-composer-input'
            className={NOTE_EDITOR_CLASS}
          />
        </div>
      </NoteScroller>
    </div>
  );
}
