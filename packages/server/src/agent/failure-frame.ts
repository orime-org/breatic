// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { causeOfFailure } from "@breatic/domain";
import { accountKeyFailureIn, upstreamWordsOf } from "@breatic/provider";
import { redactText } from "@breatic/shared";

/**
 * What a failed stream's last frame says about why. An account key's failure (inner#1953): which kind, which upstream,
 * why and whose key it was, so the page can tell the user to top up or replace the key, or to ask whoever holds it. A
 * content refusal (inner#2417): that it was one, in the model's own words when it gave any. Empty for any other failure.
 * @param err - What the run failed with.
 * @param keyOwner - The account the run's key row belongs to.
 * @returns The frame's fields.
 */
export function failureFrame(err: unknown, keyOwner?: string): Record<string, string> {
  const facts = accountKeyFailureIn(err);
  if (facts === undefined) {
    if (causeOfFailure(err) !== "content_blocked") return {};
    const said = upstreamWordsOf(err);
    return { reason: "content_blocked", ...(said === undefined ? {} : { said: redactText(said) }) };
  }
  return {
    reason: facts.kind,
    ...(facts.upstream === undefined || facts.upstream === "" ? {} : { upstream: facts.upstream }),
    ...(facts.reason === undefined ? {} : { keyReason: facts.reason }),
    ...(keyOwner === undefined ? {} : { keyOwner }),
  };
}
