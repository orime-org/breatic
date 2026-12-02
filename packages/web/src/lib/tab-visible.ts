// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the browser tab is in view. A hidden tab may be throttled, frozen
 * or discarded by the browser, so the Agent chat sync and the Space read
 * watcher start nothing from it and do their work once the tab is back.
 * @returns True when it is.
 */
export function tabVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}
