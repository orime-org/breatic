// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { canComment, type ProjectRole, type SpaceType } from '@breatic/shared';

import { DOC_NAME_BUILDERS } from '@web/data/yjs/space-connection';
import { SpaceReadOnlyNotice } from '@web/pages/project/SpaceReadOnlyNotice';
import { SpaceSizeNotice } from '@web/pages/project/SpaceSizeNotice';
import { useFocusReturn, type FocusReturn } from '@web/lib/use-focus-return';
import { SPACE_TYPES } from '@web/spaces';

interface SpaceOutletProps {
  projectId: string;
  spaceId: string;
  type: SpaceType;
  /**
   * Read-only mode for the current user (viewer and commenter roles). Goes to BOTH the body,
   * which gates editing on it, and the notice, which stays quiet on it.
   */
  readOnly?: boolean;
  /**
   * The current user's role on the project. Goes to the body, and with
   * `readOnly` and the Space type decides whether the size notice shows (`mayAdd`).
   */
  myRole?: ProjectRole;
  /** Whether the project is archived; goes to the body. */
  archived?: boolean;
}

/** Space types whose annotations a commenter writes, each counting against the Space's size cap. */
const ANNOTATED_TYPES: ReadonlySet<SpaceType> = new Set<SpaceType>(['canvas', 'document', 'web_animation']);

/**
 * Whether the user can add anything to this Space, so its size cap concerns them.
 * @param readOnly - Whether the body is read-only for the user.
 * @param role - Their role on the project (an archived project reads as viewer).
 * @param type - The Space's type.
 * @returns True for an editor, and for a commenter where notes go.
 */
function mayAdd(readOnly: boolean | undefined, role: ProjectRole | undefined, type: SpaceType): boolean {
  return !readOnly || (role !== undefined && canComment(role) && ANNOTATED_TYPES.has(type));
}

/**
 * Renders one Space: its registered body, plus the read-only notice that
 * belongs to every Space type alike.
 *
 * The body comes from the `SPACE_TYPES` registry; the notice reads the
 * connection `OpenSpace` holds, which a type needs a `DOC_NAME_BUILDERS`
 * entry to have.
 * @param root0 - The component props.
 * @param root0.projectId - The id of the project the Space belongs to.
 * @param root0.spaceId - The id of the Space to render.
 * @param root0.type - The Space type used to resolve the body component.
 * @param root0.readOnly - Read-only mode for the current user; goes to the body and the notice.
 * @param root0.myRole - The current user's role on the project; goes to the body and decides the size notice.
 * @param root0.archived - Whether the project is archived; goes to the body.
 * @returns The Space body and its notice, or an error message for an unknown type.
 */
export function SpaceOutlet({
  projectId,
  spaceId,
  type,
  readOnly,
  myRole,
  archived,
}: SpaceOutletProps): React.JSX.Element {
  // Hidden by a switch of Space and shown again, the caret goes back into the
  // last element focused in this Space if it was still there on hide
  // (inner#1235 A19). React's focus events pass through portals, so a box in
  // a popover is recorded too.
  // The focus does not scroll: the user may have scrolled the element out of
  // view before leaving, and comes back to the page where it was left.
  const lastFocused = React.useRef<HTMLElement | null>(null);
  const [focusReturn] = React.useState<FocusReturn>(() => ({
    hadFocus: false,
    returning: false,
  }));
  useFocusReturn(
    focusReturn,
    () => lastFocused.current !== null && document.activeElement === lastFocused.current,
    () => lastFocused.current?.focus({ preventScroll: true }),
  );
  const def = SPACE_TYPES[type];
  if (!def) {
    return (
      <div
        data-testid='space-outlet-unknown'
        className='flex h-full w-full items-center justify-center text-sm text-status-error-foreground'
      >
        Unknown space type: {type}
      </div>
    );
  }
  const Body = def.bodyComponent;
  const contentDocName = DOC_NAME_BUILDERS[type]?.(projectId, spaceId);
  // The read-only notice is anchored INSIDE the Space, so the wrapper owns the
  // positioning context. It sits here rather than in each Space body because
  // whether a connection may write is decided per document and every type has
  // to answer for its own — one place, and each type's body stays out of it.
  //
  // `readOnly` goes to BOTH: the body uses it to gate editing, and the notice
  // uses it to stay quiet for a viewer or commenter, whose read-only is their role rather
  // than something the server took away. The size notice (inner#1790) goes to
  // whoever can add to this Space: an editor, or a commenter where notes count
  // against the cap. A viewer adds nothing and never sees it.
  // Both stack in one top-centre container, read-only first.
  return (
    <div
      className='relative h-full w-full'
      data-space-outlet={spaceId}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement) lastFocused.current = event.target;
      }}
    >
      <div className='pointer-events-none absolute top-2.5 left-1/2 z-10 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-1.5'>
        <SpaceReadOnlyNotice readOnly={readOnly} spaceType={type} />
        {mayAdd(readOnly, myRole, type) && contentDocName !== undefined ? <SpaceSizeNotice docName={contentDocName} /> : null}
      </div>
      <Body
        projectId={projectId}
        spaceId={spaceId}
        readOnly={readOnly}
        myRole={myRole}
        archived={archived}
      />
    </div>
  );
}
