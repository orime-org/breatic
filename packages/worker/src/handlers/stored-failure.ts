// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a failed run's row is given to hold.
 *
 * Its own module because two writers settle the same row: the handler's
 * failure path, and the crash net that settles rows for a worker that died
 * before reaching it. A row holding a code in one case and a sentence in the
 * other would be two answers to one question, and the user opening that
 * list cannot tell which writer they got.
 */

import { understandFailureMessage } from "@worker/handlers/understand-failure.js";
import { keyFailureStored, MediaRunFailed } from "@worker/handlers/media-run.js";
import { accountKeyFailureIn, type AccountKeyFailureKind } from "@breatic/provider";
import { DeadlinePassed, redactErrorText } from "@breatic/shared";

/**
 * What a failed run's row is given to hold.
 *
 * A read's failures are ours to name — the capability classifies them and
 * each class already has a code of ours — so the row holds the code and the
 * user is told it in their own language. A provider's own error text is
 * not one of those: it is what the provider said, and it travels as itself.
 * @param taskType - What kind of run this was.
 * @param err - Whatever it threw.
 * @param sourceUrl - The address a read was handed, which names its asset.
 * @param reading - Which reading this was, when it was not an understanding (inner#856).
 * @param keyOwner - The account whose key the run went out on (inner#1953), for a failure of that key.
 * @returns What the row stores.
 */
export function storedFailure(
  taskType: string,
  err: unknown,
  sourceUrl?: string,
  reading?: "transcribe",
  keyOwner?: string,
): string {
  // Running out of the two hours means the same thing whatever the task was.
  if (err instanceof DeadlinePassed) return err.message;
  // An account's own key failed or is gone (inner#1953), in any lane: the row names the key's code, the upstream, why
  // and whose key it was, so the user knows which key to top up or change; a failed media run names its model too.
  const keyFailure = storedKeyFailure(err, keyOwner, reading);
  if (keyFailure !== undefined) return keyFailure.message;
  if (taskType === "understand") return understandFailureMessage(err, sourceUrl, reading);
  // What it threw, with no secret in it: the row is shown to the user (inner#2244).
  return redactErrorText(err);
}

/**
 * The key failure inside what a run threw, a model step's `MediaRunFailed` (whose `cause` is provider's reason) or a bare
 * `AccountKeyFailure`, with its stored text (`keyFailureStored`: the key's code, the upstream, why, whose key it was, and
 * the model of a failed media run or else the reading).
 * @param thrown - What was thrown.
 * @param keyOwner - The account whose key it was.
 * @param reading - Which reading this was, when it was no media run and no understanding.
 * @returns The failure's kind and stored text, or undefined when it is no key failure.
 * @throws {never} Never.
 */
export function storedKeyFailure(thrown: unknown, keyOwner?: string, reading?: "transcribe"): { kind: AccountKeyFailureKind; message: string } | undefined {
  const keyFailure = accountKeyFailureIn(thrown);
  if (keyFailure === undefined) return undefined;
  const about = thrown instanceof MediaRunFailed ? { model: thrown.displayName } : { reading };
  return { kind: keyFailure.kind, message: keyFailureStored(keyFailure, { ...about, keyOwner }) };
}
