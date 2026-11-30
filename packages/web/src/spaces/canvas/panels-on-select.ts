// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { canGenerate, type NodeType } from '@breatic/shared';

/** What is known about a node once a click has made it the lone selection. */
export interface NodeClickFacts {
  type: NodeType;
  readOnly: boolean;
  /** A reference pick is in progress; its clicks pick, they do not select. */
  picking: boolean;
  /** Cmd, Ctrl or Shift was held: the click builds a selection, it does not pick a node to work on. */
  withModifier: boolean;
  /** A generation or tool panel is already open on this node. */
  panelOnNode: boolean;
  generatePanelOnSelect: boolean;
  toolsOnSelect: boolean;
  /** The node shows an asset the tools act on (`downloadableAsset`). */
  hasContent: boolean;
  /** How many tools the catalog serves for this node. */
  toolCount: number;
}

/** What a click on a node opens (inner#2253). */
export interface NodeClickPanels {
  /** Open the generation panel below the node. */
  openGenerate: boolean;
  /** Show the tools bar above the node. */
  showTools: boolean;
}

const NOTHING: NodeClickPanels = { openGenerate: false, showTools: false };

/**
 * Decide which panels a click opens on the node it left as the lone
 * selection: the generation panel follows the right-click Generate rule, the
 * tools bar follows the right-click Tools rule, each behind its own switch.
 * A panel already open on the node stays, so clicking a node whose tool panel
 * is open does not swap it for the generation panel.
 * @param facts - The clicked node and the canvas state.
 * @returns What to open.
 */
export function panelsOnNodeClick(facts: NodeClickFacts): NodeClickPanels {
  if (facts.readOnly || facts.picking || facts.withModifier || facts.type === 'group' || facts.type === 'annotation') return NOTHING;
  return {
    openGenerate: facts.generatePanelOnSelect && !facts.panelOnNode && canGenerate(facts.type),
    showTools: facts.toolsOnSelect && facts.hasContent && facts.toolCount > 0,
  };
}
