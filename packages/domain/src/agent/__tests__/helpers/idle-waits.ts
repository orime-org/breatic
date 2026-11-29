// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { CompletionWaits } from "@domain/agent/completion-waits.js";

/**
 * A process inbox on which no message ever arrives, so each wait ends at the
 * time it was given; the long-media path needs one to start a job.
 * @returns The waits.
 */
export function idleWaits(): CompletionWaits {
  return {
    register: (key) => ({
      waiter: { inbox: "00000000-0000-4000-8000-000000000001", key },
      next: async () => null,
      close: () => undefined,
    }),
  };
}
