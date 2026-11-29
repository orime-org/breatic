// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A stand-in for `globalThis.fetch` that answers only what a test declared.
 *
 * It replaces the `fetchMock` that `cloudflare:test` exported before the
 * Workers Vitest integration removed it in 0.13 (published then as
 * `@cloudflare/vitest-pool-workers`, now `@cloudflare/vitest-plugin`), and keeps what these
 * tests relied on: a request nothing was declared for fails the way a fetch
 * with no network does, an answer is used once unless it persists, and a test
 * can check that every answer it declared was asked for.
 */

import { vi, type MockInstance } from "vitest";

/** Which requests an answer is for. */
export interface Expected {
  /** The origin, as `new URL(...).origin` writes it. */
  origin: string;
  /** The path and query, or a test of them. */
  path: string | ((path: string) => boolean);
  method: string;
  /** Headers the request must carry, with these values. */
  headers?: Record<string, string>;
}

/** What answers one matching request. */
export type Reply = (request: Request) => Response | Promise<Response>;

/** One declared answer. */
interface Route extends Expected {
  reply: Reply;
  persist: boolean;
}

const routes: Route[] = [];

/**
 * Whether a declared answer is for this request.
 * @param route - The answer.
 * @param request - The request.
 * @returns Whether it matches.
 */
function matches(route: Route, request: Request): boolean {
  const url = new URL(request.url);
  const path = `${url.pathname}${url.search}`;
  if (url.origin !== route.origin || request.method !== route.method) return false;
  if (typeof route.path === "string" ? route.path !== path : !route.path(path)) return false;
  return Object.entries(route.headers ?? {}).every(([name, value]) => request.headers.get(name) === value);
}

/**
 * Replace `globalThis.fetch` until the returned spy is restored (vitest
 * restores it when the file ends), forgetting any answer declared before. A
 * request no answer matches is refused with a `TypeError`, as a fetch that
 * reaches no server is.
 * @returns The spy standing in for `fetch`.
 */
export function stubFetch(): MockInstance<typeof fetch> {
  routes.length = 0;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const index = routes.findIndex((route) => matches(route, request));
    const route = routes[index];
    if (route === undefined) throw new TypeError(`no answer declared for ${request.method} ${request.url}`);
    if (!route.persist) routes.splice(index, 1);
    return route.reply(request);
  });
}

/**
 * Declare an answer for one request, or for every request when it persists.
 * @param expected - Which requests it is for.
 * @param reply - What answers them.
 * @param options - Whether it answers more than once.
 * @param options.persist - Answer every matching request, not only the first.
 */
export function answer(expected: Expected, reply: Reply, options: { persist?: boolean } = {}): void {
  routes.push({ ...expected, reply, persist: options.persist ?? false });
}

/**
 * Declare that one request is answered with this status, body and headers.
 * @param expected - Which request it is for.
 * @param status - The status.
 * @param body - The body.
 * @param headers - The response headers.
 */
export function answerWith(
  expected: Expected,
  status: number,
  body: BodyInit | null = null,
  headers: Record<string, string> = {},
): void {
  answer(expected, () => new Response(body, { status, headers }));
}

/**
 * Declare that one request fails before any answer, with this error.
 * @param expected - Which request it is for.
 * @param error - What the fetch rejects with.
 */
export function failWith(expected: Expected, error: Error): void {
  answer(expected, () => Promise.reject(error));
}

/**
 * Check that every one-time answer declared was asked for.
 * @throws {Error} Naming the answers no request reached.
 */
export function assertAllAnswered(): void {
  const pending = routes.filter((route) => !route.persist);
  if (pending.length > 0) {
    throw new Error(`answers never asked for: ${pending.map((route) => `${route.method} ${route.origin}${String(route.path)}`).join(", ")}`);
  }
}
