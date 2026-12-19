// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the request being served comes from mainland China (inner#2429).
 *
 * The server's region middleware opens this scope from the country Cloudflare
 * puts on every request it proxies, so admission deep in the call stack can ask
 * it without the fact being threaded through every signature. Only the answer
 * is kept: no address and no country code.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<boolean>();

/**
 * Run a request with its region in scope.
 * @param inMainland - Whether the request comes from mainland China.
 * @param fn - The request handler.
 * @returns Whatever the handler returns.
 */
export function runInRequestRegion<T>(inMainland: boolean, fn: () => T): T {
  return store.run(inMainland, fn);
}

/**
 * Whether the request being served comes from mainland China.
 * @returns The answer in scope; false outside any request, as on a deployment that gets no country.
 */
export function requestInMainlandChina(): boolean {
  return store.getStore() ?? false;
}
