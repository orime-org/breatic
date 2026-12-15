// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The long-media store's transactions on Cloudflare (inner#2181 design 4.4):
 * each body runs inside the Durable Object's `storage.transaction(async …)`
 * over its synchronous SQLite, which excludes other requests and rolls back
 * on a throw (H16, `jobs/__tests__/long-media-async-transaction.test.ts`).
 * Bodies on one storage are also chained in memory, so two calls inside the
 * same request never interleave either.
 */

import type { LongMediaSqlValue, LongMediaTransactions, LongMediaTx } from "@ingest/jobs/long-media-store.js";

/** The last transaction started on each object's storage. */
const tails = new WeakMap<DurableObjectStorage, Promise<unknown>>();

/**
 * The statements of one transaction over the object's SQLite.
 * @param sql - The object's SQL storage.
 * @returns The transaction's statements.
 */
function statementsOver(sql: SqlStorage): LongMediaTx {
  return {
    all: async <T>(query: string, ...params: LongMediaSqlValue[]): Promise<T[]> =>
      sql.exec(query, ...params).toArray() as unknown as T[],
    one: async <T>(query: string, ...params: LongMediaSqlValue[]): Promise<T | undefined> =>
      sql.exec(query, ...params).toArray()[0] as unknown as T | undefined,
    // `rowsWritten` also counts index writes, so the rows a statement changed are read from SQLite itself.
    run: async (query: string, ...params: LongMediaSqlValue[]): Promise<number> => {
      sql.exec(query, ...params);
      return sql.exec<{ changed: number }>("SELECT changes() AS changed").one().changed;
    },
  };
}

/**
 * Transactions over one long-media Durable Object's storage.
 * @param storage - The object's storage.
 * @returns The runner the shared store takes.
 */
export function cloudflareLongMediaTransactions(storage: DurableObjectStorage): LongMediaTransactions {
  const tx = statementsOver(storage.sql);
  return {
    transaction<T>(_jobId: string, body: (tx: LongMediaTx) => Promise<T>): Promise<T> {
      const run = (tails.get(storage) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => storage.transaction(() => body(tx)));
      tails.set(storage, run);
      return run;
    },
  };
}
