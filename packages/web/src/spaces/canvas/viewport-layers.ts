// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The z-indexes the canvas hands out inside the viewport's stacking context,
 * in one place so each layer can be derived from the ones it has to clear.
 */

/**
 * Where a pin paints: above every node, so a note stays visible while the
 * thing it points at is being worked on. A selected pin gets xyflow's +1000
 * on top.
 *
 * The ceiling it has to clear is a group member whose group is selected
 * (xyflow adds SELECTED_NODE_Z, 1000, to the group, and `calculateChildXYZ`
 * gives the member `parentZ + 1`, so 1001 is the highest a node other than a
 * pin reaches). That holds on two conditions.
 *
 * Groups stay one level deep, which four separate places enforce:
 * `group-toolbar.ts`'s `allLoose` (a group cannot be put inside a new
 * group), `group-drag.ts`'s `draggedMembers` filter (a group dragged over
 * another never reparents), the loose-node filter inside `CanvasSpace.tsx`'s
 * `commitGroupResize` (a grown group swallows loose nodes only), and
 * `node-clipboard.ts`'s group branch, which drops the parentId it just
 * resolved (a pasted group is always a root — and that payload is parsed
 * out of the clipboard, so it is the one path an outside shape can enter).
 * Nesting two levels would put a member at 1002, level with a pin.
 *
 * And `zIndexMode` stays `'basic'`, its default, which we never override.
 * Under `'auto'` xyflow adds `rootParentIndex * 10` to a root that has
 * children, counting from 1, on top of whatever `calculateZ` already gave
 * it — so the FIRST selected group with children lands on 1010 and its
 * member on 1011.
 */
export const ANNOTATION_PIN_Z = 1002;

/**
 * What xyflow adds to a selected node's z: `SELECTED_NODE_Z`
 * (`@xyflow/system@0.0.79:1547`), applied by `calculateZ` whenever
 * `elevateNodesOnSelect` is on — its default (`@xyflow/react@12.11.2:3338`),
 * which we never override.
 */
export const XYFLOW_SELECTED_NODE_Z = 1000;

/**
 * Stacking for what the canvas draws over its nodes inside the viewport
 * portal, the new-note box and the expand frame: above every node on the
 * board, selected or not. Peers' pointers sit one above it.
 *
 * Derived rather than picked, because picked is how it went wrong — written as
 * 1000 it sat UNDER an ordinary pin, and measured on a board, a note already
 * on the canvas painted over the box somebody was typing into. The
 * ceiling is the highest z we hand a node plus what xyflow adds on selection;
 * anything at or below it is a node this box can end up behind.
 *
 * The box and the nodes share one stacking context — `.react-flow__nodes`
 * sets no z of its own, so both resolve against `.react-flow__viewport`, which
 * is where the ViewportPortal puts this. Measured: the node wrapper carries
 * its z-index inline and the viewport carries 2.
 */
export const VIEWPORT_TOP_Z = ANNOTATION_PIN_Z + XYFLOW_SELECTED_NODE_Z + 1;

/**
 * Stacking for the selection plus's preview wires (inner#2216): one above a
 * selected node, the layer xyflow draws its own in-progress connection line
 * on (`svg.react-flow__connectionline`, z 1001), so a wire passing behind a
 * neighbouring source stays one unbroken line. They render through the
 * viewport portal, which shares the `.react-flow__viewport` stacking context
 * with the node wrappers (see {@link VIEWPORT_TOP_Z}), and take no pointer.
 */
export const SELECTION_ADD_PREVIEW_Z = XYFLOW_SELECTED_NODE_Z + 1;
