// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { httpRequest } from '@breatic/shared';
import { useCallback, useEffect, useReducer, useState } from 'react';

import { readReleaseVersion } from '@web/lib/official-home';
import { STORAGE_KEYS } from '@web/lib/storage-keys';

const STORAGE_KEY = STORAGE_KEYS.deferredAppVersions;
const deferred = new Set<string>();
const INTERVAL = 180_000;
const RESUME_DELAY = 30_000;
const CHECK_TIMEOUT = 10_000;

/**
 * Read only bounded, nonempty release identifiers from untrusted manifests.
 * @param value - Untrusted JSON payload.
 * @returns A release identifier, or null.
 */
export function readAppVersion(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('version' in value)) return null;
  const version = value.version;
  return typeof version === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(version)
    ? version
    : null;
}

/** A target hash and its display version, read from one deployment manifest. */
export interface AppRelease { version: string; releaseVersion: string | null }

/**
 * Keep a deployment hash and its optional public release version together.
 * @param value - Untrusted JSON payload.
 * @returns The target identity, or null when its hash is invalid.
 */
export function readAppRelease(value: unknown): AppRelease | null {
  const version = readAppVersion(value);
  if (!version) return null;
  const releaseVersion = typeof value === 'object' && value !== null && 'releaseVersion' in value
    ? readReleaseVersion(value.releaseVersion) : null;
  return { version, releaseVersion };
}

/**
 * The release this bundle was built as, in a versioned production build.
 * @returns The build's version, or null where there is nothing to compare.
 */
export function currentAppVersion(): string | null {
  if (!import.meta.env.PROD) return null;
  return readAppVersion({ version: import.meta.env.VITE_APP_VERSION });
}

/**
 * Ask the deployment which release is live, bypassing every cache.
 *
 * Ten seconds in all, retries included: `timeoutMs` bounds each delivery, and
 * a refused request waits on this answer before its caller hears anything.
 * @param signal - Aborts the request.
 * @returns The live release, or null when the answer is missing, late or not ours.
 */
export async function fetchLatestAppRelease(signal?: AbortSignal): Promise<AppRelease | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT);
  /** Pass the caller's abort on; linked by hand, `AbortSignal.any` is missing before Safari 17.4. */
  const forward = (): void => { controller.abort(); };
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', forward);
  try {
    const response = await httpRequest(new URL('/app-version.json', window.location.origin).href, {
      cache: 'no-store', credentials: 'omit',
    }, { replaySafe: true, timeoutMs: CHECK_TIMEOUT, signal: controller.signal });
    if (!response.ok) return null;
    return readAppRelease(await response.json());
  } catch {
    // Offline, timeout and malformed JSON are deliberately silent.
    return null;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', forward);
  }
}

/**
 * Preserve the hash-only probe used when a stale page is refused by the server.
 * @param signal - Aborts the request.
 * @returns The live hash, or null when it cannot be read.
 */
export async function fetchLatestAppVersion(signal?: AbortSignal): Promise<string | null> {
  return (await fetchLatestAppRelease(signal))?.version ?? null;
}

/** Restore this tab's choices; storage restrictions must not break Project. */
function restoreDeferred(): void {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      for (const value of saved) {
        const version = readAppVersion({ version: value });
        if (version) deferred.add(version);
      }
    }
  } catch { /* In-memory dismissal still works when storage is unavailable. */ }
}

/**
 * Observe releases only while Project is mounted, without changing document state.
 * A postponed release stays reported, so the top bar keeps offering it; only
 * opening it by itself is what Later turns off.
 * @returns The live release when it differs from this bundle, whether it should
 * open by itself, and a tab-scoped postpone action.
 */
export function useAppUpdate(): { version: string | null; releaseVersion: string | null; autoOpen: boolean; dismiss: () => void } {
  const [release, setRelease] = useState<AppRelease | null>(null);
  const version = release?.version ?? null;
  // `deferred` lives outside React; this re-renders after Later changes it.
  const [, postponed] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const current = currentAppVersion();
    if (!current) return;
    restoreDeferred();
    let stopped = false;
    let lastCheck = -Infinity;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** Schedule the next request with jitter to spread release traffic. */
    function schedule(): void {
      if (!stopped && document.visibilityState !== 'hidden') {
        timer = setTimeout(() => { void check(); }, INTERVAL + Math.random() * 30_000);
      }
    }

    /** Fetch silently; a rollback is also a release different from this bundle. */
    async function check(): Promise<void> {
      if (stopped || pending || document.visibilityState === 'hidden') return;
      clearTimeout(timer);
      lastCheck = Date.now();
      const controller = new AbortController();
      pending = controller;
      try {
        const latest = await fetchLatestAppRelease(controller.signal);
        if (!stopped && !controller.signal.aborted && latest) {
          setRelease(latest.version !== current ? latest : null);
        }
      } finally {
        pending = undefined;
        schedule();
      }
    }

    /** Pause hidden tabs and throttle repeated foreground transitions. */
    function onVisibility(): void {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') {
        pending?.abort();
      } else if (!pending) {
        if (Date.now() - lastCheck >= RESUME_DELAY) void check();
        else schedule();
      }
    }
    document.addEventListener('visibilitychange', onVisibility);
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
      pending?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const dismiss = useCallback((): void => {
    if (!version) return;
    deferred.add(version);
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...deferred])); }
    catch { /* Retain the in-memory choice for this tab. */ }
    postponed();
  }, [version]);
  return { version, releaseVersion: release?.releaseVersion ?? null, autoOpen: version !== null && !deferred.has(version), dismiss };
}
