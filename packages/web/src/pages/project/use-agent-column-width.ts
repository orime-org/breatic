// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Layout, LayoutChangedMeta, PanelImperativeHandle } from 'react-resizable-panels';

import { readUserPreferences, writeUserPreference } from '@web/lib/user-preferences-storage';
import {
  AGENT_COLUMN_MIN_WIDTH,
  AGENT_PANEL_ID,
  RESIZE_HANDLE_WIDTH,
  resolveWidth,
  shouldRestore,
} from '@web/pages/project/agent-column-width';
import { useCurrentUserStore } from '@web/stores/current-user';

/** What the Group and the Agent column's Panel need from this hook. */
export interface AgentColumnWidthControls {
  /** The Panel's `defaultSize`, in pixels. */
  defaultSize: string;
  /** Attach to the Group as `elementRef`. */
  groupRef: RefObject<HTMLDivElement | null>;
  /** Attach to the Agent column's Panel as `panelRef`. */
  panelRef: RefObject<PanelImperativeHandle | null>;
  /** Attach to the Group as `onLayoutChanged`. */
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void;
}

/**
 * Holds the width the user dragged the Agent column to, and puts the column
 * back on it whenever the library moves it for its own reasons.
 *
 * The two branches of `onLayoutChanged` are the two facts of §5 of the design.
 * A user gesture is the only thing that writes the set width; everything else
 * (window resize, constraint recompute, mount) is the library arriving at a
 * width of its own, which we either accept — when it already matches what the
 * window allows — or resize away from.
 *
 * Both branches read the width out of the layout they are handed. The library
 * reports a layout change synchronously, before React has re-rendered, so the
 * panel's own `getSize()` is a step behind: a keyboard resize would store the
 * width from the previous keypress. Only the container width comes from the
 * DOM, read off the Group, whose size is an input to the layout rather than a
 * result of it.
 *
 * The width is remembered per account. The project page sits behind
 * `ProtectedRoute`, so the account is known on the first render, and signing
 * in as someone else goes through `/login` and mounts the page afresh.
 * @returns The four props the Group and the Agent Panel need.
 */
export function useAgentColumnWidth(): AgentColumnWidthControls {
  const userId = useCurrentUserStore((s) => s.user?.id);
  const [initialWidth] = useState(() => readUserPreferences(userId).agentColumnWidth);
  const setWidthRef = useRef<number | null>(initialWidth);
  const panelRef = useRef<PanelImperativeHandle | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);

  const onLayoutChanged = useCallback((layout: Layout, meta: LayoutChangedMeta): void => {
    const panel = panelRef.current;
    const group = groupRef.current;
    if (!panel || !group) return;

    // Absent from the layout means the column is collapsed or the user is a
    // viewer or commenter: no width to keep, nothing to restore.
    const share = layout[AGENT_PANEL_ID];
    if (share === undefined) return;

    // The handle is a flex item of the Group but not a panel, so the width the
    // two columns divide is the Group minus the handle. Zero means the Group
    // has not been measured yet.
    const panelsWidth = group.clientWidth - RESIZE_HANDLE_WIDTH;
    if (panelsWidth <= 0) return;
    const width = (share / 100) * panelsWidth;

    if (meta.isUserInteraction) {
      // The user moved the handle to here, so this is the width they want —
      // including when a narrow window is what stopped them.
      setWidthRef.current = width;
      writeUserPreference(userId, { agentColumnWidth: Math.round(width) });
      return;
    }

    const target = resolveWidth(setWidthRef.current, panelsWidth);
    if (shouldRestore(width, target)) panel.resize(target);
  }, [userId]);

  return {
    defaultSize: `${initialWidth ?? AGENT_COLUMN_MIN_WIDTH}px`,
    groupRef,
    panelRef,
    onLayoutChanged,
  };
}
