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

/** The region's right to edit, and how many times it has been lost. */
interface EditRight {
  /** Whether the user may edit what the region shows; undefined outside any such region. */
  right: boolean | undefined;
  /** How many times the right went from true to false. */
  losses: number;
}

const EditRightContext = React.createContext<EditRight>({ right: undefined, losses: 0 });

/**
 * Marks a region whose content the user may or may not edit, and counts each loss of that right. The count is kept
 * where the right is given, which is always on screen, so a Space hidden while the right goes and comes back still
 * answers the loss once it shows again (design 7.2).
 * @param root0 - The provider's props.
 * @param root0.value - Whether the user may edit the region now.
 * @param root0.children - The region.
 * @returns The region with its right.
 */
export function EditRightProvider({ value, children }: { value: boolean | undefined; children?: React.ReactNode }): React.JSX.Element {
  const [state, setState] = React.useState<EditRight>({ right: value, losses: 0 });
  let current = state;
  if (state.right !== value) {
    current = { right: value, losses: state.losses + (state.right === true && value === false ? 1 : 0) };
    setState(current);
  }
  return <EditRightContext.Provider value={current}>{children}</EditRightContext.Provider>;
}

/**
 * Whether the user may edit the region now. The region's own props follow one render later (ProjectPage); whatever
 * refuses writes reads this too, so it is read-only before any overlay's owner hears of the close (design 7.2).
 * @returns The right; undefined outside any region.
 */
export function useEditRight(): boolean | undefined {
  return React.useContext(EditRightContext).right;
}

/**
 * Answers each loss of the right to edit, once, even when the right has come back by the time a hidden Space shows.
 * @param onLost - Puts away what is open, and says whether anything was; the user is then told why.
 * @returns Whether the user may edit; undefined outside any region.
 */
export function useEditRightLost(onLost: () => boolean): boolean | undefined {
  const { right, losses } = React.useContext(EditRightContext);
  const seen = React.useRef(losses);
  const latest = React.useRef(onLost);
  React.useLayoutEffect(() => {
    latest.current = onLost;
  });
  // Runs again when a hidden Space shows, which is when a loss it slept through is answered.
  React.useLayoutEffect(() => {
    if (seen.current === losses) return;
    seen.current = losses;
    if (latest.current()) toast.warning(t('project.editRightLost'));
  }, [losses]);
  return right;
}

/**
 * A count the calling part raises on each loss of the right, for a key that drops its drafts by remounting. It is
 * raised from the caller's own loss answer, which runs after its children's, so an overlay inside is put away with its
 * notice before the remount; a loss a hidden Space slept through raises it once the Space shows (design 7.2).
 * @returns How many losses the caller has answered.
 */
export function useEditRightResets(): number {
  const [resets, setResets] = React.useState(0);
  useEditRightLost(() => {
    setResets((n) => n + 1);
    return false;
  });
  return resets;
}

/** The open state every overlay root takes. */
interface OpenState {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** What a root put away with the right to edit also takes. */
interface KeepsOpen {
  /** Stays open without the right to edit: it is there to annotate, or only to look (the full-screen layer). */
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
