// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  AxiosError,
} from 'axios';
import { getLocale, TIER_LIMIT_REASON, tierLimitReachedSchema } from '@breatic/shared';

import { ApiException, type ApiEnvelope, type ApiError } from '@web/data/api/types';
import { API_BASE_PATH } from '@web/data/api/base-path';
import { checkStaleRelease } from '@web/data/deployment/stale-release';
import { accountGateOpen } from '@web/data/session/account-switch';
import { tellTierLimit } from '@web/data/tier-limit/tier-limit-prompt';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** This request is the recheck of the page's account, which the account gate lets through. */
    accountCheck?: boolean;
    /** The mark every request of one press carries, so a full storage is told once for a drop of many files. */
    press?: string;
    /** Made by a press that generates rather than uploads, so a full storage is told as having stopped a generation. */
    generating?: boolean;
  }
}

/** The `reason` of a request refused here because the page no longer runs as its own account. */
export const ACCOUNT_SWITCHED_REASON = 'account_switched';

/**
 * Singleton axios instance configured for the breatic API.
 *
 * Auth: `withCredentials: true` makes the browser attach the
 * httpOnly session cookie on every cross-origin XHR. The
 * cookie is the single authentication channel since 2026-05-26 — no
 * Bearer token is read from JS, no Authorization header is set.
 * That removes the XSS exfiltration surface entirely (a JS payload
 * cannot read an httpOnly cookie).
 *
 * - `baseURL` is `API_BASE_PATH`, the one prefix this app and the streaming
 *   transport share, so production nginx routes everything under one origin;
 *   dev uses the Vite proxy.
 * - Request interceptor: send the language the user picked, so the server
 *   can answer in it.
 * - Request interceptor: hold for a recheck of the page's account, and refuse
 *   locally once the page no longer runs as its own account.
 * - Response interceptor: unwrap backend error envelope into `ApiException`,
 *   and open the prompt for a refusal at a plan's ceiling.
 * @returns A configured axios instance with the locale and error-normalizing interceptors attached.
 */
function createClient(): AxiosInstance {
  const instance = axios.create({
    // The one prefix, shared with the streaming transport. Per-resource paths
    // stay `/projects`, `/chat` etc. without `v1` smeared across them.
    baseURL: API_BASE_PATH,
    timeout: 30_000,
    headers: { 'Content-Type': 'application/json' },
    withCredentials: true,
  });

  // The server negotiates its reply language from `Accept-Language`, which
  // the browser fills from the OS setting. That is not the language the user
  // picked in our switcher — `changeLocale` writes localStorage and swaps the
  // UI catalog, downloading it first when this page has not loaded it yet, but
  // never calls our backend. Sending it here is what joins
  // the two, and it is read per request because the user can switch at any
  // time while this singleton lives for the life of the page.
  instance.interceptors.request.use((config) => {
    // An explicit header from the caller wins; nothing sets one today, but
    // silently overwriting one would be a surprise if anything ever did.
    if (config.headers.get('Accept-Language') === undefined) {
      // The exact locale, not a prefix: the server prefix-matches `zh-*` to
      // the first supported `zh-` entry, so a `zh-TW` UI would otherwise be
      // answered in simplified Chinese.
      config.headers.set('Accept-Language', getLocale());
    }
    return config;
  });

  // The session cookie is shared by every page of the browser, so once another
  // window signed in or out this page's requests would run as whoever the
  // cookie names now (inner#2399). They wait for a recheck that is out, and
  // once the page left its account none of them leaves the browser.
  instance.interceptors.request.use(async (config) => {
    if (config.accountCheck) return config;
    if (!(await accountGateOpen())) {
      throw new ApiException({
        status: 0,
        message: 'This page no longer runs as its signed-in account',
        fromServer: false,
        reason: ACCOUNT_SWITCHED_REASON,
      });
    }
    return config;
  });

  instance.interceptors.response.use(
    (res) => res,
    async (err: unknown) => {
      // Refused by the account gate above, before anything was sent.
      if (err instanceof ApiException) throw err;
      const apiErr = normalizeError(err);
      // Decided before the caller sees the refusal: an out-of-date page has
      // silenced toasts by the time any catch would show this one.
      await checkStaleRelease(apiErr.reason);
      tellReachedLimit(apiErr, err);
      throw new ApiException(apiErr);
    },
  );

  return instance;
}

/**
 * Open the prompt for a write refused at a plan's ceiling (inner#1040). Its caller still gets the refusal, to keep its
 * form and show nothing more.
 * @param refusal - The normalized refusal.
 * @param err - The failed request, whose options say which press sent it and what for.
 */
function tellReachedLimit(refusal: ApiError, err: unknown): void {
  if (refusal.reason !== TIER_LIMIT_REASON) return;
  const reached = tierLimitReachedSchema.safeParse(refusal.details);
  if (!reached.success) return;
  const sent = err instanceof AxiosError ? err.config : undefined;
  tellTierLimit(reached.data, { press: sent?.press, doing: sent?.generating ? 'generate' : 'upload' });
}

/**
 * Convert an arbitrary thrown value into a normalized `ApiError`.
 * Pulls status / code / message out of the backend error envelope when
 * the value is an `AxiosError`, and degrades gracefully otherwise.
 * @param err - The unknown value caught from a failed axios request.
 * @returns A normalized error with HTTP status, message, and optional code.
 */
function normalizeError(err: unknown): ApiError {
  if (err instanceof AxiosError) {
    const status = err.response?.status ?? 0;
    const data = err.response?.data as
      | { error?: { code?: string; message?: string; retryAfterSeconds?: number; reason?: string } }
      | undefined;
    const written = data?.error?.message;
    return {
      status,
      message: written ?? err.message,
      code: data?.error?.code,
      fromServer: written !== undefined,
      retryAfterSeconds: data?.error?.retryAfterSeconds ?? headerSeconds(err, 'retry-after'),
      idempotencyStatus: idempotencyStatusOf(err),
      reason: data?.error?.reason,
      details: data?.error,
      network: err.response === undefined,
    };
  }
  if (err instanceof Error) {
    return { status: 0, message: err.message, fromServer: false };
  }
  return { status: 0, message: 'Unknown error', fromServer: false };
}

/**
 * A whole-seconds response header, when the answer carried one.
 * @param err - The failed request.
 * @param name - The header, lower case.
 * @returns The seconds, or undefined when absent or not a number.
 */
function headerSeconds(err: AxiosError, name: string): number | undefined {
  const raw: unknown = err.response?.headers[name];
  const seconds = typeof raw === 'string' ? Number(raw) : Number.NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * The run-once status a route set on its answer (inner#1490).
 * @param err - The failed request.
 * @returns `done` or `in_progress`, or undefined when the answer had neither.
 */
function idempotencyStatusOf(err: AxiosError): 'done' | 'in_progress' | undefined {
  const raw: unknown = err.response?.headers['idempotency-status'];
  return raw === 'done' || raw === 'in_progress' ? raw : undefined;
}

/**
 * The request options a run-once press sends with: its key, and no client
 * timeout — the server's own answer, or the browser's, decides when it ends.
 * @param key - The press's `Idempotency-Key`.
 * @returns Axios options for the request.
 */
export function runOnceRequest(key: string): AxiosRequestConfig {
  return { headers: { 'Idempotency-Key': key }, timeout: 0 };
}

/**
 * The request options of a run-once press that starts a generation.
 * @param key - The press's `Idempotency-Key`.
 * @returns Axios options for the request.
 */
export function generationRequest(key: string): AxiosRequestConfig {
  return { ...runOnceRequest(key), generating: true };
}

/**
 * The request options of the page's account recheck, which the account gate
 * neither holds nor refuses: it is what the gate is waiting for.
 * @returns Axios options for the request.
 */
export function accountCheckRequest(): AxiosRequestConfig {
  return { accountCheck: true };
}

export const request = createClient();

/**
 * Typed GET helper — unwraps `{ data: T }` envelope, throws `ApiException`.
 * @param url - Resource path relative to the API base URL.
 * @param config - Optional axios request config (query params, headers, signal).
 * @returns The unwrapped response payload of type `T`.
 * @throws {ApiException} When the request fails or the server returns an error envelope.
 */
export async function apiGet<T>(
  url: string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await request.get<ApiEnvelope<T>>(url, config);
  return res.data.data;
}

/**
 * Typed POST helper — unwraps `{ data: T }` envelope.
 * @param url - Resource path relative to the API base URL.
 * @param body - Optional request body serialized as JSON.
 * @param config - Optional axios request config (headers, signal).
 * @returns The unwrapped response payload of type `T`.
 * @throws {ApiException} When the request fails or the server returns an error envelope.
 */
export async function apiPost<T, B = unknown>(
  url: string,
  body?: B,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await request.post<ApiEnvelope<T>>(url, body, config);
  return res.data.data;
}

/**
 * Typed PATCH helper — unwraps `{ data: T }` envelope.
 * @param url - Resource path relative to the API base URL.
 * @param body - Optional partial-update request body serialized as JSON.
 * @param config - Optional axios request config (headers, signal).
 * @returns The unwrapped response payload of type `T`.
 * @throws {ApiException} When the request fails or the server returns an error envelope.
 */
export async function apiPatch<T, B = unknown>(
  url: string,
  body?: B,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await request.patch<ApiEnvelope<T>>(url, body, config);
  return res.data.data;
}

/**
 * Typed PUT helper — unwraps `{ data: T }` envelope.
 * @param url - Resource path relative to the API base URL.
 * @param body - Optional request body serialized as JSON.
 * @param config - Optional axios request config (headers, signal).
 * @returns The unwrapped response payload of type `T`.
 * @throws {ApiException} When the request fails or the server returns an error envelope.
 */
export async function apiPut<T, B = unknown>(
  url: string,
  body?: B,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await request.put<ApiEnvelope<T>>(url, body, config);
  return res.data.data;
}

/**
 * Typed DELETE helper — unwraps `{ data: T }` envelope.
 * @param url - Resource path relative to the API base URL.
 * @param config - Optional axios request config (headers, signal).
 * @returns The unwrapped response payload of type `T` (defaults to `void`).
 * @throws {ApiException} When the request fails or the server returns an error envelope.
 */
export async function apiDelete<T = void>(
  url: string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await request.delete<ApiEnvelope<T>>(url, config);
  return res.data.data;
}
