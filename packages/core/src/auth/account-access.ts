// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { db, type DbTx } from "@core/db/client.js";
import { lockActorAccess, readAccountAccess } from "@core/auth/account-access.repo.js";

/** The exact identity whose short admission transaction accepted new work. */
export interface AccountIdentity {
  userId: string;
  accessVersion: number;
}

/** An admission refusal with a public reason code and no administrator text. */
export class AccountAccessError extends Error {
  readonly code: "account_frozen" | "session_ended";

  /**
   * Build the stable refusal that application boundaries translate.
   * @param code - The public access refusal.
   */
  constructor(code: "account_frozen" | "session_ended") {
    super(code === "account_frozen" ? "Account is frozen" : "Session has ended");
    this.name = "AccountAccessError";
    this.code = code;
  }
}

/**
 * Admit short work under the same actor lock used by freeze and task pickup.
 * @param userId - The actor asking to begin work.
 * @param callback - The accepted database work.
 * @param expectedVersion - The identity previously admitted, when resuming work.
 * @returns The accepted callback's result.
 * @throws {AccountAccessError} When the account or identity is no longer usable.
 * @throws {Error} When the transaction or accepted callback fails.
 */
export async function withActorAdmission<T>(userId: string, callback: (tx: DbTx, identity: AccountIdentity) => Promise<T>, expectedVersion?: number): Promise<T> {
  return db.transaction(async (tx) => {
    await lockActorAccess(userId, tx);
    const access = await readAccountAccess(userId, tx);
    if (access.status !== "active") throw new AccountAccessError(access.status === "frozen" ? "account_frozen" : "session_ended");
    if (expectedVersion !== undefined && access.accessVersion !== expectedVersion) throw new AccountAccessError("session_ended");
    return callback(tx, { userId, accessVersion: access.accessVersion });
  });
}
