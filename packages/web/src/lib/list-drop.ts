// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { arrayMove } from '@dnd-kit/sortable';

/** Where a released item landed, said in the terms the reorder calls take. */
export interface ListDrop {
  /** The item that moved. */
  id: string;
  /** The item it now sits in front of, null when it landed at the end. */
  beforeId: string | null;
}

/**
 * Turn a released drag into the move to send.
 *
 * Used by the Space tab strip and the Agent rail. dnd-kit says where an item
 * landed by naming the item it was dropped onto, and the list it drew during
 * the drag is `arrayMove` of that pair. The wire and the server both speak in
 * terms of the neighbour an item sits in front of, so the landed order is what
 * this reads that neighbour off — the two descriptions then describe the same
 * list, whichever side redraws it.
 * @param ids - The order on screen when the drag started.
 * @param activeId - The item that was dragged.
 * @param overId - The item it was released onto, null when released over nothing.
 * @returns The move to send, or null when nothing moved.
 */
export function resolveListDrop(
  ids: ReadonlyArray<string>,
  activeId: string,
  overId: string | null,
): ListDrop | null {
  if (overId === null || overId === activeId) return null;
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from === -1 || to === -1) return null;
  // arrayMove leaves the dragged id at `to`, so its successor is the anchor.
  const landed = arrayMove([...ids], from, to);
  return { id: activeId, beforeId: landed[to + 1] ?? null };
}
