// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What happens to an open overlay once the user may no longer edit the region it is in (inner#2291 design 7.2): an
 * Editor made Commenter or Viewer, or the Project archived. The overlay primitives' roots in `components/ui` and the
 * inline rename boxes listen here, so a new dialog or menu is put away without doing anything of its own.
 */

import * as React from 'react';
import { t } from '@breatic/shared';

import { toast } from '@web/lib/toast';

/** Whether the user may edit what the region shows; undefined outside any such region. */
const EditRightContext = React.createContext<boolean | undefined>(undefined);

/** Marks a region whose content the user may or may not edit. */
export const EditRightProvider = EditRightContext.Provider;

/**
 * Whether the user may edit the region now. The region's own props follow one render later (ProjectPage); whatever
 * refuses writes reads this too, so it is read-only before any overlay's owner hears of the close (design 7.2).
 * @returns The right; undefined outside any region.
 */
export function useEditRight(): boolean | undefined {
  return React.useContext(EditRightContext);
}

/**
 * Answers the loss of the right to edit.
 * @param onLost - Puts away what is open, and says whether anything was; the user is then told why.
 * @returns Whether the user may edit; undefined outside any region.
 */
export function useEditRightLost(onLost: () => boolean): boolean | undefined {
  const right = React.useContext(EditRightContext);
  // Kept in effects alone, so a loss while a hidden Space's effects rest is answered once it shows again.
  const had = React.useRef(right);
  const latest = React.useRef(onLost);
  React.useLayoutEffect(() => {
    latest.current = onLost;
  });
  React.useLayoutEffect(() => {
    const lost = had.current === true && right === false;
    had.current = right;
    if (lost && latest.current()) toast.warning(t('project.editRightLost'));
  }, [right]);
  return right;
}

/** The open state every overlay root takes. */
interface OpenState {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** What a root put away with the right to edit also takes. */
interface KeepsOpen {
  /** Stays open without the right to edit: it is there to annotate. */
  keepWithoutEditRight?: boolean;
}

/**
 * An overlay primitive's root that is put away with the right to edit.
 * @param Root - The primitive's root.
 * @returns The root.
 */
export function closesWithEditRight<P extends object>(Root: React.ComponentType<P>): (props: P & KeepsOpen) => React.JSX.Element {
  /**
   * The root.
   * @param props - The primitive's own, and whether it stays open.
   * @returns The primitive's root.
   */
  return function ClosesWithEditRight(props: P & KeepsOpen): React.JSX.Element {
    const { keepWithoutEditRight = false, ...root } = props;
    const { open: held, defaultOpen = false, onOpenChange } = root as OpenState;
    const [own, setOwn] = React.useState(defaultOpen);
    const open = held ?? own;
    /**
     * Opens or closes it.
     * @param next - Which.
     */
    const change = (next: boolean): void => {
      if (held === undefined) setOwn(next);
      else onOpenChange?.(next);
    };
    // Radix tells the user of a root that keeps its own state once the change is on screen; this root keeps it instead.
    const told = React.useRef(own);
    React.useEffect(() => {
      if (told.current === own) return;
      told.current = own;
      onOpenChange?.(own);
    }, [own, onOpenChange]);
    // Off the screen while an owner that is waiting for the server keeps it open.
    const [putAway, setPutAway] = React.useState(false);
    const lost = React.useRef(false);
    const right = useEditRightLost(() => {
      if (!open || keepWithoutEditRight) return false;
      setPutAway(true);
      lost.current = true;
      return true;
    });
    // The owner hears of the close in the passive phase of the render that took the right: after the region's write
    // guards went read-only in its layout phase, so a commit on close is refused, and before the next render, which
    // may take away the entry that holds this root (design 7.2).
    React.useEffect(() => {
      if (!lost.current) return;
      lost.current = false;
      if (held === undefined) {
        told.current = false;
        setOwn(false);
      }
      onOpenChange?.(false);
    }, [right, held, onOpenChange]);
    if (putAway && (!open || right !== false)) setPutAway(false);
    return <Root {...(root as P)} open={open && !putAway} onOpenChange={change} />;
  };
}
