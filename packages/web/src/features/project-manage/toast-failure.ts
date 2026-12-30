// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { isTierLimitRefusal } from '@web/data/tier-limit/tier-limit-prompt';
import { toast } from '@web/lib/toast';

/**
 * An `onError` handler that toasts a failed project action, with the
 * server's own reason underneath when it gave one. A plan's ceiling is told by its own prompt.
 * @param title - The action's failure headline.
 * @returns The `onError` handler.
 */
export function toastFailure(title: string): (err: unknown) => void {
  return (err) => {
    if (isTierLimitRefusal(err)) return;
    const message = err instanceof Error ? err.message : '';
    toast.error(title, { description: message || undefined });
  };
}
