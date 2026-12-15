// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The asynchronous long-media store on the Cloudflare branch (inner#2181
 * design 4.4; test spec LM-09, LM-17, layer `mf`), over the long-media test
 * object's own storage (`LONG_MEDIA`, `LongMediaJobTestObject`, whose
 * constructor creates the job tables). Each `withJob` is one request into the
 * job's object (`runInDurableObject`).
 */

import { env, runInDurableObject } from "cloudflare:test";

import { LongMediaJobStore } from "@ingest/jobs/long-media-store.js";
import { cloudflareLongMediaTransactions } from "@ingest/platform/cloudflare/long-media-transactions.js";
import { longMediaStoreContract, type LongMediaStoreHarness } from "./contracts/long-media-store-contract.js";

longMediaStoreContract("Cloudflare (a Durable Object's SQLite)", async (): Promise<LongMediaStoreHarness> => ({
  withJob: (jobId, fn) =>
    runInDurableObject(env.LONG_MEDIA.get(env.LONG_MEDIA.idFromName(jobId)), async (_instance, state) => {
      const transactions = cloudflareLongMediaTransactions(state.storage);
      return fn({ transactions, store: new LongMediaJobStore(transactions, jobId) });
    }),
}));
