// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { canGenerate, type NodeType } from '@breatic/shared';

/**
 * How far a press may travel and still be a click on a node, in pixels.
 *
 * Opening a note's sticky and dragging its pin share one press, and a press
 * that slides a pixel or two is how a trackpad clicks. It takes BOTH of the
 * library's knobs, because they answer different halves and both defaults are
 * against us:
 *
 *   - `nodeDragThreshold` (default 1, `@xyflow/react@12.11.2:3314`) decides
 *     whether the drag STARTS — under it no position is written.
 *   - `nodeClickDistance` (default 0, `:3728`) is handed to d3-drag as
 *     `.clickDistance()` (`@xyflow/system@0.0.79:2217`), and d3-drag installs
 *     a capture-phase `click → noevent` for any gesture that travelled
 *     further. Under it the click is delivered.
 *
 * Measured on a board with only the first one set: a two-pixel slip left the
 * pin where it was and opened nothing at all.
 */
export const NODE_DRAG_THRESHOLD = 3;

/**
 * What counts as a control inside a node: a press on one works the control,
 * it does not pick the node to work on. Only controls inside a `nodrag` area
 * count; the strip around a player's buttons is picture. A connection handle
 * starts a connection, as the lock-drag detector reads it.
 */
const NODE_CONTROL =
  'button, input, textarea, select, [contenteditable="true"], [role="slider"], [data-slot="slider"], .react-flow__handle';

/** A click xyflow reports for a node, and the press that made it. */
export interface NodePress {
  /** Where the click landed. */
  target: EventTarget | null;
  /** The node's wrapper, which xyflow reports the click from. */
  currentTarget: Element;
  /** The furthest the press moved from where it went down, in pixels. */
  travelled: number;
}

/**
 * Whether a click on a node picks the node to work on (inner#2253).
 *
 * A press that travelled past {@link NODE_DRAG_THRESHOLD} is a drag. xyflow
 * swallows the click after one only on a node it can drag, so a locked node
 * and a `nodrag` area report it. A click on a control works the control, and
 * a click in a layer the node portals out (the volume popover, the frame
 * menu) reaches the node through React though it lies outside the node's box.
 * @param press - The click and how far its press travelled.
 * @returns True when the click picks the node.
 */
export function clickPicksNode(press: NodePress): boolean {
  if (press.travelled > NODE_DRAG_THRESHOLD) return false;
  const { target } = press;
  if (!(target instanceof Element)) return true;
  if (!press.currentTarget.contains(target)) return false;
  const control = target.closest(NODE_CONTROL);
  return control === null || control.closest('.nodrag') === null;
}

/** What is known about a click that left its node as the only selected node. */
export interface NodeClickFacts {
  type: NodeType;
  readOnly: boolean;
  /** Cmd, Ctrl or Shift was held: the click builds a selection, it does not pick a node to work on. */
  withModifier: boolean;
  /** A panel of any kind (generation, tool, history, tasks and so on) is already open on this node. */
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
