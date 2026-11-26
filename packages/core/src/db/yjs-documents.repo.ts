// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `yjs_documents` read both collab and server ask: whether a named Space
 * or meta document is live. Collab skips a task event for a Space that is
 * gone; server refuses a focus crop's ticket naming a Space that is not this
 * project's live canvas (breatic#1532 design 4.6a). Every other query on the
 * table is collab's and lives in its own repo.
 */

import { and, eq, isNull } from "drizzle-orm";
import { yjsDb } from "@core/db/client.js";
import { yjsDocuments } from "@core/db/yjs-schema.js";

/**
 * Whether a document is a live Space or meta document: its row exists and is not soft-deleted.
 * @param name - Full doc name.
 * @returns True when a live row holds it.
 * @throws {Error} When the Yjs database read fails.
 */
export async function isLiveDoc(name: string): Promise<boolean> {
  const rows = await yjsDb
    .select({ name: yjsDocuments.name })
    .from(yjsDocuments)
    .where(and(eq(yjsDocuments.name, name), isNull(yjsDocuments.deletedAt)))
    .limit(1);
  return rows.length > 0;
}
