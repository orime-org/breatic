// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * A column holding one of many values, bound as one parameter: Drizzle's `inArray` binds one per value, and a statement
 * takes at most 65,535 of them. For lists that grow with a canvas; `inArray` serves the short ones.
 * @param column - The column, a text or uuid one; the values are cast to match it, so its index is used.
 * @param values - The values.
 * @returns The condition; false for an empty list.
 */
export function inList(column: AnyColumn, values: readonly string[]): SQL {
  return sql`${column} IN (SELECT item::${sql.raw(column.getSQLType() === "uuid" ? "uuid" : "text")} FROM jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb) AS item)`;
}
