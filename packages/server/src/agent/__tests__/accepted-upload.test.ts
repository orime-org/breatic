// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { awaitAcceptedUpload } from "../accepted-upload.js";
import { ACCOUNT_FROZEN_STOP } from "../account-run-access.js";
import { pendingAfterReply, settleAfterReply } from "../../utils/after-reply.js";

/** A gate the property releases before checking resource cleanup. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("accepted upload stop causality", () => {
  it("never changes the first cause or abandons original work under later repeated stop attempts", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async (freezes) => {
      const original = new AbortController(); const entered = gate(); const release = gate(); const reason = new DOMException("User stopped", "AbortError");
      let running!: AbortSignal;
      const answer = awaitAcceptedUpload({ projectId: "project-one", userId: "actor-one", uploadId: "original-key", deadlineAt: Date.now() + 7_200_000 }, original.signal, async (signal) => {
        running = signal; entered.resolve(); await release.promise; signal.throwIfAborted(); return "registered";
      }).catch((error: unknown) => error);
      await entered.promise;
      for (const frozen of freezes) original.abort(frozen ? ACCOUNT_FROZEN_STOP : reason);
      try {
        expect(running.aborted).toBe(!freezes[0]);
        if (freezes[0]) expect(await answer).toBe(ACCOUNT_FROZEN_STOP);
      } finally { release.resolve(); await settleAfterReply(); }
      expect(await answer).toBe(freezes[0] ? ACCOUNT_FROZEN_STOP : reason);
      expect(pendingAfterReply()).toEqual([]);
    }), { seed: 2264, numRuns: 32 });
  });
});
