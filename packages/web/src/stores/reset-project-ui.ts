// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useCanvasStore } from '@web/stores/canvas';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { canvasSessions } from '@web/stores/canvas-session';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { useDocumentCanvasInserts } from '@web/stores/document-canvas-inserts';
import { useDocumentProposals } from '@web/stores/document-proposals';
import { useDocumentSettingLandings } from '@web/stores/document-setting-landings';
import { useFollowStore } from '@web/stores/follow';
import { useRelaxedModerationDialog } from '@web/stores/relaxed-moderation-dialog';
import { useSceneProposals } from '@web/stores/scene-proposals';
import { useUIStore } from '@web/stores/ui';

/**
 * Reset every project-scoped UI store to a fresh state — call when the user
 * LEAVES or SWITCHES a project so the next entry starts clean (#1771: e.g. the
 * Generate panel left open must not reopen on re-entry). These stores are module
 * singletons that survive React unmount, so nothing resets them without this
 * explicit teardown; a `key={projectId}` remount would NOT help (it only resets
 * component-local `useState`, not module singletons).
 *
 * Each store resets only its per-project SESSION state. Deliberately preserved:
 *   - layout preferences (`useUIStore` sidebar / chat-panel collapse),
 *   - canvas viewport preferences (`useCanvasStore` minimap / snap / zoom),
 *   the chat-panel collapse, minimap and snap being loaded for the next
 *   project's account by `ProjectPage` (`restoreAgentPanel`,
 *   `restoreViewPreferences`) before its workspace mounts.
 * Deliberately UNTOUCHED: `useSpaceOperationsStore` — it refcounts real in-flight
 * upload work, not UI panel state; clearing it could mask a lost local write-back.
 * @param projectId - The project being left. Its conversations are dropped by
 *   name rather than by clearing everything, because the runtime holds them
 *   keyed by conversation and another project's may be in there too.
 */
export function resetProjectUiStores(projectId: string): void {
  // Chat is not only panel state: a turn may be running, and leaving says
  // more plainly than any dropped connection that nobody is listening. It is
  // stopped rather than abandoned, because once this project is off the
  // screen there is no stop button anywhere for it — the model would keep
  // going on the user's account with the switch out of reach.
  conversationRuntime.leaveProject(projectId);
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  canvasGraphs.clear();
  useUIStore.getState().reset();
  useDocumentProposals.getState().reset();
  // Setting cards waiting for a document of this project end without a word (inner#2142 design 13.4).
  useDocumentSettingLandings.getState().reset();
  useDocumentCanvasInserts.getState().reset();
  // No 3D Space of this project receives any more, and a proposal it had not
  // taken must not open a dialog in the next one (inner#1691).
  useSceneProposals.getState().reset();
  // Following a member of this project means nothing in the next one, and
  // leaving is not a stop the user needs telling about (#920).
  useFollowStore.getState().reset();
  useRelaxedModerationDialog.setState({ open: false });
}
