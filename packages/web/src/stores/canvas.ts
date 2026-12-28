// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { CanvasNodeFields, CanvasProposal } from '@breatic/shared';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';

import type { SpaceRefusal } from '@web/data/yjs/space-write';
import { readUserPreferences, writeUserPreference } from '@web/lib/user-preferences-storage';

/**
 * A create intent posted by chrome for the canvas to fulfil: the node-library
 * button sits in chrome with no viewport of its own, so it posts the type and
 * the canvas decides where the node goes.
 */
export type CreateIntent = CanvasNodeFields['type'];

/**
 * A press of a proposal card (inner#2193): the group, the canvas it goes to, and the press's own reply. The canvas
 * answers on `settle` once the group is placed or could not be, which can come after its paste request answers
 * (inner#2171), so the answer reaches the press that asked whatever happened to the card or the chat meanwhile.
 */
export interface ProposalPlacement {
  /** The canvas that takes it; null while the canvas the card asked to be made does not exist yet. */
  spaceId: string | null;
  proposal: CanvasProposal;
  /** The card, by its tool call. */
  card: string;
  /** Which of the card's buttons posted it: after Run the server generates, so no generation panel opens. */
  kind: 'place' | 'run';
  /** The card's answer, called once; it also tells one placement from another, as the store copies the rest. */
  settle: (outcome: ProposalOutcome) => void;
}

/**
 * A viewport command posted by the chrome zoom toolbar for the canvas to run
 * against ReactFlow. `'zoomIn'` / `'zoomOut'` step the zoom, `'fit'` frames all
 * nodes, and `{ zoomTo }` applies an absolute zoom (preset / custom input).
 */
export type ViewportCommand =
  | 'zoomIn'
  | 'zoomOut'
  | 'fit'
  | { readonly zoomTo: number };

/**
 * A canvas history command posted by the chrome viewport toolbar for the
 * canvas to run against its per-space `Y.UndoManager`. The toolbar's undo /
 * redo buttons live outside the ReactFlow provider (same boundary as zoom),
 * so they post here and the canvas consumes it.
 */
export type HistoryCommand = 'undo' | 'redo';

/**
 * What became of a posted proposal: placed (with its nodes' ids in proposal order), failed, stopped by the canvas,
 * which has said why (a node it changes is not as the Agent read it, inner#2039; a Run asking relaxed moderation from
 * mainland China, inner#2429), or refused by the size cap because the Space is full, over its ceiling or resyncing
 * (inner#1790).
 */
export type ProposalOutcome = { placed: readonly string[] } | 'failed' | 'conflict' | SpaceRefusal;

/**
 * Canvas UI store — non-Yjs UI state for the canvas viewport.
 *
 * **Important**: real canvas data (nodes / edges / positions) lives in Yjs
 * via `data/yjs/canvas-space`. This store ONLY holds per-user UI state that
 * never needs to sync to collaborators: selection ids, hover, zoom level,
 * minimap visibility, lock-state overlay toggle, etc.
 *
 * It also carries the **chrome → canvas mailbox** (`pendingNodeCreate`): the
 * node-library button lives in chrome, outside the ReactFlow viewport, so it
 * cannot compute a drop point. It posts the *type* here; the canvas (which
 * owns the viewport) reads it, drops the node at the viewport centre, and
 * clears the mailbox via `consumePendingNodeCreate`.
 */
interface CanvasState {
  selectedNodeIds: string[];
  hoverNodeId: string | null;
  zoom: number;
  /** Remembered per account; see `restoreViewPreferences`. */
  minimapVisible: boolean;
  /**
   * Snap-to-grid toggle: when on, ReactFlow rounds dragged node positions to the
   * grid (aligned to the visible background dots). Remembered per account; see
   * `restoreViewPreferences`.
   */
  snapToGrid: boolean;
  /** Clicking a node opens its generation panel below it. Remembered per account (inner#2253). */
  generatePanelOnSelect: boolean;
  /** Clicking a node shows its tools above it. Remembered per account (inner#2253). */
  toolsOnSelect: boolean;
  /** The account view preference changes are stored under; unset before a project opens. */
  viewPreferencesOwner: string | undefined;
  showLockedOverlay: boolean;
  /** Chrome → canvas mailbox: what to create at the viewport centre. */
  pendingNodeCreate: CreateIntent | null;
  /** Chat → canvas mailbox: a proposal card's group, for the canvas it names (inner#2193). */
  pendingProposalPlacement: ProposalPlacement | null;
  /**
   * Chrome → canvas mailbox: files picked from the left "upload assets" button
   * for the canvas to turn into nodes at the viewport centre. The picker lives
   * in chrome (it must open synchronously inside the button's click to keep the
   * browser's user-activation), so it posts the `File[]` here and the canvas
   * (which owns the viewport + Yjs writes) fulfils them.
   */
  pendingUploadFiles: File[] | null;
  /** Chrome → canvas mailbox: a zoom-toolbar command for the canvas to run. */
  pendingViewportCommand: ViewportCommand | null;
  /** Chrome → canvas mailbox: an undo/redo command for the canvas to run. */
  pendingHistoryCommand: HistoryCommand | null;
  /** Chrome → canvas mailbox: the toolbar asked to arrange the whole canvas along its links (inner#1858). */
  pendingTidyUp: boolean;
  /** Canvas-internal mailbox: a node / group id the menu asked to inline-rename. */
  pendingRename: string | null;
  /** Canvas → chrome mirror: whether an undo is currently available. */
  canUndo: boolean;
  /** Canvas → chrome mirror: whether a redo is currently available. */
  canRedo: boolean;
  /** Canvas → chrome mirror: whether Tidy up has anything to arrange. */
  canTidyUp: boolean;
  setSelectedNodeIds: (ids: string[]) => void;
  addSelectedNodeId: (id: string) => void;
  clearSelection: () => void;
  setHoverNodeId: (id: string | null) => void;
  setZoom: (zoom: number) => void;
  /**
   * Load this account's minimap, snap and on-select panels, defaults when nothing is stored, and
   * store later changes under the same account.
   */
  restoreViewPreferences: (userId: string | undefined) => void;
  setMinimapVisible: (visible: boolean) => void;
  toggleMinimap: () => void;
  setSnapToGrid: (enabled: boolean) => void;
  toggleSnapToGrid: () => void;
  setGeneratePanelOnSelect: (enabled: boolean) => void;
  setToolsOnSelect: (enabled: boolean) => void;
  setShowLockedOverlay: (show: boolean) => void;
  /** Post a create intent (node-library pick). */
  requestNodeCreate: (intent: CreateIntent) => void;
  /** Post a proposal card's group for a canvas; a later press replaces one not yet taken, answering it as failed. */
  requestProposalPlacement: (placement: ProposalPlacement) => void;
  /** Hand this group, while it waits for the canvas being made, to that canvas once it exists. */
  bindProposalPlacement: (placement: ProposalPlacement, spaceId: string) => void;
  /**
   * Take the group posted for this canvas, if any.
   * @returns The placement, or null.
   */
  takeProposalPlacement: (spaceId: string) => ProposalPlacement | null;
  /** Drop this group, while it waits, when its canvas could not be made or opened, telling its card it failed. */
  dropProposalPlacement: (placement: ProposalPlacement) => void;
  /** Clear the mailbox once the canvas has fulfilled the intent. */
  consumePendingNodeCreate: () => void;
  /** Post picked upload files from chrome (left "upload assets" button). */
  requestUpload: (files: File[]) => void;
  /** Clear the upload mailbox once the canvas has fulfilled it. */
  consumePendingUpload: () => void;
  /** Post a viewport command from the chrome zoom toolbar. */
  requestViewportCommand: (command: ViewportCommand) => void;
  /** Clear the mailbox once the canvas has run the command. */
  consumeViewportCommand: () => void;
  /** Post an undo/redo command from the chrome viewport toolbar. */
  requestHistoryCommand: (command: HistoryCommand) => void;
  /** Clear the mailbox once the canvas has run the history command. */
  consumeHistoryCommand: () => void;
  /** Post a Tidy up request from the chrome viewport toolbar. */
  requestTidyUp: () => void;
  /** Clear the mailbox once the canvas has arranged itself. */
  consumeTidyUp: () => void;
  /** Mirror whether Tidy up can run, for the toolbar. */
  setCanTidyUp: (canTidyUp: boolean) => void;
  /** Post a request to inline-rename a node / group (from the right-click menu). */
  requestRename: (nodeId: string) => void;
  /** Clear the rename mailbox once the node / group has entered edit mode. */
  consumePendingRename: () => void;
  /** Mirror the canvas undo manager's availability flags for the toolbar. */
  setHistoryAvailability: (canUndo: boolean, canRedo: boolean) => void;
  /**
   * Reset the per-project canvas SESSION state to fresh (leaving a project must
   * not carry its selection or a pending request into the next entry, #1771;
   * each canvas's panel and pick go with `canvasSessions.clear()`).
   * Viewport PREFERENCES (`minimapVisible`, `snapToGrid`, `generatePanelOnSelect`,
   * `toolsOnSelect`, `zoom`) are kept — they are "how I like my canvas", not
   * "what I was doing in this project"; `restoreViewPreferences` loads all but
   * `zoom` for the next project's
   * account, and `zoom` re-syncs from the mounting canvas.
   */
  reset: () => void;
}

export const useCanvasStore = create<CanvasState>()(
  immer((set, get) => ({
    selectedNodeIds: [],
    hoverNodeId: null,
    zoom: 1,
    // The built minimap ships on (#1548) — one toolbar click turns it off.
    minimapVisible: true,
    // Snap-to-grid ships OFF — free placement is the default, snapping is opt-in.
    snapToGrid: false,
    generatePanelOnSelect: true,
    toolsOnSelect: true,
    viewPreferencesOwner: undefined,
    showLockedOverlay: false,
    pendingNodeCreate: null,
    pendingProposalPlacement: null,
    pendingUploadFiles: null,
    pendingViewportCommand: null,
    pendingHistoryCommand: null,
    pendingTidyUp: false,
    pendingRename: null,
    canUndo: false,
    canRedo: false,
    canTidyUp: false,
    setSelectedNodeIds: (ids) =>
      set((s) => {
        s.selectedNodeIds = ids;
      }),
    addSelectedNodeId: (id) =>
      set((s) => {
        if (!s.selectedNodeIds.includes(id)) s.selectedNodeIds.push(id);
      }),
    clearSelection: () =>
      set((s) => {
        s.selectedNodeIds = [];
      }),
    setHoverNodeId: (id) =>
      set((s) => {
        s.hoverNodeId = id;
      }),
    setZoom: (zoom) =>
      set((s) => {
        s.zoom = zoom;
      }),
    restoreViewPreferences: (userId) => {
      const { minimapVisible, snapToGrid, generatePanelOnSelect, toolsOnSelect } = readUserPreferences(userId);
      set((s) => {
        s.minimapVisible = minimapVisible;
        s.snapToGrid = snapToGrid;
        s.generatePanelOnSelect = generatePanelOnSelect;
        s.toolsOnSelect = toolsOnSelect;
        s.viewPreferencesOwner = userId;
      });
    },
    setMinimapVisible: (visible) => {
      set((s) => {
        s.minimapVisible = visible;
      });
      writeUserPreference(get().viewPreferencesOwner, { minimapVisible: visible });
    },
    toggleMinimap: () => get().setMinimapVisible(!get().minimapVisible),
    setSnapToGrid: (enabled) => {
      set((s) => {
        s.snapToGrid = enabled;
      });
      writeUserPreference(get().viewPreferencesOwner, { snapToGrid: enabled });
    },
    toggleSnapToGrid: () => get().setSnapToGrid(!get().snapToGrid),
    setGeneratePanelOnSelect: (enabled) => {
      set((s) => {
        s.generatePanelOnSelect = enabled;
      });
      writeUserPreference(get().viewPreferencesOwner, { generatePanelOnSelect: enabled });
    },
    setToolsOnSelect: (enabled) => {
      set((s) => {
        s.toolsOnSelect = enabled;
      });
      writeUserPreference(get().viewPreferencesOwner, { toolsOnSelect: enabled });
    },
    setShowLockedOverlay: (show) =>
      set((s) => {
        s.showLockedOverlay = show;
      }),
    requestNodeCreate: (intent) =>
      set((s) => {
        s.pendingNodeCreate = intent;
      }),
    requestProposalPlacement: (placement) => {
      const replaced = get().pendingProposalPlacement;
      set((s) => {
        s.pendingProposalPlacement = placement;
      });
      // Its card waits on an answer, and its buttons stay busy until one comes.
      replaced?.settle('failed');
    },
    bindProposalPlacement: (placement, spaceId) => {
      if (get().pendingProposalPlacement?.settle !== placement.settle) return;
      set((s) => {
        if (s.pendingProposalPlacement !== null && s.pendingProposalPlacement.spaceId === null) {
          s.pendingProposalPlacement.spaceId = spaceId;
        }
      });
    },
    takeProposalPlacement: (spaceId) => {
      const placement = get().pendingProposalPlacement;
      if (placement === null || placement.spaceId !== spaceId) return null;
      set((s) => {
        s.pendingProposalPlacement = null;
      });
      return placement;
    },
    dropProposalPlacement: (dropped) => {
      const placement = get().pendingProposalPlacement;
      if (placement === null || placement.settle !== dropped.settle) return;
      set((s) => {
        s.pendingProposalPlacement = null;
      });
      placement.settle('failed');
    },
    consumePendingNodeCreate: () =>
      set((s) => {
        s.pendingNodeCreate = null;
      }),
    requestRename: (nodeId) =>
      set((s) => {
        s.pendingRename = nodeId;
      }),
    consumePendingRename: () =>
      set((s) => {
        s.pendingRename = null;
      }),
    requestUpload: (files) =>
      set((s) => {
        s.pendingUploadFiles = files;
      }),
    consumePendingUpload: () =>
      set((s) => {
        s.pendingUploadFiles = null;
      }),
    requestViewportCommand: (command) =>
      set((s) => {
        s.pendingViewportCommand = command;
      }),
    consumeViewportCommand: () =>
      set((s) => {
        s.pendingViewportCommand = null;
      }),
    requestHistoryCommand: (command) =>
      set((s) => {
        s.pendingHistoryCommand = command;
      }),
    consumeHistoryCommand: () =>
      set((s) => {
        s.pendingHistoryCommand = null;
      }),
    requestTidyUp: () =>
      set((s) => {
        s.pendingTidyUp = true;
      }),
    consumeTidyUp: () =>
      set((s) => {
        s.pendingTidyUp = false;
      }),
    setCanTidyUp: (canTidyUp) =>
      set((s) => {
        s.canTidyUp = canTidyUp;
      }),
    setHistoryAvailability: (canUndo, canRedo) =>
      set((s) => {
        s.canUndo = canUndo;
        s.canRedo = canRedo;
      }),
    reset: () => {
      // A placement still waiting is answered, as a replaced one is: the press waiting on it ends on its card.
      const waiting = get().pendingProposalPlacement;
      set((s) => {
        s.selectedNodeIds = [];
        s.hoverNodeId = null;
        s.showLockedOverlay = false;
        s.pendingNodeCreate = null;
        s.pendingProposalPlacement = null;
        s.pendingUploadFiles = null;
        s.pendingViewportCommand = null;
        s.pendingHistoryCommand = null;
        s.pendingTidyUp = false;
        s.pendingRename = null;
        s.canUndo = false;
        s.canRedo = false;
        s.canTidyUp = false;
        // `minimapVisible` / `snapToGrid` / the on-select switches / `zoom` are viewport preferences, not
        // session state — deliberately NOT reset here (see the interface doc).
      });
      waiting?.settle('failed');
    },
  })),
);
