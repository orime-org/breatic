// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { canGenerate, type NodeType } from '@breatic/shared';

/** What is known about a click that left its node as the only selected node. */
export interface NodeClickFacts {
  type: NodeType;
  readOnly: boolean;
  /** Cmd, Ctrl or Shift was held: the click builds a selection, it does not pick a node to work on. */
  withModifier: boolean;
  /** A generation or tool panel is already open on this node. */
  panelOnNode: boolean;
  generatePanelOnSelect: boolean;
}

/** What a click on a node opens (inner#2253). */
export interface NodeClickPanels {
  /** Open the generation panel below the node. */
  openGenerate: boolean;
  /**
   * The tools bar above the node belongs to this click. Whether it shows is
   * decided where it is drawn, from the node's content, its tools and the
   * switch, so it follows them while the node stays selected.
   */
  claimToolsBar: boolean;
}

const NOTHING: NodeClickPanels = { openGenerate: false, claimToolsBar: false };

/**
 * Decide what a click opens on the node it left as the only selection. The
 * generation panel follows the right-click Generate rule behind its switch; a
 * panel already open on the node stays, so clicking a node whose tool panel is
 * open does not swap it for the generation panel.
 * @param facts - The clicked node and the canvas state.
 * @returns What to open.
 */
export function panelsOnNodeClick(facts: NodeClickFacts): NodeClickPanels {
  if (facts.readOnly || facts.withModifier) return NOTHING;
  return {
    openGenerate: facts.generatePanelOnSelect && !facts.panelOnNode && canGenerate(facts.type),
    claimToolsBar: true,
  };
}
